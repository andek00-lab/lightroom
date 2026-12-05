import {
  AdjustmentMask,
  AdjustmentMaskSource,
  AdjustmentMaskValues,
  FaceLandmarks,
} from '../types/editor';
import {
  buildAnatomicalMasksForPerson,
  getEffectiveFacePersons,
} from './faceMeshEngine';
import { runBiRefNetSegmentation, refineBiRefNetAlpha } from './birefnetRemoval';

function clamp(v: number, min = 0, max = 255): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function hasMaskAdjustments(adj: AdjustmentMaskValues): boolean {
  return (
    adj.exposure !== 0 ||
    adj.contrast !== 0 ||
    adj.temperature !== 0 ||
    adj.tint !== 0 ||
    adj.saturation !== 0 ||
    adj.vibrance !== 0 ||
    adj.hueShift !== 0 ||
    adj.sharpness !== 0 ||
    adj.clarity !== 0
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) * 0.5;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(clamp01(l) * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(clamp01(hue2rgb(hn + 1 / 3)) * 255),
    Math.round(clamp01(hue2rgb(hn)) * 255),
    Math.round(clamp01(hue2rgb(hn - 1 / 3)) * 255),
  ];
}

function boxBlurRgbaLocal(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
): Uint8ClampedArray {
  const r = Math.max(1, Math.min(12, Math.round(radius)));
  const tmp = new Uint8ClampedArray(src.length);
  const dst = new Uint8ClampedArray(src.length);
  const div = r * 2 + 1;

  for (let y = 0; y < h; y++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    const row = y * w;
    for (let k = -r; k <= r; k++) {
      const idx = (row + Math.max(0, Math.min(w - 1, k))) * 4;
      sr += src[idx];
      sg += src[idx + 1];
      sb += src[idx + 2];
    }
    for (let x = 0; x < w; x++) {
      const outIdx = (row + x) * 4;
      tmp[outIdx] = sr / div;
      tmp[outIdx + 1] = sg / div;
      tmp[outIdx + 2] = sb / div;
      tmp[outIdx + 3] = src[outIdx + 3];
      const rem = (row + Math.max(0, Math.min(w - 1, x - r))) * 4;
      const add = (row + Math.max(0, Math.min(w - 1, x + r + 1))) * 4;
      sr += src[add] - src[rem];
      sg += src[add + 1] - src[rem + 1];
      sb += src[add + 2] - src[rem + 2];
    }
  }

  for (let x = 0; x < w; x++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (Math.max(0, Math.min(h - 1, k)) * w + x) * 4;
      sr += tmp[idx];
      sg += tmp[idx + 1];
      sb += tmp[idx + 2];
    }
    for (let y = 0; y < h; y++) {
      const outIdx = (y * w + x) * 4;
      dst[outIdx] = sr / div;
      dst[outIdx + 1] = sg / div;
      dst[outIdx + 2] = sb / div;
      dst[outIdx + 3] = tmp[outIdx + 3];
      const rem = (Math.max(0, Math.min(h - 1, y - r)) * w + x) * 4;
      const add = (Math.max(0, Math.min(h - 1, y + r + 1)) * w + x) * 4;
      sr += tmp[add] - tmp[rem];
      sg += tmp[add + 1] - tmp[rem + 1];
      sb += tmp[add + 2] - tmp[rem + 2];
    }
  }
  return dst;
}

function boxFilterFloat(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + Math.max(0, Math.min(w - 1, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum +=
        src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / win;
      sum +=
        tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return dst;
}

function alphaArrayToMaskDataUrl(alpha: Float32Array, w: number, h: number): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const imgData = ctx.createImageData(w, h);
  const d = imgData.data;
  for (let i = 0; i < alpha.length; i++) {
    const p = i * 4;
    d[p] = 255;
    d[p + 1] = 255;
    d[p + 2] = 255;
    d[p + 3] = Math.max(0, Math.min(255, Math.round(alpha[i] * 255)));
  }
  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL('image/png');
}

/**
 * Generates an automatic adjustment mask PNG data URL (white RGB with alpha weight)
 * for Sky, Subject, Face, or Background. Works 100% locally.
 */
export async function generateAutoAdjustmentMaskDataUrl(params: {
  source: Extract<AdjustmentMaskSource, 'auto-sky' | 'auto-subject' | 'auto-face' | 'auto-background'>;
  img: HTMLImageElement;
  landmarks: FaceLandmarks;
  imageSrc: string;
  existingLayerMask?: CanvasImageSource | null;
}): Promise<string> {
  const { source, img, landmarks, imageSrc, existingLayerMask } = params;
  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(32, Math.round(img.naturalWidth * scale));
  const h = Math.max(32, Math.round(img.naturalHeight * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  if (source === 'auto-face') {
    const alpha = new Float32Array(w * h);
    const persons = getEffectiveFacePersons(landmarks, w / Math.max(1, h)).filter((p) => p.enabled);
    for (const person of persons) {
      const { bounds, masks } = buildAnatomicalMasksForPerson(d, w, h, person);
      const bw = bounds.maxX - bounds.minX + 1;
      for (let y = bounds.minY; y <= bounds.maxY; y++) {
        const mRow = (y - bounds.minY) * bw;
        for (let x = bounds.minX; x <= bounds.maxX; x++) {
          const mIdx = mRow + (x - bounds.minX);
          const v = Math.max(masks.skin[mIdx], masks.lips[mIdx], masks.eyes[mIdx]);
          const idx = y * w + x;
          if (v > alpha[idx]) alpha[idx] = v;
        }
      }
    }
    return alphaArrayToMaskDataUrl(boxFilterFloat(alpha, w, h, 3), w, h);
  }

  if (source === 'auto-sky') {
    // Upper-region connected sky detector (luminance + blue/overcast smoothness + top-edge seed flood)
    const n = w * h;
    const skyProb = new Float32Array(n);
    const luma = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      luma[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }

    // Sample top 12% row sky color statistics
    let topR = 0;
    let topG = 0;
    let topB = 0;
    let topCount = 0;
    const sampleH = Math.max(4, Math.round(h * 0.1));
    for (let y = 0; y < sampleH; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const p = (y * w + x) * 4;
        topR += d[p];
        topG += d[p + 1];
        topB += d[p + 2];
        topCount++;
      }
    }
    const avgTopR = topR / Math.max(1, topCount);
    const avgTopG = topG / Math.max(1, topCount);
    const avgTopB = topB / Math.max(1, topCount);

    for (let y = 0; y < h; y++) {
      const yFrac = y / h;
      const verticalPrior = yFrac > 0.78 ? 0 : yFrac < 0.45 ? 1 : 1 - (yFrac - 0.45) / 0.33;
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const p = idx * 4;
        const r = d[p];
        const g = d[p + 1];
        const b = d[p + 2];
        const lum = luma[idx];

        // Smoothness check (low local gradient)
        const rx = x < w - 1 ? luma[idx + 1] : lum;
        const by = y < h - 1 ? luma[idx + w] : lum;
        const grad = Math.abs(rx - lum) + Math.abs(by - lum);
        const smoothW = clamp01(1 - (grad - 8) / 28);

        // Sky color cue: blue/cyan sky OR bright overcast/sunset sky matching top band
        const blueCue = clamp01((b - r * 0.78 + 18) / 64) * clamp01((lum - 70) / 80);
        const brightOvercast = clamp01((lum - 145) / 70);
        const topSim = clamp01(
          1 - Math.hypot(r - avgTopR, g - avgTopG, b - avgTopB) / 115
        );
        const colorW = Math.max(blueCue, brightOvercast * 0.85, topSim * 0.9);
        skyProb[idx] = verticalPrior * smoothW * colorW;
      }
    }

    // BFS connected flood from top edge rows so enclosed bright shirts below horizon aren't included
    const visited = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    for (let x = 0; x < w; x++) {
      if (skyProb[x] > 0.25) {
        visited[x] = 1;
        queue[tail++] = x;
      }
    }
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx < w - 1 ? cur + 1 : -1,
        cy > 0 ? cur - w : -1,
        cy < h - 1 ? cur + w : -1,
      ];
      for (const nb of neighbors) {
        if (nb >= 0 && !visited[nb] && skyProb[nb] > 0.22) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    const alpha = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      alpha[i] = visited[i] ? smoothstep((skyProb[i] - 0.18) / 0.5) : 0;
    }
    return alphaArrayToMaskDataUrl(boxFilterFloat(alpha, w, h, 4), w, h);
  }

  // 'auto-subject' or 'auto-background': reuse existing cutout mask if available, else local BiRefNet Lite (with saliency fallback)
  let subjectAlpha: Float32Array | null = null;
  if (existingLayerMask) {
    const mc = document.createElement('canvas');
    mc.width = w;
    mc.height = h;
    const mctx = mc.getContext('2d', { willReadFrequently: true })!;
    mctx.drawImage(existingLayerMask, 0, 0, w, h);
    const md = mctx.getImageData(0, 0, w, h).data;
    subjectAlpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) subjectAlpha[i] = md[i * 4 + 3] / 255;
  } else {
    try {
      const session = await runBiRefNetSegmentation(imageSrc);
      const refined = refineBiRefNetAlpha(session, {
        guidedMatting: true,
        smooth: 2,
        feather: 2,
        defringe: 20,
        expand: 0,
      });
      // Resample refined work alpha into (w, h)
      const sw = session.workWidth;
      const sh = session.workHeight;
      subjectAlpha = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        const sy = Math.min(sh - 1, Math.floor((y * sh) / h));
        for (let x = 0; x < w; x++) {
          const sx = Math.min(sw - 1, Math.floor((x * sw) / w));
          subjectAlpha[y * w + x] = refined[sy * sw + sx];
        }
      }
    } catch {
      // Pure local saliency fallback (center-prior vs border background histogram)
      subjectAlpha = new Float32Array(w * h);
      const borderSamples: Array<[number, number, number]> = [];
      for (let x = 0; x < w; x += 4) {
        const topP = x * 4;
        const botP = ((h - 1) * w + x) * 4;
        borderSamples.push([d[topP], d[topP + 1], d[topP + 2]]);
        borderSamples.push([d[botP], d[botP + 1], d[botP + 2]]);
      }
      let br = 0;
      let bg = 0;
      let bb = 0;
      for (const s of borderSamples) {
        br += s[0];
        bg += s[1];
        bb += s[2];
      }
      br /= Math.max(1, borderSamples.length);
      bg /= Math.max(1, borderSamples.length);
      bb /= Math.max(1, borderSamples.length);
      for (let y = 0; y < h; y++) {
        const ny = (y / h - 0.5) * 2;
        for (let x = 0; x < w; x++) {
          const nx = (x / w - 0.5) * 2;
          const centerPrior = clamp01(1 - Math.hypot(nx * 0.9, ny * 0.85) * 0.72);
          const p = (y * w + x) * 4;
          const colorDiff = Math.hypot(d[p] - br, d[p + 1] - bg, d[p + 2] - bb) / 95;
          subjectAlpha[y * w + x] = smoothstep(centerPrior * 0.55 + clamp01(colorDiff) * 0.55 - 0.22);
        }
      }
    }
  }

  if (source === 'auto-background') {
    for (let i = 0; i < subjectAlpha.length; i++) {
      subjectAlpha[i] = 1 - subjectAlpha[i];
    }
  }

  return alphaArrayToMaskDataUrl(boxFilterFloat(subjectAlpha, w, h, 2), w, h);
}

/**
 * Computes per-pixel mask weights [0..1] for an AdjustmentMask at (w, h).
 */
export function computeAdjustmentMaskWeights(
  mask: AdjustmentMask,
  w: number,
  h: number,
  decodedImages: Map<string, HTMLImageElement>
): Float32Array {
  const n = w * h;
  let weights: Float32Array = new Float32Array(n);

  if (mask.source === 'linear' && mask.linear) {
    const { startX, startY, endX, endY } = mask.linear;
    const dx = (endX - startX) * w;
    const dy = (endY - startY) * h;
    const lenSq = Math.max(1e-3, dx * dx + dy * dy);
    const px1 = startX * w;
    const py1 = startY * h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const proj = ((x - px1) * dx + (y - py1) * dy) / lenSq;
        // 1 at start -> smooth transition to 0 at end
        weights[y * w + x] = smoothstep(1 - proj);
      }
    }
  } else if (mask.source === 'radial' && mask.radial) {
    const { centerX, centerY, radiusX, radiusY } = mask.radial;
    const rcx = centerX * w;
    const rcy = centerY * h;
    const rrx = Math.max(4, radiusX * w);
    const rry = Math.max(4, radiusY * h);
    const soft = Math.max(0.05, Math.min(0.95, mask.feather / 100));
    for (let y = 0; y < h; y++) {
      const ny = (y - rcy) / rry;
      for (let x = 0; x < w; x++) {
        const nx = (x - rcx) / rrx;
        const dist = Math.hypot(nx, ny);
        if (dist >= 1) weights[y * w + x] = 0;
        else if (dist <= 1 - soft) weights[y * w + x] = 1;
        else weights[y * w + x] = smoothstep((1 - dist) / soft);
      }
    }
  } else {
    const dataUrl = mask.source === 'brush' ? mask.brushDataUrl : mask.autoDataUrl;
    const imgEl = dataUrl ? decodedImages.get(dataUrl) : undefined;
    if (imgEl && imgEl.naturalWidth > 0) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(imgEl, 0, 0, w, h);
      const md = ctx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < n; i++) {
        weights[i] = md[i * 4 + 3] / 255;
      }
      if (mask.feather > 0) {
        weights = boxFilterFloat(weights, w, h, Math.max(1, Math.round((mask.feather / 50) * 10)));
      }
    }
  }

  const opacityFactor = clamp01(mask.opacity / 100);
  if (mask.inverted || opacityFactor < 1) {
    for (let i = 0; i < n; i++) {
      const base = mask.inverted ? 1 - weights[i] : weights[i];
      weights[i] = base * opacityFactor;
    }
  }

  return weights;
}

/**
 * Applies all enabled localized Adjustment Masks onto an ImageData buffer cleanly.
 */
export function applyAdjustmentMasksToImageData(
  imageData: ImageData,
  masks: AdjustmentMask[] | undefined,
  decodedImages: Map<string, HTMLImageElement>
): ImageData {
  if (!masks || masks.length === 0) return imageData;
  const activeMasks = masks.filter((m) => m.enabled && m.opacity > 0 && hasMaskAdjustments(m.adjustments));
  if (activeMasks.length === 0) return imageData;

  const { width: w, height: h, data } = imageData;

  for (const mask of activeMasks) {
    const weights = computeAdjustmentMaskWeights(mask, w, h, decodedImages);
    const adj = mask.adjustments;
    const expMult = Math.pow(2, adj.exposure);
    const contrastFactor = 1 + adj.contrast / 100;
    const temp = adj.temperature / 100;
    const tint = adj.tint / 100;
    const sat = adj.saturation / 100;
    const vib = adj.vibrance / 100;
    const hueShift = adj.hueShift;
    const localAmt = (adj.clarity * 0.55 + adj.sharpness * 0.48) / 100;
    const blur = localAmt !== 0 ? boxBlurRgbaLocal(data, w, h, adj.clarity !== 0 ? 4 : 2) : null;

    for (let i = 0; i < w * h; i++) {
      const wt = weights[i];
      if (wt <= 0.005) continue;
      const idx = i * 4;
      if (data[idx + 3] === 0) continue;

      const origR = data[idx];
      const origG = data[idx + 1];
      const origB = data[idx + 2];
      let r = origR;
      let g = origG;
      let b = origB;

      if (blur && localAmt !== 0) {
        r += (r - blur[idx]) * localAmt;
        g += (g - blur[idx + 1]) * localAmt;
        b += (b - blur[idx + 2]) * localAmt;
      }

      if (temp !== 0 || tint !== 0) {
        r *= 1 + temp * 0.22 + tint * 0.08;
        g *= 1 - tint * 0.14;
        b *= 1 - temp * 0.22 + tint * 0.08;
      }

      if (expMult !== 1) {
        r *= expMult;
        g *= expMult;
        b *= expMult;
      }

      if (contrastFactor !== 1) {
        r = (r - 128) * contrastFactor + 128;
        g = (g - 128) * contrastFactor + 128;
        b = (b - 128) * contrastFactor + 128;
      }

      if (vib !== 0 || sat !== 0) {
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const avg = (r + g + b) / 3;
        const satNow = maxC > 0 ? (maxC - minC) / maxC : 0;
        const totalSat = Math.max(-1, sat + vib * (1 - satNow) * 0.85);
        r = avg + (r - avg) * (1 + totalSat);
        g = avg + (g - avg) * (1 + totalSat);
        b = avg + (b - avg) * (1 + totalSat);
      }

      if (hueShift !== 0) {
        const [hue, s, l] = rgbToHsl(clamp(r), clamp(g), clamp(b));
        if (s > 0.02) {
          const [nr, ng, nb] = hslToRgb(hue + hueShift, s, l);
          r = nr;
          g = ng;
          b = nb;
        }
      }

      data[idx] = clamp(origR + (r - origR) * wt);
      data[idx + 1] = clamp(origG + (g - origG) * wt);
      data[idx + 2] = clamp(origB + (b - origB) * wt);
    }
  }

  return imageData;
}

export function createEmptyAdjustmentBrushDataUrl(w = 640, h = 640): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);
  return c.toDataURL('image/png');
}

export function stampAdjustmentBrushStroke(
  ctx: CanvasRenderingContext2D,
  maskW: number,
  maskH: number,
  layerW: number,
  layerH: number,
  fromNorm: { u: number; v: number },
  toNorm: { u: number; v: number },
  brush: {
    mode: 'paint' | 'erase';
    size: number;
    hardness: number;
    opacity: number;
  }
) {
  const x0 = fromNorm.u * layerW;
  const y0 = fromNorm.v * layerH;
  const x1 = toNorm.u * layerW;
  const y1 = toNorm.v * layerH;

  const radius = Math.max(2, brush.size / 2);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1.5, radius * 0.22);
  const steps = Math.max(1, Math.ceil(dist / step));

  const rawOpacity = Math.max(0.05, Math.min(1, brush.opacity / 100));
  const stampAlpha = rawOpacity >= 0.98 ? 1 : Math.max(0.06, rawOpacity * 0.32);
  const hardRatio = Math.max(0, Math.min(0.99, brush.hardness / 100));

  ctx.save();
  ctx.scale(maskW / Math.max(1, layerW), maskH / Math.max(1, layerH));
  ctx.globalCompositeOperation = brush.mode === 'erase' ? 'destination-out' : 'source-over';

  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;

    if (hardRatio >= 0.96) {
      ctx.fillStyle =
        brush.mode === 'erase'
          ? `rgba(0, 0, 0, ${stampAlpha})`
          : `rgba(255, 255, 255, ${stampAlpha})`;
    } else {
      const grad = ctx.createRadialGradient(cx, cy, radius * hardRatio, cx, cy, radius);
      if (brush.mode === 'erase') {
        grad.addColorStop(0, `rgba(0, 0, 0, ${stampAlpha})`);
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        grad.addColorStop(0, `rgba(255, 255, 255, ${stampAlpha})`);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      }
      ctx.fillStyle = grad;
    }

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export function renderAdjustmentMaskRubylithCanvas(
  mask: AdjustmentMask,
  w: number,
  h: number,
  decodedImages: Map<string, HTMLImageElement>
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const weights = computeAdjustmentMaskWeights(mask, w, h, decodedImages);
  const imgData = ctx.createImageData(w, h);
  const d = imgData.data;
  for (let i = 0; i < weights.length; i++) {
    const wgt = weights[i];
    if (wgt <= 0.02) continue;
    const p = i * 4;
    d[p] = 239;
    d[p + 1] = 68;
    d[p + 2] = 68;
    d[p + 3] = Math.min(180, Math.round(wgt * 150));
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}
