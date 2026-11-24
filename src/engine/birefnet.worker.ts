import * as ort from 'onnxruntime-web/webgpu';

const BIREFNET_CACHE_NAME = 'photoclip-birefnet-onnx-v2';
const LEGACY_CACHE_NAMES = ['photoclip-birefnet-onnx-v1'];

const BIREFNET_SPECS = {
  '512': {
    variant: '512' as const,
    urlPath: '/api/models/birefnet?variant=512',
    fileName: 'birefnet_lite_512_fp16w.onnx',
    expectedBytes: 101066931,
    expectedSha256: '20e3fb3e7bbb75e0b4f152759413a6ab19a599a1c2e1db7ce7741792eaf639fb',
    inputSize: 512,
  },
  '768': {
    variant: '768' as const,
    urlPath: '/api/models/birefnet?variant=768',
    fileName: 'birefnet_lite_768_fp16w.onnx',
    expectedBytes: 104329641,
    expectedSha256: '120ac2a3a0830a7156b5a3074d07000e0220def3b9ca68d55626b6c90a5e9b61',
    inputSize: 768,
  },
};

type VariantKey = keyof typeof BIREFNET_SPECS;
export type BiRefNetBackendPreference = 'auto' | 'wasm' | 'webgpu';

interface WorkerScopeLike {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent) => void) | null;
  location: Location;
  crossOriginIsolated?: boolean;
}

const workerSelf = self as unknown as WorkerScopeLike;

interface CachedSessionEntry {
  session: ort.InferenceSession;
  backend: 'webgpu' | 'wasm';
  variant: VariantKey;
  inputSize: number;
  sessionCreateMs: number;
}

let cachedSession: CachedSessionEntry | null = null;
let activeAbort = false;
let legacyCachePurged = false;

function postProgress(requestId: string, stage: string, percent: number) {
  workerSelf.postMessage({ type: 'progress', requestId, stage, percent });
}

async function purgeLegacyCachesOnce() {
  if (legacyCachePurged || typeof caches === 'undefined') return;
  legacyCachePurged = true;
  for (const oldName of LEGACY_CACHE_NAMES) {
    try {
      await caches.delete(oldName);
    } catch {
      // ignore
    }
  }
}

function bytesToHex(buf: ArrayBuffer): string {
  const arr = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function validateOnnxProtobufClient(bytes: Uint8Array): { ok: boolean; reason?: string } {
  if (bytes.byteLength < 1024) {
    return { ok: false, reason: 'Plik modelu jest pusty lub ucięty.' };
  }
  const headStr = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, 128))
    .trimStart();
  if (
    headStr.startsWith('<!') ||
    headStr.startsWith('<html') ||
    headStr.startsWith('{') ||
    headStr.startsWith('[') ||
    headStr.startsWith('version https://git-lfs') ||
    headStr.startsWith('oid sha256:')
  ) {
    return {
      ok: false,
      reason: 'Pobrano HTML/JSON lub wskaźnik Git LFS/Xet zamiast pliku binarnego ONNX.',
    };
  }

  let pos = 0;
  let hasIrVersion = false;
  let irVersion = 0;
  let hasGraph = false;
  let hasOpset = false;

  const readVarint = (): number | null => {
    let result = 0;
    let shift = 0;
    while (pos < bytes.byteLength && shift <= 49) {
      const b = bytes[pos++];
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return result;
      shift += 7;
    }
    return null;
  };

  while (pos < bytes.byteLength) {
    const tag = readVarint();
    if (tag === null || tag === 0) {
      return { ok: false, reason: 'Nieprawidłowy znacznik protobuf w strukturze ONNX.' };
    }
    const fieldNum = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (wireType === 0) {
      const v = readVarint();
      if (v === null) return { ok: false, reason: 'Ucięte pole varint w pliku ONNX.' };
      if (fieldNum === 1) {
        hasIrVersion = true;
        irVersion = v;
      }
    } else if (wireType === 1) {
      if (pos + 8 > bytes.byteLength) return { ok: false, reason: 'Ucięte pole 64-bit ONNX.' };
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint();
      if (len === null || len < 0 || pos + len > bytes.byteLength) {
        return { ok: false, reason: 'Uszkodzona długość sekcji protobuf w pliku ONNX.' };
      }
      if (fieldNum === 7 && len > 1024) hasGraph = true;
      if (fieldNum === 8) hasOpset = true;
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > bytes.byteLength) return { ok: false, reason: 'Ucięte pole 32-bit ONNX.' };
      pos += 4;
    } else {
      return { ok: false, reason: `Nieprawidłowy wireType=${wireType} w pliku ONNX.` };
    }
  }

  if (!hasIrVersion || irVersion < 1 || irVersion > 20 || !hasGraph || !hasOpset) {
    return { ok: false, reason: 'Brak wymaganych pól ModelProto (ir_version / graph / opset_import).' };
  }
  return { ok: true };
}

async function verifyModelBytesIntegrity(
  bytes: Uint8Array,
  spec: (typeof BIREFNET_SPECS)[VariantKey]
): Promise<{ ok: boolean; reason?: string }> {
  if (bytes.byteLength !== spec.expectedBytes) {
    return {
      ok: false,
      reason: `Niezgodny rozmiar modelu ${spec.fileName}: ${bytes.byteLength} B != ${spec.expectedBytes} B.`,
    };
  }
  const protoCheck = validateOnnxProtobufClient(bytes);
  if (!protoCheck.ok) return protoCheck;

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    const shaHex = bytesToHex(digest);
    if (shaHex !== spec.expectedSha256) {
      return {
        ok: false,
        reason: `Niezgodna suma kontrolna SHA-256 modelu (${shaHex.slice(0, 12)}... != ${spec.expectedSha256.slice(0, 12)}...).`,
      };
    }
  }
  return { ok: true };
}

async function loadValidatedBiRefNetBytes(
  requestId: string,
  variantKey: VariantKey
): Promise<{ bytes: Uint8Array; fromCache: boolean }> {
  await purgeLegacyCachesOnce();
  const spec = BIREFNET_SPECS[variantKey];
  const absUrl = new URL(spec.urlPath, workerSelf.location.origin).href;

  // 1) Check Cache API v2 first
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(BIREFNET_CACHE_NAME);
      const cached = await cache.match(absUrl);
      if (cached && cached.ok) {
        postProgress(requestId, `Weryfikacja modelu BiRefNet ${spec.inputSize}px z pamięci lokalnej...`, 12);
        const buf = await cached.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const check = await verifyModelBytesIntegrity(bytes, spec);
        if (check.ok) {
          return { bytes, fromCache: true };
        }
        await cache.delete(absUrl);
      }
    } catch {
      // Cache API optional
    }
  }

  // 2) Download in 8 MiB chunks from local Express proxy (bypasses Cloud Run 32 MiB HTTP/1.1 response limit)
  const CHUNK_SIZE_BYTES = 8 * 1024 * 1024;
  const total = spec.expectedBytes;
  const bytes = new Uint8Array(total);
  const mbTotal = (total / 1048576).toFixed(0);

  postProgress(
    requestId,
    `Pobieranie lokalnego modelu BiRefNet Lite (${spec.inputSize}px, 0 / ${mbTotal} MB)...`,
    8
  );

  let offset = 0;
  while (offset < total) {
    if (activeAbort) {
      throw new DOMException('Operacja BiRefNet została anulowana.', 'AbortError');
    }
    const chunkLen = Math.min(CHUNK_SIZE_BYTES, total - offset);
    const chunkUrl = `${absUrl}&offset=${offset}&length=${chunkLen}`;
    const resp = await fetch(chunkUrl, { redirect: 'follow', cache: 'no-store' });
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();

    if (!resp.ok) {
      let errText = `Błąd HTTP ${resp.status} podczas pobierania fragmentu modelu BiRefNet Lite.`;
      if (contentType.includes('application/json')) {
        try {
          const j = (await resp.json()) as { error?: string };
          if (j?.error) errText = j.error;
        } catch {
          // ignore json parse error
        }
      }
      throw new Error(errText);
    }

    if (
      contentType.includes('text/html') ||
      contentType.includes('application/json') ||
      contentType.includes('text/plain')
    ) {
      throw new Error(`Serwer zwrócił nieprawidłowy Content-Type (${contentType}) zamiast fragmentu ONNX.`);
    }

    const chunkBuf = new Uint8Array(await resp.arrayBuffer());
    if (chunkBuf.byteLength !== chunkLen) {
      throw new Error(
        `Niekompletny fragment modelu BiRefNet (otrzymano ${chunkBuf.byteLength} B zamiast ${chunkLen} B na offsecie ${offset}).`
      );
    }

    bytes.set(chunkBuf, offset);
    offset += chunkLen;

    const ratio = Math.min(1, offset / total);
    const mbLoaded = (offset / 1048576).toFixed(1);
    postProgress(
      requestId,
      `Pobieranie modelu BiRefNet Lite (${spec.inputSize}px): ${mbLoaded} / ${mbTotal} MB...`,
      Math.round(8 + ratio * 25)
    );
  }

  postProgress(requestId, 'Walidacja sumy SHA-256 oraz struktury ONNX protobuf...', 35);
  const integrity = await verifyModelBytesIntegrity(bytes, spec);
  if (!integrity.ok) {
    throw new Error(integrity.reason || 'Walidacja integralności modelu BiRefNet nie powiodła się.');
  }

  // Save to versioned Cache API only AFTER strict integrity validation
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(BIREFNET_CACHE_NAME);
      const cacheCopy = new Uint8Array(bytes.byteLength);
      cacheCopy.set(bytes);
      await cache.put(
        absUrl,
        new Response(cacheCopy.buffer, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Model-Sha256': spec.expectedSha256,
          },
        })
      );
    } catch {
      // Cache quota exceeded or unavailable; non-fatal
    }
  }

  return { bytes, fromCache: false };
}

async function detectWebGpuSupport(): Promise<{ available: boolean; reason?: string }> {
  const navWithGpu = navigator as Navigator & {
    gpu?: { requestAdapter: () => Promise<{ limits?: Record<string, number> } | null> };
  };
  if (!navWithGpu?.gpu?.requestAdapter) {
    return { available: false, reason: 'Przeglądarka nie udostępnia interfejsu WebGPU.' };
  }
  try {
    const adapter = await navWithGpu.gpu.requestAdapter();
    if (!adapter) {
      return { available: false, reason: 'Brak aktywnego adaptera GPU dla WebGPU.' };
    }
    return { available: true };
  } catch (err) {
    return {
      available: false,
      reason: err instanceof Error ? err.message : 'Nie udało się zainicjować adaptera WebGPU.',
    };
  }
}

async function createValidatedSession(
  requestId: string,
  backend: 'webgpu' | 'wasm',
  variantKey: VariantKey
): Promise<{ entry: CachedSessionEntry; fromCache: boolean }> {
  if (cachedSession && cachedSession.backend === backend && cachedSession.variant === variantKey) {
    return { entry: cachedSession, fromCache: true };
  }

  // Release any previous session before switching backend/variant to free RAM/VRAM
  if (cachedSession) {
    await cachedSession.session.release().catch(() => {});
    cachedSession = null;
  }

  const { bytes, fromCache } = await loadValidatedBiRefNetBytes(requestId, variantKey);
  if (activeAbort) {
    throw new DOMException('Operacja BiRefNet została anulowana.', 'AbortError');
  }

  ort.env.wasm.wasmPaths = new URL('/ort/', workerSelf.location.origin).href;
  ort.env.wasm.numThreads = workerSelf.crossOriginIsolated ? 2 : 1;
  ort.env.wasm.simd = true;

  const spec = BIREFNET_SPECS[variantKey];
  postProgress(
    requestId,
    `Tworzenie sesji ONNX Runtime (${backend === 'webgpu' ? 'WebGPU' : 'WebAssembly'} ${spec.inputSize}×${spec.inputSize})...`,
    44
  );

  const t0 = performance.now();
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: [backend],
    graphOptimizationLevel: 'all',
  });
  const sessionCreateMs = Math.round(performance.now() - t0);

  if (!session.inputNames.length || !session.outputNames.length) {
    await session.release().catch(() => {});
    throw new Error('Model BiRefNet ONNX nie zawiera poprawnych nazw tensorów wejścia/wyjścia.');
  }

  cachedSession = {
    session,
    backend,
    variant: variantKey,
    inputSize: spec.inputSize,
    sessionCreateMs,
  };
  return { entry: cachedSession, fromCache };
}

function buildInputTensor(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  targetSize: number
): ort.Tensor {
  const srcCanvas = new OffscreenCanvas(srcWidth, srcHeight);
  const sCtx = srcCanvas.getContext('2d')!;
  const imgDataObj = new ImageData(new Uint8ClampedArray(rgba), srcWidth, srcHeight);
  sCtx.putImageData(imgDataObj, 0, 0);

  const resizedCanvas = new OffscreenCanvas(targetSize, targetSize);
  const rCtx = resizedCanvas.getContext('2d')!;
  rCtx.imageSmoothingEnabled = true;
  rCtx.imageSmoothingQuality = 'high';
  rCtx.drawImage(srcCanvas, 0, 0, targetSize, targetSize);
  const resized = rCtx.getImageData(0, 0, targetSize, targetSize).data;

  const plane = targetSize * targetSize;
  const floatData = new Float32Array(3 * plane);
  const mean0 = 0.485;
  const mean1 = 0.456;
  const mean2 = 0.406;
  const invStd0 = 1 / 0.229;
  const invStd1 = 1 / 0.224;
  const invStd2 = 1 / 0.225;
  const inv255 = 1 / 255;

  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    floatData[i] = (resized[p] * inv255 - mean0) * invStd0;
    floatData[plane + i] = (resized[p + 1] * inv255 - mean1) * invStd1;
    floatData[2 * plane + i] = (resized[p + 2] * inv255 - mean2) * invStd2;
  }

  return new ort.Tensor('float32', floatData, [1, 3, targetSize, targetSize]);
}

async function runSingleInference(
  requestId: string,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  backend: 'webgpu' | 'wasm',
  variantKey: VariantKey
) {
  const { entry, fromCache } = await createValidatedSession(requestId, backend, variantKey);
  if (activeAbort) {
    throw new DOMException('Operacja BiRefNet została anulowana.', 'AbortError');
  }

  postProgress(
    requestId,
    `Analiza włosów i krawędzi (${backend === 'webgpu' ? 'WebGPU' : 'WASM'} ${entry.inputSize}×${entry.inputSize})...`,
    65
  );

  const inputName = entry.session.inputNames[0] || 'input_image';
  const outputName = entry.session.outputNames[0] || 'output_image';
  const inputTensor = buildInputTensor(rgba, width, height, entry.inputSize);

  const tInf0 = performance.now();
  let outputTensor: ort.Tensor | undefined;
  try {
    const results = await entry.session.run({ [inputName]: inputTensor });
    outputTensor = results[outputName] ?? Object.values(results)[0];
    if (!outputTensor) {
      throw new Error('Model BiRefNet nie zwrócił tensora wyjściowego.');
    }
    const inferenceMs = Math.round(performance.now() - tInf0);
    const rawOut = outputTensor.data as Float32Array;
    const expectedLen = entry.inputSize * entry.inputSize;
    if (rawOut.length < expectedLen) {
      throw new Error(`Nieoczekiwany rozmiar maski wyjściowej (${rawOut.length} != ${expectedLen}).`);
    }

    const matte = new Float32Array(expectedLen);
    let minVal = 1;
    let maxVal = 0;
    for (let i = 0; i < expectedLen; i++) {
      const s = 1 / (1 + Math.exp(-rawOut[i]));
      matte[i] = s;
      if (s < minVal) minVal = s;
      if (s > maxVal) maxVal = s;
    }

    if (maxVal - minVal < 0.01) {
      throw new Error('BiRefNet wygenerował pustą lub jednolitą maskę (brak rozróżnienia tła).');
    }

    return {
      matte,
      matteSize: entry.inputSize,
      backend: entry.backend,
      variant: entry.variant,
      fromCache,
      sessionCreateMs: entry.sessionCreateMs,
      inferenceMs,
      inputNames: [...entry.session.inputNames],
      outputNames: [...entry.session.outputNames],
    };
  } finally {
    inputTensor.dispose?.();
    outputTensor?.dispose?.();
  }
}

workerSelf.onmessage = async (e: MessageEvent) => {
  const data = e.data as {
    type?: 'run' | 'abort' | 'release';
    requestId?: string;
    imageData?: ArrayBuffer;
    width?: number;
    height?: number;
    backendPreference?: BiRefNetBackendPreference;
  };

  if (data.type === 'abort') {
    activeAbort = true;
    return;
  }

  if (data.type === 'release') {
    if (cachedSession) {
      await cachedSession.session.release().catch(() => {});
      cachedSession = null;
    }
    return;
  }

  const requestId = data.requestId || 'birefnet';
  activeAbort = false;

  try {
    if (!data.imageData || !data.width || !data.height) {
      throw new Error('Brak danych obrazu dla workera BiRefNet.');
    }

    const rgba = new Uint8ClampedArray(data.imageData);
    const pref: BiRefNetBackendPreference = data.backendPreference ?? 'auto';
    let fallbackReason: string | undefined;

    if (pref === 'wasm') {
      const res = await runSingleInference(requestId, rgba, data.width, data.height, 'wasm', '512');
      workerSelf.postMessage(
        {
          type: 'done',
          requestId,
          success: true,
          ...res,
          matteBuffer: res.matte.buffer,
        },
        [res.matte.buffer]
      );
      return;
    }

    const gpu = await detectWebGpuSupport();
    if (pref === 'webgpu' && !gpu.available) {
      throw new Error(gpu.reason || 'WebGPU nie jest obsługiwane na tym urządzeniu.');
    }

    if (gpu.available) {
      try {
        const res = await runSingleInference(
          requestId,
          rgba,
          data.width,
          data.height,
          'webgpu',
          '768'
        );
        workerSelf.postMessage(
          {
            type: 'done',
            requestId,
            success: true,
            ...res,
            matteBuffer: res.matte.buffer,
          },
          [res.matte.buffer]
        );
        return;
      } catch (gpuErr) {
        if (gpuErr instanceof DOMException && gpuErr.name === 'AbortError') throw gpuErr;
        fallbackReason =
          gpuErr instanceof Error ? gpuErr.message : 'Błąd wykonania WebGPU — przełączono na WASM.';
        console.warn('[BiRefNet Worker] WebGPU failed, falling back to WASM 512:', fallbackReason);
        if (cachedSession && cachedSession.backend === 'webgpu') {
          await cachedSession.session.release().catch(() => {});
          cachedSession = null;
        }
        if (pref === 'webgpu') {
          throw new Error(`WebGPU nie powiodło się: ${fallbackReason}`);
        }
      }
    } else {
      fallbackReason = gpu.reason;
    }

    // Compatible WebAssembly fallback (birefnet_lite_512_fp16w.onnx)
    const wasmRes = await runSingleInference(requestId, rgba, data.width, data.height, 'wasm', '512');
    workerSelf.postMessage(
      {
        type: 'done',
        requestId,
        success: true,
        ...wasmRes,
        fallbackReason,
        matteBuffer: wasmRes.matte.buffer,
      },
      [wasmRes.matte.buffer]
    );
  } catch (err: unknown) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    const msg = err instanceof Error ? err.message : 'Błąd podczas wykonywania BiRefNet Lite.';
    workerSelf.postMessage({
      type: 'done',
      requestId,
      success: false,
      aborted: isAbort,
      error: msg,
    });
  }
};
