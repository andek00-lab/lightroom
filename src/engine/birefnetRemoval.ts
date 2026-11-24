import { loadImageElement } from './backgroundRemoval';
import type { BiRefNetBackendPreference } from './birefnet.worker';

export interface BiRefNetProgress {
  stage: string;
  percent: number;
}

export interface BiRefNetRefinementOptions {
  guidedMatting: boolean;
  smooth: number;     // 0..10
  feather: number;    // 0..20 px
  defringe: number;   // 0..100 %
  expand: number;     // -10..+10 px (shrink..expand)
}

export interface BiRefNetTelemetry {
  backend: 'webgpu' | 'wasm';
  variant: '512' | '768';
  matteSize: number;
  fromCache: boolean;
  sessionCreateMs: number;
  inferenceMs: number;
  totalMs: number;
  inputNames: string[];
  outputNames: string[];
  fallbackReason?: string;
}

export interface BiRefNetSessionData {
  origImg: HTMLImageElement;
  origWidth: number;
  origHeight: number;
  workWidth: number;
  workHeight: number;
  workRgba: Uint8ClampedArray;
  rawMatte: Float32Array;
  rawMatteSize: number;
  upsampledAlpha: Float32Array;
  userBrushSeeds: Uint8Array; // 0=none, 1=keep, 2=remove
  seedHistory: Uint8Array[];
  telemetry: BiRefNetTelemetry;
}

let sharedWorker: Worker | null = null;
let activeRequest: {
  requestId: string;
  reject: (err: Error) => void;
} | null = null;

function getSharedWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./birefnet.worker.ts', import.meta.url), {
      type: 'module',
    });
  }
  return sharedWorker;
}

export function releaseBiRefNetSession(): void {
  if (sharedWorker) {
    sharedWorker.postMessage({ type: 'release' });
  }
}

function boxFilterFloat(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return new Float32Array(src);
  const r = Math.min(radius, Math.floor(Math.min(w, h) / 2));
  if (r <= 0) return new Float32Array(src);

  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) {
      const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
      sum += src[rowOff + cx];
    }
    const win = r * 2 + 1;
    for (let x = 0; x < w; x++) {
      tmp[rowOff + x] = sum / win;
      const outX = x - r;
      const inX = x + r + 1;
      const left = outX < 0 ? 0 : outX;
      const right = inX >= w ? w - 1 : inX;
      sum += src[rowOff + right] - src[rowOff + left];
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) {
      const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
      sum += tmp[cy * w + x];
    }
    const win = r * 2 + 1;
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / win;
      const outY = y - r;
      const inY = y + r + 1;
      const top = outY < 0 ? 0 : outY;
      const bottom = inY >= h ? h - 1 : inY;
      sum += tmp[bottom * w + x] - tmp[top * w + x];
    }
  }

  return dst;
}

/**
 * Separable morphological dilation (isMax=true) or erosion (isMax=false) on float alpha [0..1]
 */
function morphAlpha(src: Float32Array, w: number, h: number, radius: number, isMax: boolean): Float32Array {
  const r = Math.max(0, Math.min(20, Math.round(radius)));
  if (r === 0) return new Float32Array(src);

  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      let best = src[off + x0];
      if (isMax) {
        for (let k = x0 + 1; k <= x1; k++) if (src[off + k] > best) best = src[off + k];
      } else {
        for (let k = x0 + 1; k <= x1; k++) if (src[off + k] < best) best = src[off + k];
      }
      tmp[off + x] = best;
    }
  }

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let best = tmp[y0 * w + x];
      if (isMax) {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = tmp[k * w + x];
          if (v > best) best = v;
        }
      } else {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = tmp[k * w + x];
          if (v < best) best = v;
        }
      }
      dst[y * w + x] = best;
    }
  }

  return dst;
}

/**
 * Edge-aware Guided Image Filter refinement on upsampled BiRefNet matte.
 * Preserves semi-transparent fine hair strands by locking transition edges onto the source photo.
 */
function applyEdgeGuidedMatting(
  alpha: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  radius = 5,
  eps = 0.0018
): Float32Array {
  const n = w * h;
  const guide = new Float32Array(n);
  const guideSq = new Float32Array(n);
  const guideAlpha = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const I = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
    guide[i] = I;
    guideSq[i] = I * I;
    guideAlpha[i] = I * alpha[i];
  }

  const meanI = boxFilterFloat(guide, w, h, radius);
  const meanP = boxFilterFloat(alpha, w, h, radius);
  const corrI = boxFilterFloat(guideSq, w, h, radius);
  const corrIP = boxFilterFloat(guideAlpha, w, h, radius);

  const aBuf = new Float32Array(n);
  const bBuf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, corrI[i] - meanI[i] * meanI[i]);
    const covIP = corrIP[i] - meanI[i] * meanP[i];
    const a = covIP / (varI + eps);
    aBuf[i] = a;
    bBuf[i] = meanP[i] - a * meanI[i];
  }

  const meanA = boxFilterFloat(aBuf, w, h, radius);
  const meanB = boxFilterFloat(bBuf, w, h, radius);

  // Apply guided refinement selectively inside edge / hair transition band
  const edgeZone = boxFilterFloat(alpha, w, h, 3);
  const out = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const orig = alpha[i];
    const ez = edgeZone[i];
    if (ez <= 0.015 || ez >= 0.985) {
      out[i] = orig;
      continue;
    }
    const q = meanA[i] * guide[i] + meanB[i];
    const clamped = q < 0 ? 0 : q > 1 ? 1 : q;
    // Blend 65% guided with 35% neural prediction to keep fine hair opacity natural
    out[i] = clamped * 0.65 + orig * 0.35;
  }

  return out;
}

function applyDefringe(
  alpha: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  strengthPct: number
): Float32Array {
  if (strengthPct <= 0) return alpha;
  const strength = Math.max(0, Math.min(1, strengthPct / 100));
  const n = w * h;

  const bgW = new Float32Array(n);
  const bgR = new Float32Array(n);
  const bgG = new Float32Array(n);
  const bgB = new Float32Array(n);

  const fgW = new Float32Array(n);
  const fgR = new Float32Array(n);
  const fgG = new Float32Array(n);
  const fgB = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    const p = i * 4;
    if (a < 0.08) {
      bgW[i] = 1;
      bgR[i] = rgba[p];
      bgG[i] = rgba[p + 1];
      bgB[i] = rgba[p + 2];
    } else if (a > 0.92) {
      fgW[i] = 1;
      fgR[i] = rgba[p];
      fgG[i] = rgba[p + 1];
      fgB[i] = rgba[p + 2];
    }
  }

  const r = 7;
  const sumBgW = boxFilterFloat(bgW, w, h, r);
  const sumBgR = boxFilterFloat(bgR, w, h, r);
  const sumBgG = boxFilterFloat(bgG, w, h, r);
  const sumBgB = boxFilterFloat(bgB, w, h, r);

  const sumFgW = boxFilterFloat(fgW, w, h, r);
  const sumFgR = boxFilterFloat(fgR, w, h, r);
  const sumFgG = boxFilterFloat(fgG, w, h, r);
  const sumFgB = boxFilterFloat(fgB, w, h, r);

  const edgeZone = boxFilterFloat(alpha, w, h, 2);
  const out = new Float32Array(alpha);

  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a <= 0.01) continue;
    if (edgeZone[i] >= 0.97) continue;

    const bw = sumBgW[i];
    const fw = sumFgW[i];
    if (bw < 0.01 || fw < 0.01) continue;

    const p = i * 4;
    const pr = rgba[p];
    const pg = rgba[p + 1];
    const pb = rgba[p + 2];

    const br = sumBgR[i] / bw;
    const bg = sumBgG[i] / bw;
    const bb = sumBgB[i] / bw;

    const fr = sumFgR[i] / fw;
    const fg = sumFgG[i] / fw;
    const fb = sumFgB[i] / fw;

    const dBg = Math.hypot(pr - br, pg - bg, pb - bb);
    const dFg = Math.hypot(pr - fr, pg - fg, pb - fb);

    if (dBg < dFg * 1.1) {
      const spill = Math.max(0, Math.min(1, 1 - dBg / Math.max(12, dFg * 1.1)));
      const choke = 1 - strength * (0.4 + 0.55 * spill);
      out[i] = Math.max(0, a * choke);
    } else if (a < 0.85) {
      const gamma = 1 + strength * 0.6;
      out[i] = Math.pow(a, gamma);
    }
  }

  return out;
}

function upsampleBilinearMatte(
  rawMatte: Float32Array,
  matteSize: number,
  targetW: number,
  targetH: number
): Float32Array {
  const out = new Float32Array(targetW * targetH);
  const scaleX = matteSize / targetW;
  const scaleY = matteSize / targetH;

  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(matteSize - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(matteSize - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * matteSize;
    const row1 = y1 * matteSize;

    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(matteSize - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(matteSize - 1, x0 + 1);
      const fx = sx - x0;

      const v00 = rawMatte[row0 + x0];
      const v10 = rawMatte[row0 + x1];
      const v01 = rawMatte[row1 + x0];
      const v11 = rawMatte[row1 + x1];

      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      out[y * targetW + x] = top + (bot - top) * fy;
    }
  }
  return out;
}

export async function runBiRefNetSegmentation(
  imageSrc: string,
  onProgress?: (p: BiRefNetProgress) => void,
  signal?: AbortSignal,
  backendPreference: BiRefNetBackendPreference = 'auto'
): Promise<BiRefNetSessionData> {
  const tStart = performance.now();
  onProgress?.({ stage: 'Wczytywanie zdjęcia źródłowego...', percent: 4 });

  const img = await loadImageElement(imageSrc);
  const origWidth = img.naturalWidth;
  const origHeight = img.naturalHeight;

  const maxWork = 1280;
  const scale = Math.min(1, maxWork / Math.max(origWidth, origHeight));
  const workWidth = Math.max(32, Math.round(origWidth * scale));
  const workHeight = Math.max(32, Math.round(origHeight * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = workWidth;
  workCanvas.height = workHeight;
  const ctx = workCanvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, workWidth, workHeight);
  const workRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, workWidth, workHeight).data);

  const worker = getSharedWorker();
  const requestId = `biref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  if (activeRequest) {
    worker.postMessage({ type: 'abort' });
    activeRequest.reject(new DOMException('Poprzednia operacja została zastąpiona.', 'AbortError'));
    activeRequest = null;
  }

  // Send a clean copy of workRgba buffer to worker so workRgba stays intact for guided matting
  const workerPayload = new Uint8ClampedArray(workRgba);

  const workerRes = await new Promise<{
    matte: Float32Array;
    matteSize: number;
    backend: 'webgpu' | 'wasm';
    variant: '512' | '768';
    fromCache: boolean;
    sessionCreateMs: number;
    inferenceMs: number;
    inputNames: string[];
    outputNames: string[];
    fallbackReason?: string;
  }>((resolve, reject) => {
    activeRequest = { requestId, reject };

    const cleanup = () => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (activeRequest?.requestId === requestId) activeRequest = null;
    };

    const onAbort = () => {
      worker.postMessage({ type: 'abort' });
      cleanup();
      reject(new DOMException('Operacja BiRefNet została anulowana.', 'AbortError'));
    };

    const onErr = (ev: ErrorEvent) => {
      cleanup();
      // Reset crashed worker instance cleanly
      sharedWorker?.terminate();
      sharedWorker = null;
      reject(new Error(`Błąd krytyczny Web Workera BiRefNet: ${ev.message || 'Nieznany błąd'}`));
    };

    const onMsg = (ev: MessageEvent) => {
      const d = ev.data as {
        type?: string;
        requestId?: string;
        stage?: string;
        percent?: number;
        success?: boolean;
        aborted?: boolean;
        error?: string;
        matteBuffer?: ArrayBuffer;
        matteSize?: number;
        backend?: 'webgpu' | 'wasm';
        variant?: '512' | '768';
        fromCache?: boolean;
        sessionCreateMs?: number;
        inferenceMs?: number;
        inputNames?: string[];
        outputNames?: string[];
        fallbackReason?: string;
      };
      if (d.requestId !== requestId) return;

      if (d.type === 'progress') {
        onProgress?.({ stage: d.stage || 'Przetwarzanie...', percent: d.percent ?? 50 });
        return;
      }

      if (d.type === 'done') {
        cleanup();
        if (d.success && d.matteBuffer && d.matteSize) {
          resolve({
            matte: new Float32Array(d.matteBuffer),
            matteSize: d.matteSize,
            backend: d.backend ?? 'wasm',
            variant: d.variant ?? '512',
            fromCache: Boolean(d.fromCache),
            sessionCreateMs: d.sessionCreateMs ?? 0,
            inferenceMs: d.inferenceMs ?? 0,
            inputNames: d.inputNames ?? ['input_image'],
            outputNames: d.outputNames ?? ['output_image'],
            fallbackReason: d.fallbackReason,
          });
        } else {
          reject(
            d.aborted
              ? new DOMException(d.error || 'Anulowano.', 'AbortError')
              : new Error(d.error || 'Nie udało się wygenerować maski BiRefNet.')
          );
        }
      }
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);

    worker.postMessage(
      {
        type: 'run',
        requestId,
        imageData: workerPayload.buffer,
        width: workWidth,
        height: workHeight,
        backendPreference,
      },
      [workerPayload.buffer]
    );
  });

  onProgress?.({ stage: 'Dopasowanie krawędzi włosów do zdjęcia źródłowego (Guided Filter)...', percent: 94 });
  const upsampledAlpha = upsampleBilinearMatte(
    workerRes.matte,
    workerRes.matteSize,
    workWidth,
    workHeight
  );

  onProgress?.({ stage: 'Gotowe', percent: 100 });

  return {
    origImg: img,
    origWidth,
    origHeight,
    workWidth,
    workHeight,
    workRgba,
    rawMatte: workerRes.matte,
    rawMatteSize: workerRes.matteSize,
    upsampledAlpha,
    userBrushSeeds: new Uint8Array(workWidth * workHeight),
    seedHistory: [],
    telemetry: {
      backend: workerRes.backend,
      variant: workerRes.variant,
      matteSize: workerRes.matteSize,
      fromCache: workerRes.fromCache,
      sessionCreateMs: workerRes.sessionCreateMs,
      inferenceMs: workerRes.inferenceMs,
      totalMs: Math.round(performance.now() - tStart),
      inputNames: workerRes.inputNames,
      outputNames: workerRes.outputNames,
      fallbackReason: workerRes.fallbackReason,
    },
  };
}

export function stampBiRefNetBrushStroke(
  session: BiRefNetSessionData,
  fromNorm: { x: number; y: number },
  toNorm: { x: number; y: number },
  brushMode: 'keep' | 'remove',
  brushSizePx: number
) {
  const { workWidth: w, workHeight: h, userBrushSeeds } = session;
  const val = brushMode === 'keep' ? 1 : 2;
  const r = Math.max(2, Math.round(brushSizePx * 0.5));
  const x0 = fromNorm.x * w;
  const y0 = fromNorm.y * h;
  const x1 = toNorm.x * w;
  const y1 = toNorm.y * h;
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, r * 0.35)));
  const rSq = r * r;

  for (let s = 0; s <= steps; s++) {
    const t = steps === 0 ? 0 : s / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(h - 1, cy + r);
    const minX = Math.max(0, cx - r);
    const maxX = Math.min(w - 1, cx + r);
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= rSq) {
          userBrushSeeds[y * w + x] = val;
        }
      }
    }
  }
}

export function refineBiRefNetAlpha(
  session: BiRefNetSessionData,
  options: BiRefNetRefinementOptions
): Float32Array {
  const { workWidth: w, workHeight: h, workRgba, upsampledAlpha, userBrushSeeds } = session;
  let alpha: Float32Array = new Float32Array(upsampledAlpha);

  // 1) Guided Alpha Matting against source photo edges (refines hair & fine transitions)
  if (options.guidedMatting) {
    alpha = applyEdgeGuidedMatting(alpha, workRgba, w, h, 5, 0.0018);
  }

  // 2) Expand / Shrink (-10..+10 px)
  if (options.expand !== 0) {
    const scaledRadius = Math.max(1, Math.round((Math.abs(options.expand) * Math.max(w, h)) / 1000));
    alpha = morphAlpha(alpha, w, h, scaledRadius, options.expand > 0);
  }

  // 3) Edge Smoothing (0..10)
  if (options.smooth > 0) {
    const r = Math.max(1, Math.round(options.smooth * 0.55));
    const blurred = boxFilterFloat(alpha, w, h, r);
    const contrast = 1.65;
    for (let i = 0; i < alpha.length; i++) {
      const v = (blurred[i] - 0.5) * contrast + 0.5;
      alpha[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
    }
  }

  // 4) Feather (0..20 px)
  if (options.feather > 0) {
    const r = Math.max(1, Math.round((options.feather * Math.max(w, h)) / 1100));
    const pass1 = boxFilterFloat(alpha, w, h, r);
    alpha = boxFilterFloat(pass1, w, h, Math.max(1, Math.round(r * 0.7)));
  }

  // 5) Defringe (0..100%)
  if (options.defringe > 0) {
    alpha = applyDefringe(alpha, workRgba, w, h, options.defringe);
  }

  // 6) Apply explicit user brush overrides ("Zachowaj" / "Usuń") with soft edge transition
  let hasBrush = false;
  for (let i = 0; i < userBrushSeeds.length; i++) {
    if (userBrushSeeds[i] !== 0) {
      hasBrush = true;
      break;
    }
  }
  if (hasBrush) {
    const keepMask = new Float32Array(w * h);
    const dropMask = new Float32Array(w * h);
    for (let i = 0; i < userBrushSeeds.length; i++) {
      if (userBrushSeeds[i] === 1) keepMask[i] = 1;
      else if (userBrushSeeds[i] === 2) dropMask[i] = 1;
    }
    const softKeep = boxFilterFloat(keepMask, w, h, 2);
    const softDrop = boxFilterFloat(dropMask, w, h, 2);
    for (let i = 0; i < alpha.length; i++) {
      if (softKeep[i] > 0.01) alpha[i] = Math.max(alpha[i], Math.min(1, softKeep[i] * 1.15));
      if (softDrop[i] > 0.01) alpha[i] = Math.min(alpha[i], Math.max(0, 1 - softDrop[i] * 1.15));
    }
  }

  return alpha;
}

export function renderRefinedRgbaDataUrl(
  session: BiRefNetSessionData,
  refinedAlpha: Float32Array
): string {
  const { workWidth: w, workHeight: h, workRgba } = session;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const imgData = ctx.createImageData(w, h);
  const d = imgData.data;
  for (let i = 0; i < refinedAlpha.length; i++) {
    const p = i * 4;
    d[p] = workRgba[p];
    d[p + 1] = workRgba[p + 1];
    d[p + 2] = workRgba[p + 2];
    d[p + 3] = Math.max(0, Math.min(255, Math.round(refinedAlpha[i] * 255)));
  }
  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL('image/png');
}

/**
 * Exports a non-destructive white-RGB alpha mask PNG Data URL at the original image resolution
 * (with edge-aware guided matting applied directly against the full-resolution photo up to 2400px,
 * and smooth high-quality upsampling if larger).
 */
export function buildFullResBiRefNetMaskDataUrl(
  session: BiRefNetSessionData,
  refinedWorkAlpha: Float32Array
): string {
  const { origImg, origWidth, origHeight, workWidth, workHeight } = session;

  // Put refined working alpha into a clean alpha-mask canvas
  const workMaskCanvas = document.createElement('canvas');
  workMaskCanvas.width = workWidth;
  workMaskCanvas.height = workHeight;
  const wctx = workMaskCanvas.getContext('2d')!;
  const wImgData = wctx.createImageData(workWidth, workHeight);
  const wd = wImgData.data;
  for (let i = 0; i < refinedWorkAlpha.length; i++) {
    const p = i * 4;
    wd[p] = 255;
    wd[p + 1] = 255;
    wd[p + 2] = 255;
    wd[p + 3] = Math.max(0, Math.min(255, Math.round(refinedWorkAlpha[i] * 255)));
  }
  wctx.putImageData(wImgData, 0, 0);

  // Target full original resolution (or capped at 4096px canvas limit)
  const outScale = Math.min(1, 4096 / Math.max(origWidth, origHeight));
  const outW = Math.max(1, Math.round(origWidth * outScale));
  const outH = Math.max(1, Math.round(origHeight * outScale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext('2d', { willReadFrequently: true })!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(workMaskCanvas, 0, 0, outW, outH);

  // When original image is up to 2400px, refine edge band directly on full-res RGB pixels
  if (Math.max(outW, outH) <= 2400 && (outW !== workWidth || outH !== workHeight)) {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = outW;
    origCanvas.height = outH;
    const rctx = origCanvas.getContext('2d', { willReadFrequently: true })!;
    rctx.drawImage(origImg, 0, 0, outW, outH);
    const fullRgba = rctx.getImageData(0, 0, outW, outH).data;
    const maskImgData = octx.getImageData(0, 0, outW, outH);
    const md = maskImgData.data;

    const fullAlpha = new Float32Array(outW * outH);
    for (let i = 0; i < fullAlpha.length; i++) {
      fullAlpha[i] = md[i * 4 + 3] / 255;
    }
    const sharpened = applyEdgeGuidedMatting(fullAlpha, fullRgba, outW, outH, 3, 0.0015);
    for (let i = 0; i < sharpened.length; i++) {
      const p = i * 4;
      md[p] = 255;
      md[p + 1] = 255;
      md[p + 2] = 255;
      md[p + 3] = Math.max(0, Math.min(255, Math.round(sharpened[i] * 255)));
    }
    octx.putImageData(maskImgData, 0, 0);
  }

  return outCanvas.toDataURL('image/png');
}
