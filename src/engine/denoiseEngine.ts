import { DenoiseMode } from '../types/editor';
import { initOpenCv } from './grabCutRemoval';
import { loadImageElement } from './backgroundRemoval';

export interface DenoiseProgress {
  stage: string;
  percent: number;
}

export interface CachedDenoiseResult {
  key: string;
  imageSrc: string;
  mode: DenoiseMode;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  engineLabel: string;
  elapsedMs: number;
}

const MAX_CACHE_ENTRIES = 6;
const denoiseCache = new Map<string, CachedDenoiseResult>();

let activeAiWorker: Worker | null = null;
let _blendScratchCanvas: HTMLCanvasElement | null = null;

export function makeDenoiseCacheKey(imageSrc: string, mode: DenoiseMode): string {
  return `${mode}::${imageSrc}`;
}

export function getCachedDenoise(
  imageSrc: string,
  mode: DenoiseMode
): CachedDenoiseResult | null {
  const key = makeDenoiseCacheKey(imageSrc, mode);
  const found = denoiseCache.get(key) ?? null;
  if (found) {
    // Refresh LRU order
    denoiseCache.delete(key);
    denoiseCache.set(key, found);
  }
  return found;
}

function setCachedDenoise(entry: CachedDenoiseResult): void {
  if (denoiseCache.has(entry.key)) {
    const prev = denoiseCache.get(entry.key)!;
    if (prev.canvas !== entry.canvas) {
      prev.canvas.width = 0;
      prev.canvas.height = 0;
    }
    denoiseCache.delete(entry.key);
  }
  denoiseCache.set(entry.key, entry);
  while (denoiseCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = denoiseCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const old = denoiseCache.get(oldestKey);
    if (old) {
      old.canvas.width = 0;
      old.canvas.height = 0;
    }
    denoiseCache.delete(oldestKey);
  }
}

export function releaseAllDenoiseCache(): void {
  for (const entry of denoiseCache.values()) {
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }
  denoiseCache.clear();
  if (_blendScratchCanvas) {
    _blendScratchCanvas.width = 0;
    _blendScratchCanvas.height = 0;
    _blendScratchCanvas = null;
  }
}

export function releaseAiDenoiseWorker(): void {
  if (activeAiWorker) {
    activeAiWorker.postMessage({ type: 'release' });
    activeAiWorker.terminate();
    activeAiWorker = null;
  }
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Przetwarzanie zostało anulowane.', 'AbortError');
  }
}

/**
 * Dilates neighboring opaque foreground RGB into fully transparent (alpha === 0) edge pixels
 * before spatial filtering so transparent PNG borders never develop black or white halos.
 */
function buildAlphaSafeRgba(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src);
  let hasAlpha = false;
  for (let i = 3; i < src.length; i += 4) {
    if (src[i] < 250) {
      hasAlpha = true;
      break;
    }
  }
  if (!hasAlpha) return out;

  const filled = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (out[p * 4 + 3] > 8) filled[p] = 1;
  }

  // 5-pixel morphological color bleed around alpha boundaries
  for (let pass = 0; pass < 5; pass++) {
    const nextFilled = new Uint8Array(filled);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (filled[p]) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        if (x > 0 && filled[p - 1]) {
          const j = (p - 1) * 4;
          sr += out[j]; sg += out[j + 1]; sb += out[j + 2]; cnt++;
        }
        if (x + 1 < w && filled[p + 1]) {
          const j = (p + 1) * 4;
          sr += out[j]; sg += out[j + 1]; sb += out[j + 2]; cnt++;
        }
        if (y > 0 && filled[p - w]) {
          const j = (p - w) * 4;
          sr += out[j]; sg += out[j + 1]; sb += out[j + 2]; cnt++;
        }
        if (y + 1 < h && filled[p + w]) {
          const j = (p + w) * 4;
          sr += out[j]; sg += out[j + 1]; sb += out[j + 2]; cnt++;
        }
        if (cnt > 0) {
          const o4 = p * 4;
          out[o4] = Math.round(sr / cnt);
          out[o4 + 1] = Math.round(sg / cnt);
          out[o4 + 2] = Math.round(sb / cnt);
          out[o4 + 3] = 255;
          nextFilled[p] = 1;
        }
      }
    }
    filled.set(nextFilled);
  }
  return out;
}

function buildLinearTileWeights(tileW: number, tileH: number, overlap: number): Float32Array {
  const weights = new Float32Array(tileW * tileH);
  for (let y = 0; y < tileH; y++) {
    const wy =
      overlap > 0
        ? Math.min(1, (y + 1) / overlap, (tileH - y) / overlap)
        : 1;
    for (let x = 0; x < tileW; x++) {
      const wx =
        overlap > 0
          ? Math.min(1, (x + 1) / overlap, (tileW - x) / overlap)
          : 1;
      weights[y * tileW + x] = Math.max(1e-3, wx * wy);
    }
  }
  return weights;
}

function computeAxisStarts(dim: number, tileSize: number, overlap: number): number[] {
  if (dim <= tileSize) return [0];
  const stride = Math.max(64, tileSize - overlap);
  const starts: number[] = [];
  for (let p = 0; p + tileSize < dim; p += stride) {
    starts.push(p);
  }
  const last = Math.max(0, dim - tileSize);
  if (starts.length === 0 || starts[starts.length - 1] !== last) {
    starts.push(last);
  }
  return starts;
}

/**
 * Pure TypeScript fallback if OpenCV WASM fails to initialize (never occurs in normal environments).
 */
function fastChromaLumaBilateralFallback(
  tileRgba: Uint8ClampedArray,
  tw: number,
  th: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(tileRgba.length);
  const rChroma = 3;
  const rLuma = 2;
  const sigmaLuma2 = 2 * 20 * 20;
  const sigmaChroma2 = 2 * 38 * 38;

  const Y = new Float32Array(tw * th);
  const Cr = new Float32Array(tw * th);
  const Cb = new Float32Array(tw * th);
  for (let i = 0; i < tw * th; i++) {
    const r = tileRgba[i * 4];
    const g = tileRgba[i * 4 + 1];
    const b = tileRgba[i * 4 + 2];
    const yv = 0.299 * r + 0.587 * g + 0.114 * b;
    Y[i] = yv;
    Cr[i] = (r - yv) * 0.713 + 128;
    Cb[i] = (b - yv) * 0.564 + 128;
  }

  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const p = y * tw + x;
      const y0 = Y[p];
      const cr0 = Cr[p];
      const cb0 = Cb[p];

      let sumY = 0;
      let wY = 0;
      for (let dy = -rLuma; dy <= rLuma; dy++) {
        const ny = Math.max(0, Math.min(th - 1, y + dy));
        for (let dx = -rLuma; dx <= rLuma; dx++) {
          const nx = Math.max(0, Math.min(tw - 1, x + dx));
          const q = ny * tw + nx;
          const d = Y[q] - y0;
          const w = Math.exp(-(d * d) / sigmaLuma2);
          sumY += Y[q] * w;
          wY += w;
        }
      }

      let sumCr = 0;
      let sumCb = 0;
      let wC = 0;
      for (let dy = -rChroma; dy <= rChroma; dy++) {
        const ny = Math.max(0, Math.min(th - 1, y + dy));
        for (let dx = -rChroma; dx <= rChroma; dx++) {
          const nx = Math.max(0, Math.min(tw - 1, x + dx));
          const q = ny * tw + nx;
          const dc = Cr[q] - cr0;
          const db = Cb[q] - cb0;
          const w = Math.exp(-(dc * dc + db * db) / sigmaChroma2);
          sumCr += Cr[q] * w;
          sumCb += Cb[q] * w;
          wC += w;
        }
      }

      const fy = sumY / wY;
      const fcr = sumCr / wC - 128;
      const fcb = sumCb / wC - 128;
      const rr = fy + 1.402 * fcr;
      const gg = fy - 0.714 * fcr - 0.344 * fcb;
      const bb = fy + 1.772 * fcb;

      const i4 = p * 4;
      out[i4] = Math.max(0, Math.min(255, Math.round(rr)));
      out[i4 + 1] = Math.max(0, Math.min(255, Math.round(gg)));
      out[i4 + 2] = Math.max(0, Math.min(255, Math.round(bb)));
      out[i4 + 3] = tileRgba[i4 + 3];
    }
  }
  return out;
}

/**
 * Stage 1: Standard (non-AI) OpenCV.js Color Denoising.
 * Checks fastNlMeansDenoisingColored availability; in @techstark/opencv-js 5.0 it is omitted
 * from WASM build, so uses OpenCV YCrCb Edge-Preserving Bilateral Chroma+Luma Denoising
 * with gradient edge protection & seamless overlapping 512x512 tiles outside blocking UI frames.
 */
async function runStandardOpenCvDenoise(
  origRgba: Uint8ClampedArray,
  w: number,
  h: number,
  onProgress?: (p: DenoiseProgress) => void,
  signal?: AbortSignal
): Promise<{ outRgba: Uint8ClampedArray; engineLabel: string }> {
  throwIfAborted(signal);
  onProgress?.({ stage: 'Inicjalizacja silnika OpenCV.js...', percent: 8 });

  const { cv } = await initOpenCv();
  throwIfAborted(signal);

  const hasFastNlm = Boolean(cv && typeof cv.fastNlMeansDenoisingColored === 'function');
  const engineLabel = hasFastNlm
    ? 'OpenCV fastNlMeansDenoisingColored'
    : cv && typeof cv.bilateralFilter === 'function'
    ? 'OpenCV YCrCb Bilateral (bez AI)'
    : 'Klasyczny YCbCr Bilateral (bez AI)';

  const safeRgba = buildAlphaSafeRgba(origRgba, w, h);

  const tileSize = 512;
  const overlap = 24;
  const startsX = computeAxisStarts(w, tileSize, overlap);
  const startsY = computeAxisStarts(h, tileSize, overlap);
  const totalTiles = startsX.length * startsY.length;

  const pixels = w * h;
  const accR = new Float32Array(pixels);
  const accG = new Float32Array(pixels);
  const accB = new Float32Array(pixels);
  const accW = new Float32Array(pixels);

  let tileIdx = 0;
  for (const sy of startsY) {
    for (const sx of startsX) {
      throwIfAborted(signal);
      tileIdx++;
      onProgress?.({
        stage: `${engineLabel}: kafelek ${tileIdx}/${totalTiles}...`,
        percent: Math.round(12 + ((tileIdx - 1) / totalTiles) * 82),
      });

      const tw = Math.min(tileSize, w - sx);
      const th = Math.min(tileSize, h - sy);
      const tileBuf = new Uint8ClampedArray(tw * th * 4);
      for (let ty = 0; ty < th; ty++) {
        const srcRowStart = ((sy + ty) * w + sx) * 4;
        tileBuf.set(safeRgba.subarray(srcRowStart, srcRowStart + tw * 4), ty * tw * 4);
      }

      let denoisedRgbTile: Uint8Array | Uint8ClampedArray;
      let isRgbOnly = false;

      if (hasFastNlm) {
        const mats: Array<{ delete: () => void }> = [];
        try {
          const srcRgba = cv.matFromArray(th, tw, cv.CV_8UC4, tileBuf);
          mats.push(srcRgba);
          const srcRgb = new cv.Mat();
          mats.push(srcRgb);
          cv.cvtColor(srcRgba, srcRgb, cv.COLOR_RGBA2RGB);
          const dstRgb = new cv.Mat();
          mats.push(dstRgb);
          cv.fastNlMeansDenoisingColored(srcRgb, dstRgb, 6, 8, 7, 21);
          denoisedRgbTile = new Uint8Array(dstRgb.data);
          isRgbOnly = true;
        } finally {
          mats.forEach((m) => {
            try { m.delete(); } catch { /* ignore */ }
          });
        }
      } else if (cv && typeof cv.bilateralFilter === 'function' && typeof cv.cvtColor === 'function') {
        const mats: Array<{ delete: () => void }> = [];
        try {
          const srcRgba = cv.matFromArray(th, tw, cv.CV_8UC4, tileBuf);
          mats.push(srcRgba);
          const srcRgb = new cv.Mat();
          mats.push(srcRgb);
          cv.cvtColor(srcRgba, srcRgb, cv.COLOR_RGBA2RGB);

          const ycrcb = new cv.Mat();
          mats.push(ycrcb);
          cv.cvtColor(srcRgb, ycrcb, cv.COLOR_RGB2YCrCb);

          const channels = new cv.MatVector();
          mats.push(channels);
          cv.split(ycrcb, channels);

          const yCh = channels.get(0);
          const crCh = channels.get(1);
          const cbCh = channels.get(2);
          mats.push(yCh, crCh, cbCh);

          const yOut = new cv.Mat();
          const crOut = new cv.Mat();
          const cbOut = new cv.Mat();
          mats.push(yOut, crOut, cbOut);

          // Tight edge-preserving Luma filter + strong Chroma blotch filter
          cv.bilateralFilter(yCh, yOut, 7, 24, 6, cv.BORDER_DEFAULT);
          cv.bilateralFilter(crCh, crOut, 9, 44, 9, cv.BORDER_DEFAULT);
          cv.bilateralFilter(cbCh, cbOut, 9, 44, 9, cv.BORDER_DEFAULT);

          const mergedVec = new cv.MatVector();
          mats.push(mergedVec);
          mergedVec.push_back(yOut);
          mergedVec.push_back(crOut);
          mergedVec.push_back(cbOut);

          const merged = new cv.Mat();
          mats.push(merged);
          cv.merge(mergedVec, merged);

          const dstRgb = new cv.Mat();
          mats.push(dstRgb);
          cv.cvtColor(merged, dstRgb, cv.COLOR_YCrCb2RGB);

          denoisedRgbTile = new Uint8Array(dstRgb.data);
          isRgbOnly = true;
        } finally {
          mats.forEach((m) => {
            try { m.delete(); } catch { /* ignore */ }
          });
        }
      } else {
        denoisedRgbTile = fastChromaLumaBilateralFallback(tileBuf, tw, th);
        isRgbOnly = false;
      }

      const weights = buildLinearTileWeights(tw, th, overlap);
      for (let ty = 0; ty < th; ty++) {
        for (let tx = 0; tx < tw; tx++) {
          const tp = ty * tw + tx;
          const p = (sy + ty) * w + (sx + tx);
          const onOuterEdge =
            (sx === 0 && tx < overlap) ||
            (sy === 0 && ty < overlap) ||
            (sx + tw === w && tx >= tw - overlap) ||
            (sy + th === h && ty >= th - overlap);
          const wt = onOuterEdge ? 1 : weights[tp];

          const srcIdx = tp * 4;
          const dstIdx = isRgbOnly ? tp * 3 : tp * 4;

          // Subtle micro-texture & edge guard (keeps skin pores, eyelashes, hair natural)
          const origLum = 0.299 * tileBuf[srcIdx] + 0.587 * tileBuf[srcIdx + 1] + 0.114 * tileBuf[srcIdx + 2];
          const denLum =
            0.299 * denoisedRgbTile[dstIdx] +
            0.587 * denoisedRgbTile[dstIdx + 1] +
            0.114 * denoisedRgbTile[dstIdx + 2];
          const lumaDiff = Math.abs(origLum - denLum);
          // Retain crisp micro-edges when local detail contrast is genuine (>22 levels)
          const detailPreserve = lumaDiff > 22 ? Math.min(0.45, (lumaDiff - 22) / 55) : 0.08;

          const r = denoisedRgbTile[dstIdx] * (1 - detailPreserve) + tileBuf[srcIdx] * detailPreserve;
          const g = denoisedRgbTile[dstIdx + 1] * (1 - detailPreserve) + tileBuf[srcIdx + 1] * detailPreserve;
          const b = denoisedRgbTile[dstIdx + 2] * (1 - detailPreserve) + tileBuf[srcIdx + 2] * detailPreserve;

          accR[p] += r * wt;
          accG[p] += g * wt;
          accB[p] += b * wt;
          accW[p] += wt;
        }
      }

      // Yield between tiles so UI & Cancel buttons respond immediately
      await yieldToUi();
    }
  }

  const outRgba = new Uint8ClampedArray(origRgba.length);
  for (let p = 0; p < pixels; p++) {
    const invW = accW[p] > 0 ? 1 / accW[p] : 1;
    const i4 = p * 4;
    const alpha = origRgba[i4 + 3];
    if (alpha === 0) {
      outRgba[i4] = origRgba[i4];
      outRgba[i4 + 1] = origRgba[i4 + 1];
      outRgba[i4 + 2] = origRgba[i4 + 2];
      outRgba[i4 + 3] = 0;
    } else {
      outRgba[i4] = Math.max(0, Math.min(255, Math.round(accR[p] * invW)));
      outRgba[i4 + 1] = Math.max(0, Math.min(255, Math.round(accG[p] * invW)));
      outRgba[i4 + 2] = Math.max(0, Math.min(255, Math.round(accB[p] * invW)));
      outRgba[i4 + 3] = alpha;
    }
  }

  onProgress?.({ stage: 'Gotowe', percent: 100 });
  return { outRgba, engineLabel };
}

/**
 * Stage 2: Local AI Denoise via NAFNet-SIDD-width32 ONNX inside Web Worker (WebGPU / WASM).
 */
async function runAiNafnetInWorker(
  origRgba: Uint8ClampedArray,
  w: number,
  h: number,
  onProgress?: (p: DenoiseProgress) => void,
  signal?: AbortSignal
): Promise<{ outRgba: Uint8ClampedArray; engineLabel: string }> {
  throwIfAborted(signal);

  const safeRgba = buildAlphaSafeRgba(origRgba, w, h);

  // For massive images > 1536px, keep NAFNet inference responsive at <= 1536px working scale
  // and cleanly reconstruct full-resolution detail without blocking browser memory.
  const MAX_NAFNET_DIM = 1536;
  const maxDim = Math.max(w, h);
  let workW = w;
  let workH = h;
  let workRgba = safeRgba;

  if (maxDim > MAX_NAFNET_DIM) {
    const scale = MAX_NAFNET_DIM / maxDim;
    workW = Math.max(64, Math.round(w * scale));
    workH = Math.max(64, Math.round(h * scale));

    const srcC = document.createElement('canvas');
    srcC.width = w;
    srcC.height = h;
    const sctx = srcC.getContext('2d')!;
    sctx.putImageData(new ImageData(new Uint8ClampedArray(safeRgba), w, h), 0, 0);

    const dstC = document.createElement('canvas');
    dstC.width = workW;
    dstC.height = workH;
    const dctx = dstC.getContext('2d')!;
    dctx.drawImage(srcC, 0, 0, workW, workH);
    workRgba = dctx.getImageData(0, 0, workW, workH).data;
    srcC.width = 0;
    srcC.height = 0;
    dstC.width = 0;
    dstC.height = 0;
  }

  if (!activeAiWorker) {
    activeAiWorker = new Worker(new URL('./nafnet.worker.ts', import.meta.url), {
      type: 'module',
    });
  }
  const worker = activeAiWorker;
  const requestId = `naf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const rawBufferCopy = new Uint8ClampedArray(workRgba).buffer;

  const result = await new Promise<{
    rgba: Uint8ClampedArray;
    backend: 'webgpu' | 'wasm';
  }>((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      worker.postMessage({ type: 'abort' });
      // Terminate stuck/heavy WASM inference immediately and release worker RAM
      worker.terminate();
      if (activeAiWorker === worker) activeAiWorker = null;
      reject(new DOMException('Anulowano odszumianie AI.', 'AbortError'));
    };

    const onError = (err: ErrorEvent) => {
      cleanup();
      reject(new Error(err.message || 'Błąd Web Workera NAFNet ONNX.'));
    };

    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as
        | { type: 'progress'; requestId: string; stage: string; percent: number }
        | {
            type: 'done';
            requestId: string;
            backend: 'webgpu' | 'wasm';
            rgbaBuffer: ArrayBuffer;
          }
        | {
            type: 'error';
            requestId: string;
            aborted?: boolean;
            error: string;
          };

      if (!data || data.requestId !== requestId) return;
      if (data.type === 'progress') {
        onProgress?.({ stage: data.stage, percent: data.percent });
      } else if (data.type === 'done') {
        cleanup();
        resolve({
          rgba: new Uint8ClampedArray(data.rgbaBuffer),
          backend: data.backend,
        });
      } else if (data.type === 'error') {
        cleanup();
        if (data.aborted) {
          reject(new DOMException(data.error, 'AbortError'));
        } else {
          reject(new Error(data.error));
        }
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    worker.postMessage(
      {
        type: 'run',
        requestId,
        width: workW,
        height: workH,
        rgbaBuffer: rawBufferCopy,
      },
      [rawBufferCopy]
    );
  });

  // Restore exact full resolution & PNG alpha channel
  let finalRgba: Uint8ClampedArray;
  if (workW === w && workH === h) {
    finalRgba = result.rgba;
  } else {
    const denWorkC = document.createElement('canvas');
    denWorkC.width = workW;
    denWorkC.height = workH;
    denWorkC.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(result.rgba), workW, workH),
      0,
      0
    );

    const origWorkC = document.createElement('canvas');
    origWorkC.width = workW;
    origWorkC.height = workH;
    origWorkC.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(workRgba), workW, workH),
      0,
      0
    );

    const upDenC = document.createElement('canvas');
    upDenC.width = w;
    upDenC.height = h;
    upDenC.getContext('2d')!.drawImage(denWorkC, 0, 0, w, h);
    const upDen = upDenC.getContext('2d')!.getImageData(0, 0, w, h).data;

    const upOrigC = document.createElement('canvas');
    upOrigC.width = w;
    upOrigC.height = h;
    upOrigC.getContext('2d')!.drawImage(origWorkC, 0, 0, w, h);
    const upOrig = upOrigC.getContext('2d')!.getImageData(0, 0, w, h).data;

    finalRgba = new Uint8ClampedArray(origRgba.length);
    for (let i = 0; i < w * h * 4; i += 4) {
      // Joint residual transfer preserves genuine high-res edge details while removing noise
      const dr = upDen[i] - upOrig[i];
      const dg = upDen[i + 1] - upOrig[i + 1];
      const db = upDen[i + 2] - upOrig[i + 2];
      finalRgba[i] = Math.max(0, Math.min(255, Math.round(origRgba[i] + dr)));
      finalRgba[i + 1] = Math.max(0, Math.min(255, Math.round(origRgba[i + 1] + dg)));
      finalRgba[i + 2] = Math.max(0, Math.min(255, Math.round(origRgba[i + 2] + db)));
    }

    denWorkC.width = 0; denWorkC.height = 0;
    origWorkC.width = 0; origWorkC.height = 0;
    upDenC.width = 0; upDenC.height = 0;
    upOrigC.width = 0; upOrigC.height = 0;
  }

  for (let i = 0; i < origRgba.length; i += 4) {
    const a = origRgba[i + 3];
    if (a === 0) {
      finalRgba[i] = origRgba[i];
      finalRgba[i + 1] = origRgba[i + 1];
      finalRgba[i + 2] = origRgba[i + 2];
      finalRgba[i + 3] = 0;
    } else {
      finalRgba[i + 3] = a;
    }
  }

  onProgress?.({ stage: 'Gotowe', percent: 100 });
  return {
    outRgba: finalRgba,
    engineLabel: `NAFNet-SIDD-width32 ONNX (${result.backend.toUpperCase()})`,
  };
}

/**
 * Computes and caches full denoised image for (imageSrc, mode) without touching original file.
 */
export async function computeAndCacheDenoise(
  imageSrc: string,
  mode: DenoiseMode,
  onProgress?: (p: DenoiseProgress) => void,
  signal?: AbortSignal
): Promise<CachedDenoiseResult> {
  const existing = getCachedDenoise(imageSrc, mode);
  if (existing) {
    return existing;
  }

  const t0 = performance.now();
  const img = await loadImageElement(imageSrc);
  throwIfAborted(signal);

  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) {
    throw new Error('Wybrane zdjęcie ma nieprawidłowe wymiary.');
  }

  const workCanvas = document.createElement('canvas');
  workCanvas.width = w;
  workCanvas.height = h;
  const ctx = workCanvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);

  const { outRgba, engineLabel } =
    mode === 'standard'
      ? await runStandardOpenCvDenoise(imgData.data, w, h, onProgress, signal)
      : await runAiNafnetInWorker(imgData.data, w, h, onProgress, signal);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  outCanvas
    .getContext('2d')!
    .putImageData(new ImageData(new Uint8ClampedArray(outRgba), w, h), 0, 0);

  workCanvas.width = 0;
  workCanvas.height = 0;

  const entry: CachedDenoiseResult = {
    key: makeDenoiseCacheKey(imageSrc, mode),
    imageSrc,
    mode,
    canvas: outCanvas,
    width: w,
    height: h,
    engineLabel,
    elapsedMs: Math.round(performance.now() - t0),
  };
  setCachedDenoise(entry);
  return entry;
}

/**
 * Instantaneous non-destructive blending between original photo ImageData and cached denoised canvas
 * for Amount 0..100, preserving original alpha channel 100% intact.
 */
export function blendDenoisedImageData(
  targetImageData: ImageData,
  denoisedCanvas: HTMLCanvasElement,
  amount0to100: number,
  cropBox?: { x: number; y: number; w: number; h: number }
): void {
  const t = Math.max(0, Math.min(1, amount0to100 / 100));
  if (t <= 0 || denoisedCanvas.width === 0 || denoisedCanvas.height === 0) return;

  const { width: w, height: h, data } = targetImageData;
  if (!_blendScratchCanvas) {
    _blendScratchCanvas = document.createElement('canvas');
  }
  if (_blendScratchCanvas.width !== w || _blendScratchCanvas.height !== h) {
    _blendScratchCanvas.width = w;
    _blendScratchCanvas.height = h;
  }

  const sctx = _blendScratchCanvas.getContext('2d', { willReadFrequently: true })!;
  sctx.clearRect(0, 0, w, h);

  const sx = cropBox ? Math.round(cropBox.x * denoisedCanvas.width) : 0;
  const sy = cropBox ? Math.round(cropBox.y * denoisedCanvas.height) : 0;
  const sw = cropBox
    ? Math.max(1, Math.round(cropBox.w * denoisedCanvas.width))
    : denoisedCanvas.width;
  const sh = cropBox
    ? Math.max(1, Math.round(cropBox.h * denoisedCanvas.height))
    : denoisedCanvas.height;

  sctx.drawImage(denoisedCanvas, sx, sy, sw, sh, 0, 0, w, h);
  const denData = sctx.getImageData(0, 0, w, h).data;

  const invT = 1 - t;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;
    data[i] = Math.round(data[i] * invT + denData[i] * t);
    data[i + 1] = Math.round(data[i + 1] * invT + denData[i + 1] * t);
    data[i + 2] = Math.round(data[i + 2] * invT + denData[i + 2] * t);
    // data[i + 3] untouched to strictly preserve PNG alpha
  }
}
