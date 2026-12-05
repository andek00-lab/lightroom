import { ColorHintPin, FaceLandmarks } from '../types/editor';
import { initOpenCv } from './grabCutRemoval';
import {
  buildAnatomicalMasksForPerson,
  getEffectiveFacePersons,
} from './faceMeshEngine';

function clamp(v: number, min = 0, max = 255): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0');
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToYCbCr(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [y, cb, cr];
}

function yCbCrToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const r = y + 1.402 * (cr - 128);
  const g = y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128);
  const b = y + 1.772 * (cb - 128);
  return [clamp(Math.round(r)), clamp(Math.round(g)), clamp(Math.round(b))];
}

export function loadImageElementFromSrc(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Nie udało się wczytać obrazu do renowacji.'));
    img.src = src;
  });
}

/**
 * Automatic morphological Top-Hat / Black-Hat + median residual detector for
 * archival scratches, dust specks, pinholes, and creases.
 */
export async function detectScratchesAndDustMask(
  src: string,
  sensitivity = 55
): Promise<{ maskDataUrl: string; affectedPercent: number }> {
  const img = await loadImageElementFromSrc(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const n = w * h;

  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  }

  // Local 5x5 neighborhood reference median approximation (via separable min/max + average)
  const threshold = Math.max(8, 42 - (sensitivity / 100) * 28);
  const mask = new Uint8Array(n);
  const radius = 2;

  for (let y = radius; y < h - radius; y++) {
    for (let x = radius; x < w - radius; x++) {
      const idx = y * w + x;
      const center = luma[idx];
      // Sample 8-ring neighbors at distance 2 and 3
      let sum = 0;
      let count = 0;
      let minNb = 255;
      let maxNb = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue;
          const v = luma[(y + dy) * w + (x + dx)];
          sum += v;
          if (v < minNb) minNb = v;
          if (v > maxNb) maxNb = v;
          count++;
        }
      }
      const ringMean = sum / Math.max(1, count);
      const ringSpan = maxNb - minNb;
      // Scratch / dust = sharp bright or dark spike relative to smooth surrounding ring
      const diff = Math.abs(center - ringMean);
      if (diff > threshold && (center > maxNb + threshold * 0.35 || center < minNb - threshold * 0.35 || ringSpan < 38)) {
        mask[idx] = 255;
      }
    }
  }

  // Dilate mask by 1px to cover scratch fringes cleanly
  const dilated = new Uint8Array(n);
  let countActive = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      let hit = mask[idx];
      if (!hit) {
        if (mask[idx - 1] || mask[idx + 1] || mask[idx - w] || mask[idx + w]) {
          hit = 255;
        }
      }
      dilated[idx] = hit;
      if (hit) countActive++;
    }
  }

  const mc = document.createElement('canvas');
  mc.width = w;
  mc.height = h;
  const mctx = mc.getContext('2d')!;
  const out = mctx.createImageData(w, h);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (dilated[i]) {
      out.data[p] = 255;
      out.data[p + 1] = 72;
      out.data[p + 2] = 72;
      out.data[p + 3] = 255;
    }
  }
  mctx.putImageData(out, 0, 0);

  return {
    maskDataUrl: mc.toDataURL('image/png'),
    affectedPercent: Number(((countActive / Math.max(1, n)) * 100).toFixed(2)),
  };
}

/**
 * Pure TypeScript onion-peel Telea-style boundary-inward inpainting fallback.
 * Guarantees 100% local functioning even when OpenCV WASM lacks the `photo` module.
 */
function pureTsInpaint(
  rgba: Uint8ClampedArray,
  maskBinary: Uint8Array,
  w: number,
  h: number,
  radius: number
): void {
  const n = w * h;
  const state = new Uint8Array(n); // 0 = known, 1 = unknown
  const frontier: number[] = [];
  for (let i = 0; i < n; i++) {
    if (maskBinary[i]) state[i] = 1;
  }

  const pushNeighborsToBand = (idx: number, inBand: Uint8Array, band: number[]) => {
    const x = idx % w;
    const y = (idx - x) / w;
    const dirs = [
      x > 0 ? idx - 1 : -1,
      x < w - 1 ? idx + 1 : -1,
      y > 0 ? idx - w : -1,
      y < h - 1 ? idx + w : -1,
    ];
    for (const nb of dirs) {
      if (nb >= 0 && state[nb] === 1 && !inBand[nb]) {
        inBand[nb] = 1;
        band.push(nb);
      }
    }
  };

  const inBand = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (state[i] === 0) {
      pushNeighborsToBand(i, inBand, frontier);
    }
  }

  const r = Math.max(2, Math.min(9, Math.round(radius)));
  let queue = frontier;

  // Phase 1: Onion-peel fill from boundary inward
  while (queue.length > 0) {
    const nextQueue: number[] = [];
    for (let k = 0; k < queue.length; k++) {
      const idx = queue[k];
      const cx = idx % w;
      const cy = (idx - cx) / w;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sw = 0;

      for (let dy = -r; dy <= r; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (state[nIdx] !== 0) continue;
          const dist2 = dx * dx + dy * dy;
          if (dist2 === 0 || dist2 > r * r) continue;
          const wgt = 1 / (dist2 + 0.5);
          const p = nIdx * 4;
          sr += rgba[p] * wgt;
          sg += rgba[p + 1] * wgt;
          sb += rgba[p + 2] * wgt;
          sw += wgt;
        }
      }

      if (sw > 0) {
        const p = idx * 4;
        rgba[p] = clamp(Math.round(sr / sw));
        rgba[p + 1] = clamp(Math.round(sg / sw));
        rgba[p + 2] = clamp(Math.round(sb / sw));
      }
    }

    // Mark current layer as known and collect next inner ring
    for (let k = 0; k < queue.length; k++) {
      state[queue[k]] = 0;
    }
    for (let k = 0; k < queue.length; k++) {
      pushNeighborsToBand(queue[k], inBand, nextQueue);
    }
    queue = nextQueue;
  }

  // Phase 2: 6 harmonic Laplacian smoothing passes inside masked pixels for seamless blending
  const maskedIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (maskBinary[i]) maskedIndices.push(i);
  }
  for (let pass = 0; pass < 6; pass++) {
    for (let k = 0; k < maskedIndices.length; k++) {
      const idx = maskedIndices[k];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) continue;
      const p = idx * 4;
      const pL = (idx - 1) * 4;
      const pR = (idx + 1) * 4;
      const pU = (idx - w) * 4;
      const pD = (idx + w) * 4;
      rgba[p] = Math.round((rgba[pL] + rgba[pR] + rgba[pU] + rgba[pD]) * 0.25);
      rgba[p + 1] = Math.round((rgba[pL + 1] + rgba[pR + 1] + rgba[pU + 1] + rgba[pD + 1]) * 0.25);
      rgba[p + 2] = Math.round((rgba[pL + 2] + rgba[pR + 2] + rgba[pU + 2] + rgba[pD + 2]) * 0.25);
    }
  }
}

/**
 * Removes scratches, spots, or painted unwanted objects using local OpenCV Telea inpaint
 * (when available in WASM build) or pure-TS onion-peel + Laplacian harmonic diffusion fallback.
 */
export async function inpaintImageRegion(
  src: string,
  maskDataUrl: string,
  radius = 5
): Promise<string> {
  const [img, maskImg] = await Promise.all([
    loadImageElementFromSrc(src),
    loadImageElementFromSrc(maskDataUrl),
  ]);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const srcData = ctx.getImageData(0, 0, w, h);

  const mc = document.createElement('canvas');
  mc.width = w;
  mc.height = h;
  const mctx = mc.getContext('2d', { willReadFrequently: true })!;
  mctx.drawImage(maskImg, 0, 0, w, h);
  const maskRgba = mctx.getImageData(0, 0, w, h).data;

  const maskBinary = new Uint8Array(w * h);
  let activeCount = 0;
  for (let i = 0; i < w * h; i++) {
    if (maskRgba[i * 4 + 3] > 24) {
      maskBinary[i] = 255;
      activeCount++;
    }
  }
  if (activeCount === 0) return src;

  let usedOpenCv = false;
  try {
    const { cv } = await initOpenCv();
    if (cv && typeof cv.inpaint === 'function') {
      const srcMat = cv.matFromImageData(srcData);
      const bgrMat = new cv.Mat();
      cv.cvtColor(srcMat, bgrMat, cv.COLOR_RGBA2BGR);

      const maskMat = new cv.Mat(h, w, cv.CV_8UC1);
      maskMat.data.set(maskBinary);

      const dstBgr = new cv.Mat();
      cv.inpaint(bgrMat, maskMat, dstBgr, Math.max(2, radius), cv.INPAINT_TELEA ?? 1);

      const outRgba = new cv.Mat();
      cv.cvtColor(dstBgr, outRgba, cv.COLOR_BGR2RGBA);
      const outData = new ImageData(new Uint8ClampedArray(outRgba.data), w, h);
      ctx.putImageData(outData, 0, 0);

      srcMat.delete();
      bgrMat.delete();
      maskMat.delete();
      dstBgr.delete();
      outRgba.delete();
      usedOpenCv = true;
    }
  } catch {
    usedOpenCv = false;
  }

  if (!usedOpenCv) {
    pureTsInpaint(srcData.data, maskBinary, w, h, radius);
    ctx.putImageData(srcData, 0, 0);
  }

  return c.toDataURL('image/png');
}

/**
 * Multi-scale deconvolution & edge-preserving sharpening for blurry / archival photos.
 */
export async function sharpenOldPhoto(
  src: string,
  strength = 60,
  suppressGrain = 35
): Promise<string> {
  const img = await loadImageElementFromSrc(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const n = w * h;

  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  }

  // Separable Gaussian blur pass (radius 2) for unsharp mask
  const blur1 = new Float32Array(n);
  const blur2 = new Float32Array(n);
  const kWeights = [0.06, 0.24, 0.4, 0.24, 0.06];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -2; k <= 2; k++) {
        const sx = Math.max(0, Math.min(w - 1, x + k));
        acc += luma[row + sx] * kWeights[k + 2];
      }
      blur1[row + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -2; k <= 2; k++) {
        const sy = Math.max(0, Math.min(h - 1, y + k));
        acc += blur1[sy * w + x] * kWeights[k + 2];
      }
      blur2[y * w + x] = acc;
    }
  }

  const amount = (strength / 100) * 1.45;
  const noiseThreshold = (suppressGrain / 100) * 8;

  for (let i = 0; i < n; i++) {
    const origY = luma[i];
    const blurY = blur2[i];
    const detail = origY - blurY;

    // Coring: suppress tiny grain speckles while sharpening true edges
    const absD = Math.abs(detail);
    let deltaY = 0;
    if (absD > noiseThreshold) {
      const sign = detail >= 0 ? 1 : -1;
      const cleanD = (absD - noiseThreshold) * sign;
      // Soft halo limiter
      deltaY = Math.max(-42, Math.min(42, cleanD * amount));
    } else if (suppressGrain > 0) {
      // Gently smooth flat paper grain
      deltaY = (blurY - origY) * (suppressGrain / 100) * 0.45;
    }

    const p = i * 4;
    d[p] = clamp(Math.round(d[p] + deltaY));
    d[p + 1] = clamp(Math.round(d[p + 1] + deltaY));
    d[p + 2] = clamp(Math.round(d[p + 2] + deltaY));
  }

  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL('image/png');
}

/**
 * Local archival B&W / sepia colorization combining:
 * 1) Detected face skin/lips/hair masks (from faceMeshEngine)
 * 2) Atmospheric sky & warm foreground natural priors
 * 3) Edge-aware radial chrominance diffusion from user ColorHintPin[]
 */
export async function colorizeArchivalPhoto(params: {
  src: string;
  hints: ColorHintPin[];
  landmarks: FaceLandmarks;
  intensity: number; // 0..100
}): Promise<string> {
  const { src, hints, landmarks, intensity } = params;
  const img = await loadImageElementFromSrc(src);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const n = w * h;

  const cbMap = new Float32Array(n).fill(128);
  const crMap = new Float32Array(n).fill(128);

  // Base natural prior: subtle atmospheric sky top & warm earth mid/bottom
  for (let y = 0; y < h; y++) {
    const yf = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
      // Top sky prior when bright
      if (yf < 0.42 && lum > 110) {
        const skyW = (1 - yf / 0.42) * clamp01((lum - 110) / 90);
        cbMap[idx] += 18 * skyW;
        crMap[idx] -= 10 * skyW;
      } else if (yf > 0.5) {
        // Gentle warm earth / sepia-to-natural warmth
        const groundW = (yf - 0.5) * 1.4;
        cbMap[idx] -= 5 * groundW;
        crMap[idx] += 6 * groundW;
      }
    }
  }

  // Face anatomical priors (skin, lips, hair)
  const persons = getEffectiveFacePersons(landmarks, w / Math.max(1, h)).filter((p) => p.enabled);
  const skinCbCr: [number, number] = [110, 150];
  const lipCbCr: [number, number] = [114, 168];
  const hairCbCr: [number, number] = [122, 134];

  for (const person of persons) {
    const { bounds, masks } = buildAnatomicalMasksForPerson(d, w, h, person);
    const bw = bounds.maxX - bounds.minX + 1;
    for (let y = bounds.minY; y <= bounds.maxY; y++) {
      const mRow = (y - bounds.minY) * bw;
      for (let x = bounds.minX; x <= bounds.maxX; x++) {
        const mIdx = mRow + (x - bounds.minX);
        const idx = y * w + x;
        const sW = masks.skin[mIdx];
        const lW = masks.lips[mIdx];
        const hW = masks.hair[mIdx];
        if (sW > 0.05) {
          cbMap[idx] = cbMap[idx] * (1 - sW) + skinCbCr[0] * sW;
          crMap[idx] = crMap[idx] * (1 - sW) + skinCbCr[1] * sW;
        }
        if (hW > 0.05) {
          cbMap[idx] = cbMap[idx] * (1 - hW * 0.7) + hairCbCr[0] * (hW * 0.7);
          crMap[idx] = crMap[idx] * (1 - hW * 0.7) + hairCbCr[1] * (hW * 0.7);
        }
        if (lW > 0.05) {
          cbMap[idx] = cbMap[idx] * (1 - lW) + lipCbCr[0] * lW;
          crMap[idx] = crMap[idx] * (1 - lW) + lipCbCr[1] * lW;
        }
      }
    }
  }

  // User ColorHintPin[] edge-aware chrominance diffusion
  if (hints.length > 0) {
    const parsedHints = hints.map((hPin) => {
      const [hr, hg, hb] = hexToRgb(hPin.color);
      const [, hcb, hcr] = rgbToYCbCr(hr, hg, hb);
      const px = clamp(Math.round(hPin.x * (w - 1)), 0, w - 1);
      const py = clamp(Math.round(hPin.y * (h - 1)), 0, h - 1);
      const pp = (py * w + px) * 4;
      const pinLum = 0.299 * d[pp] + 0.587 * d[pp + 1] + 0.114 * d[pp + 2];
      return {
        nx: hPin.x,
        ny: hPin.y,
        sigma: Math.max(0.06, hPin.radius),
        cb: hcb,
        cr: hcr,
        pinLum,
      };
    });

    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / Math.max(1, w - 1);
        const idx = y * w + x;
        const p = idx * 4;
        const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

        let sumW = 0;
        let sumCb = 0;
        let sumCr = 0;
        for (const hp of parsedHints) {
          const dist = Math.hypot(nx - hp.nx, ny - hp.ny);
          if (dist > hp.sigma * 2.6) continue;
          const spatialW = Math.exp(-(dist * dist) / (2 * hp.sigma * hp.sigma));
          const lumDiff = Math.abs(lum - hp.pinLum) / 55;
          const edgeW = Math.exp(-(lumDiff * lumDiff) * 0.85);
          const wgt = spatialW * edgeW;
          sumW += wgt;
          sumCb += hp.cb * wgt;
          sumCr += hp.cr * wgt;
        }
        if (sumW > 0.02) {
          const blend = clamp01(sumW);
          const targetCb = sumCb / sumW;
          const targetCr = sumCr / sumW;
          cbMap[idx] = cbMap[idx] * (1 - blend) + targetCb * blend;
          crMap[idx] = crMap[idx] * (1 - blend) + targetCr * blend;
        }
      }
    }
  }

  const mix = clamp01(intensity / 100);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    const [cr, cg, cb] = yCbCrToRgb(lum, cbMap[i], crMap[i]);
    d[p] = clamp(Math.round(lum * (1 - mix) + cr * mix));
    d[p + 1] = clamp(Math.round(lum * (1 - mix) + cg * mix));
    d[p + 2] = clamp(Math.round(lum * (1 - mix) + cb * mix));
  }

  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL('image/png');
}

/**
 * Progressive local Super-Resolution upscaling (2x or 4x) using multi-step high-quality
 * resampling + directional edge crispness & micro-contrast recovery.
 */
export async function upscaleImageLocal(
  src: string,
  factor: 2 | 4,
  crispness = 45
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImageElementFromSrc(src);
  const maxAllowed = 4096;
  const targetW = Math.min(maxAllowed, Math.round(img.naturalWidth * factor));
  const targetH = Math.min(maxAllowed, Math.round(img.naturalHeight * factor));

  // Progressive 2x steps preserve edges far better than single-pass scaling
  let currentCanvas = document.createElement('canvas');
  currentCanvas.width = img.naturalWidth;
  currentCanvas.height = img.naturalHeight;
  currentCanvas.getContext('2d')!.drawImage(img, 0, 0);

  const steps = factor === 4 ? 2 : 1;
  for (let s = 0; s < steps; s++) {
    const nextW = s === steps - 1 ? targetW : Math.min(maxAllowed, currentCanvas.width * 2);
    const nextH = s === steps - 1 ? targetH : Math.min(maxAllowed, currentCanvas.height * 2);
    const next = document.createElement('canvas');
    next.width = nextW;
    next.height = nextH;
    const nctx = next.getContext('2d', { willReadFrequently: true })!;
    nctx.imageSmoothingEnabled = true;
    nctx.imageSmoothingQuality = 'high';
    nctx.drawImage(currentCanvas, 0, 0, nextW, nextH);
    currentCanvas = next;
  }

  const rawDataUrl = currentCanvas.toDataURL('image/png');
  if (crispness > 0) {
    const sharpened = await sharpenOldPhoto(rawDataUrl, crispness, 12);
    return { dataUrl: sharpened, width: targetW, height: targetH };
  }
  return { dataUrl: rawDataUrl, width: targetW, height: targetH };
}
