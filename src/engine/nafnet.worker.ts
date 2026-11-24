import * as ort from 'onnxruntime-web';

const NAFNET_CACHE_NAME = 'photoclip-nafnet-onnx-v1';
const NAFNET_LOCAL_URLS = [
  '/models/nafnet_sidd_width32_fp16.onnx',
  '/api/models/nafnet',
];
const NAFNET_TILE_SIZE = 256;
const NAFNET_OVERLAP = 32;

interface WorkerScopeLike {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent) => void) | null;
  location: Location;
  crossOriginIsolated?: boolean;
}

const workerSelf = self as unknown as WorkerScopeLike;

let cachedSession: { session: ort.InferenceSession; backend: 'webgpu' | 'wasm' } | null = null;
let activeAbort = false;

function postProgress(requestId: string, stage: string, percent: number) {
  workerSelf.postMessage({ type: 'progress', requestId, stage, percent });
}

async function fetchWithProgress(
  url: string,
  onDownloadProgress: (loaded: number, total: number) => void
): Promise<Uint8Array | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return null;

    const total = Number(resp.headers.get('content-length') || '0');
    if (!resp.body) {
      const buf = await resp.arrayBuffer();
      if (buf.byteLength < 10_000_000) return null;
      return new Uint8Array(buf);
    }

    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    while (true) {
      if (activeAbort) {
        await reader.cancel().catch(() => {});
        throw new DOMException('Anulowano przez użytkownika.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onDownloadProgress(loaded, total || 123_972_868);
      }
    }

    if (loaded < 10_000_000) return null;
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

async function loadNafnetModelBytes(requestId: string): Promise<{ bytes: Uint8Array; source: string }> {
  const cacheKey = new URL('/api/models/nafnet', workerSelf.location.origin).href;

  // 1) Check browser Cache API for offline zero-network reuse
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(NAFNET_CACHE_NAME);
      const cached = await cache.match(cacheKey);
      if (cached && cached.ok) {
        postProgress(requestId, 'Wczytywanie modelu NAFNet z pamięci lokalnej...', 14);
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 10_000_000) {
          return { bytes: new Uint8Array(buf), source: 'Cache API (offline)' };
        }
        await cache.delete(cacheKey);
      }
    } catch {
      // Cache API optional
    }
  }

  // 2) Fetch from local static /models or local Express /api/models/nafnet (caches on disk too)
  for (const relUrl of NAFNET_LOCAL_URLS) {
    const absUrl = new URL(relUrl, workerSelf.location.origin).href;
    const bytes = await fetchWithProgress(absUrl, (loaded, total) => {
      const ratio = total > 0 ? Math.min(1, loaded / total) : 0;
      const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
      const mbTotal = (total / (1024 * 1024)).toFixed(0);
      postProgress(
        requestId,
        `Pobieranie lokalnego modelu NAFNet AI: ${mbLoaded} / ${mbTotal} MB...`,
        Math.round(5 + ratio * 25)
      );
    });
    if (bytes) {
      if (typeof caches !== 'undefined') {
        try {
          const cache = await caches.open(NAFNET_CACHE_NAME);
          const copyForCache = new Uint8Array(bytes.byteLength);
          copyForCache.set(bytes);
          await cache.put(
            cacheKey,
            new Response(copyForCache.buffer, {
              headers: { 'Content-Type': 'application/octet-stream' },
            })
          );
        } catch {
          // Cache write optional (e.g. quota limit)
        }
      }
      return { bytes, source: relUrl };
    }
  }

  throw new Error(
    'Nie udało się wczytać lokalnego modelu NAFNet-SIDD-width32 ONNX (brak pliku lub połączenia przy pierwszym pobraniu).'
  );
}

async function getNafnetSession(
  requestId: string
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (cachedSession) return cachedSession;

  const { bytes } = await loadNafnetModelBytes(requestId);
  if (activeAbort) {
    throw new DOMException('Anulowano przez użytkownika.', 'AbortError');
  }

  postProgress(requestId, 'Inicjalizacja środowiska ONNX Runtime (WebGPU / WASM)...', 32);
  ort.env.wasm.wasmPaths = new URL('/ort/', workerSelf.location.origin).href;
  ort.env.wasm.numThreads = workerSelf.crossOriginIsolated ? 2 : 1;

  // Prefer WebGPU when adapter exists, otherwise fall back reliably to WebAssembly
  const navWithGpu = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } };
  let canWebGpu = false;
  if (navWithGpu?.gpu?.requestAdapter) {
    try {
      const adapter = await navWithGpu.gpu.requestAdapter();
      canWebGpu = Boolean(adapter);
    } catch {
      canWebGpu = false;
    }
  }

  if (canWebGpu) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      cachedSession = { session, backend: 'webgpu' };
      return cachedSession;
    } catch {
      // Fallback transparently to WASM below
    }
  }

  const wasmSession = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedSession = { session: wasmSession, backend: 'wasm' };
  return cachedSession;
}

/**
 * Computes normalized raised-cosine feather weights inside a 256x256 tile
 * so adjacent overlapping tiles blend seamlessly with zero visible boundaries.
 */
function buildTileWeights(tileSize: number, overlap: number): Float32Array {
  const w1d = new Float32Array(tileSize);
  for (let i = 0; i < tileSize; i++) {
    if (i < overlap) {
      const t = (i + 0.5) / overlap;
      w1d[i] = 0.5 - 0.5 * Math.cos(Math.PI * t);
    } else if (i >= tileSize - overlap) {
      const t = (tileSize - 1 - i + 0.5) / overlap;
      w1d[i] = 0.5 - 0.5 * Math.cos(Math.PI * t);
    } else {
      w1d[i] = 1;
    }
  }
  const weights = new Float32Array(tileSize * tileSize);
  for (let y = 0; y < tileSize; y++) {
    const wy = w1d[y];
    for (let x = 0; x < tileSize; x++) {
      weights[y * tileSize + x] = Math.max(1e-3, wy * w1d[x]);
    }
  }
  return weights;
}

function buildAxisStarts(dim: number, tileSize: number, overlap: number): number[] {
  if (dim <= tileSize) return [0];
  const stride = tileSize - overlap;
  const starts: number[] = [];
  for (let pos = 0; pos + tileSize < dim; pos += stride) {
    starts.push(pos);
  }
  const last = Math.max(0, dim - tileSize);
  if (starts.length === 0 || starts[starts.length - 1] !== last) {
    starts.push(last);
  }
  return starts;
}

async function runTiledNafnet(
  requestId: string,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<{ outRgba: Uint8ClampedArray; backend: 'webgpu' | 'wasm'; tileCount: number }> {
  const { session, backend } = await getNafnetSession(requestId);
  const inputName = session.inputNames[0] || 'serving_default_args_0';
  const outputName = session.outputNames[0] || 'serving_default_output_0_output';

  const startsX = buildAxisStarts(width, NAFNET_TILE_SIZE, NAFNET_OVERLAP);
  const startsY = buildAxisStarts(height, NAFNET_TILE_SIZE, NAFNET_OVERLAP);
  const totalTiles = startsX.length * startsY.length;

  const tilePlane = NAFNET_TILE_SIZE * NAFNET_TILE_SIZE;
  const tileInput = new Float32Array(3 * tilePlane);
  const tileWeights = buildTileWeights(NAFNET_TILE_SIZE, NAFNET_OVERLAP);

  const imgPixels = width * height;
  const accR = new Float32Array(imgPixels);
  const accG = new Float32Array(imgPixels);
  const accB = new Float32Array(imgPixels);
  const accW = new Float32Array(imgPixels);

  let tileIdx = 0;
  for (const sy of startsY) {
    for (const sx of startsX) {
      if (activeAbort) {
        throw new DOMException('Anulowano przez użytkownika.', 'AbortError');
      }

      tileIdx++;
      postProgress(
        requestId,
        `Odszumianie AI (NAFNet ${backend.toUpperCase()}): kafelek ${tileIdx}/${totalTiles}...`,
        Math.round(35 + ((tileIdx - 1) / totalTiles) * 60)
      );

      // Fill NCHW [1, 3, 256, 256] RGB float32 [0..1] with clamped edge reflection if dim < 256
      for (let ty = 0; ty < NAFNET_TILE_SIZE; ty++) {
        const iy = Math.min(height - 1, sy + ty);
        const rowOff = ty * NAFNET_TILE_SIZE;
        for (let tx = 0; tx < NAFNET_TILE_SIZE; tx++) {
          const ix = Math.min(width - 1, sx + tx);
          const p = iy * width + ix;
          const tp = rowOff + tx;
          tileInput[tp] = rgba[p * 4] / 255;
          tileInput[tilePlane + tp] = rgba[p * 4 + 1] / 255;
          tileInput[2 * tilePlane + tp] = rgba[p * 4 + 2] / 255;
        }
      }

      const inputTensor = new ort.Tensor('float32', tileInput, [
        1,
        3,
        NAFNET_TILE_SIZE,
        NAFNET_TILE_SIZE,
      ]);
      const outputs = await session.run({ [inputName]: inputTensor });
      const outTensor = outputs[outputName];
      const outData = outTensor.data as Float32Array;

      const copyW = Math.min(NAFNET_TILE_SIZE, width - sx);
      const copyH = Math.min(NAFNET_TILE_SIZE, height - sy);

      for (let ty = 0; ty < copyH; ty++) {
        const iy = sy + ty;
        const rowOff = ty * NAFNET_TILE_SIZE;
        for (let tx = 0; tx < copyW; tx++) {
          const ix = sx + tx;
          const p = iy * width + ix;
          const tp = rowOff + tx;
          // At image boundaries (no neighbor tile overlap), keep full unit weight along outer border
          const onOuterEdge =
            (sx === 0 && tx < NAFNET_OVERLAP) ||
            (sy === 0 && ty < NAFNET_OVERLAP) ||
            (sx + copyW === width && tx >= copyW - NAFNET_OVERLAP) ||
            (sy + copyH === height && ty >= copyH - NAFNET_OVERLAP);
          const w = onOuterEdge ? 1 : tileWeights[tp];

          const r = Math.min(1, Math.max(0, outData[tp])) * 255;
          const g = Math.min(1, Math.max(0, outData[tilePlane + tp])) * 255;
          const b = Math.min(1, Math.max(0, outData[2 * tilePlane + tp])) * 255;

          accR[p] += r * w;
          accG[p] += g * w;
          accB[p] += b * w;
          accW[p] += w;
        }
      }

      inputTensor.dispose?.();
      outTensor.dispose?.();
    }
  }

  const outRgba = new Uint8ClampedArray(rgba.length);
  for (let p = 0; p < imgPixels; p++) {
    const invW = accW[p] > 0 ? 1 / accW[p] : 1;
    const i4 = p * 4;
    outRgba[i4] = Math.round(accR[p] * invW);
    outRgba[i4 + 1] = Math.round(accG[p] * invW);
    outRgba[i4 + 2] = Math.round(accB[p] * invW);
    outRgba[i4 + 3] = rgba[i4 + 3];
  }

  postProgress(requestId, 'Finalizowanie obrazu NAFNet AI...', 98);
  return { outRgba, backend, tileCount: totalTiles };
}

workerSelf.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as
    | { type: 'run'; requestId: string; width: number; height: number; rgbaBuffer: ArrayBuffer }
    | { type: 'abort' }
    | { type: 'release' };

  if (msg.type === 'abort') {
    activeAbort = true;
    return;
  }

  if (msg.type === 'release') {
    if (cachedSession) {
      try {
        await cachedSession.session.release();
      } catch {
        // Ignore release errors
      }
      cachedSession = null;
    }
    return;
  }

  if (msg.type === 'run') {
    activeAbort = false;
    try {
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const { outRgba, backend, tileCount } = await runTiledNafnet(
        msg.requestId,
        rgba,
        msg.width,
        msg.height
      );
      workerSelf.postMessage(
        {
          type: 'done',
          requestId: msg.requestId,
          width: msg.width,
          height: msg.height,
          backend,
          tileCount,
          rgbaBuffer: outRgba.buffer,
        },
        [outRgba.buffer]
      );
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      workerSelf.postMessage({
        type: 'error',
        requestId: msg.requestId,
        aborted: isAbort,
        error: err instanceof Error ? err.message : 'Błąd uruchamiania modelu NAFNet ONNX.',
      });
    }
  }
};
