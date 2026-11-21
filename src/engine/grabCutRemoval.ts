// Pure local OpenCV.js GrabCut + Guided Alpha Matting & Edge Refinement engine
// Zero AI models, zero server requests — runs 100% locally in browser WASM/Canvas.

import { getMaskDimensions } from './layerMask';

export interface GrabCutRectNorm {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface GrabCutRefinementOptions {
  smooth: number;       // 0..10
  feather: number;      // 0..20 (px)
  defringe: number;     // 0..100 (%)
  alphaMatting: boolean;
}

export interface GrabCutSession {
  workWidth: number;
  workHeight: number;
  rgba: Uint8ClampedArray;
  cvMaskData: Uint8Array;      // 0=BGD, 1=FGD, 2=PR_BGD, 3=PR_FGD
  userBrushSeeds: Uint8Array;  // 0=none, 1=keep(FGD), 2=remove(BGD)
  seedHistory: Uint8Array[];
  rawBinaryAlpha: Float32Array;
  hasSegmentation: boolean;
  lastRect: GrabCutRectNorm | null;
  engineUsed: 'opencv-grabcut' | 'classical-segmentation';
}

export interface GrabCutOpenCvStatus {
  ready: boolean;
  hasGrabCut: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OpenCvModule = any;

let _cvPromise: Promise<OpenCvModule | null> | null = null;
let _cvInstance: OpenCvModule | null = null;

export async function initOpenCv(): Promise<{ cv: OpenCvModule | null; hasGrabCut: boolean }> {
  if (_cvInstance) {
    return {
      cv: _cvInstance,
      hasGrabCut:
        typeof _cvInstance.Mat === 'function' && typeof _cvInstance.grabCut === 'function',
    };
  }

  if (!_cvPromise) {
    _cvPromise = (async () => {
      try {
        const mod: OpenCvModule = await import('@techstark/opencv-js');
        let candidate: OpenCvModule = mod?.default ?? mod;
        if (candidate && typeof candidate.then === 'function') {
          candidate = await candidate;
        }
        if (
          (!candidate || typeof candidate.Mat !== 'function') &&
          typeof (globalThis as Record<string, unknown>).cv !== 'undefined'
        ) {
          candidate = (globalThis as Record<string, unknown>).cv;
          if (candidate && typeof candidate.then === 'function') {
            candidate = await candidate;
          }
        }
        if (
          candidate &&
          typeof candidate.Mat !== 'function' &&
          typeof candidate === 'object' &&
          'onRuntimeInitialized' in candidate
        ) {
          await new Promise<void>((resolve) => {
            const prev = candidate.onRuntimeInitialized;
            candidate.onRuntimeInitialized = () => {
              if (typeof prev === 'function') prev();
              resolve();
            };
          });
        }
        if (candidate && typeof candidate.Mat === 'function') {
          _cvInstance = candidate;
          return candidate;
        }
        return null;
      } catch (err) {
        console.warn('[GrabCut] Failed to initialize OpenCV.js, using classical fallback:', err);
        return null;
      }
    })();
  }

  const cv = await _cvPromise;
  return {
    cv,
    hasGrabCut: Boolean(cv && typeof cv.Mat === 'function' && typeof cv.grabCut === 'function'),
  };
}

export function createGrabCutSession(
  img: HTMLImageElement,
  cropBox?: { x: number; y: number; w: number; h: number }
): GrabCutSession {
  const sx = cropBox ? Math.round(cropBox.x * img.naturalWidth) : 0;
  const sy = cropBox ? Math.round(cropBox.y * img.naturalHeight) : 0;
  const sw = cropBox ? Math.max(1, Math.round(cropBox.w * img.naturalWidth)) : img.naturalWidth;
  const sh = cropBox ? Math.max(1, Math.round(cropBox.h * img.naturalHeight)) : img.naturalHeight;

  const maxSide = 720;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const workWidth = Math.max(32, Math.round(sw * scale));
  const workHeight = Math.max(32, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = workWidth;
  canvas.height = workHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, workWidth, workHeight);
  const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, workWidth, workHeight).data);

  const count = workWidth * workHeight;
  return {
    workWidth,
    workHeight,
    rgba,
    cvMaskData: new Uint8Array(count),
    userBrushSeeds: new Uint8Array(count),
    seedHistory: [],
    rawBinaryAlpha: new Float32Array(count).fill(1),
    hasSegmentation: false,
    lastRect: null,
    engineUsed: 'opencv-grabcut',
  };
}

// Classical GMM-like color histogram + spatial segmentation fallback if cv.grabCut is unavailable
function runClassicalRectSegmentation(
  session: GrabCutSession,
  rx: number,
  ry: number,
  rw: number,
  rh: number
) {
  const { workWidth: w, workHeight: h, rgba, cvMaskData, userBrushSeeds, rawBinaryAlpha } = session;
  const bins = 16; // quantized 16x16x16 RGB color histogram
  const fgHist = new Float32Array(bins * bins * bins);
  const bgHist = new Float32Array(bins * bins * bins);
  let fgTotal = 0;
  let bgTotal = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const qr = rgba[p] >> 4;
      const qg = rgba[p + 1] >> 4;
      const qb = rgba[p + 2] >> 4;
      const binIdx = (qr << 8) | (qg << 4) | qb;
      const seed = userBrushSeeds[idx];
      const inRect = x >= rx && x < rx + rw && y >= ry && y < ry + rh;

      if (seed === 1 || (seed === 0 && inRect)) {
        fgHist[binIdx] += 1;
        fgTotal += 1;
      } else {
        bgHist[binIdx] += 1;
        bgTotal += 1;
      }
    }
  }

  const cx = rx + rw / 2;
  const cy = ry + rh / 2;
  const invRx = 1 / Math.max(1, rw * 0.5);
  const invRy = 1 / Math.max(1, rh * 0.5);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const seed = userBrushSeeds[idx];
      if (seed === 1) {
        cvMaskData[idx] = 1;
        rawBinaryAlpha[idx] = 1;
        continue;
      }
      if (seed === 2) {
        cvMaskData[idx] = 0;
        rawBinaryAlpha[idx] = 0;
        continue;
      }
      const inRect = x >= rx && x < rx + rw && y >= ry && y < ry + rh;
      if (!inRect) {
        cvMaskData[idx] = 0;
        rawBinaryAlpha[idx] = 0;
        continue;
      }
      const p = idx * 4;
      const qr = rgba[p] >> 4;
      const qg = rgba[p + 1] >> 4;
      const qb = rgba[p + 2] >> 4;
      const binIdx = (qr << 8) | (qg << 4) | qb;
      const pFg = (fgHist[binIdx] + 0.5) / Math.max(1, fgTotal + 2048);
      const pBg = (bgHist[binIdx] + 0.5) / Math.max(1, bgTotal + 2048);
      const dx = (x - cx) * invRx;
      const dy = (y - cy) * invRy;
      const radialPrior = Math.exp(-(dx * dx + dy * dy) * 0.55);
      const isFg = pFg * (0.65 + radialPrior) >= pBg * 1.05;
      cvMaskData[idx] = isFg ? 3 : 2;
      rawBinaryAlpha[idx] = isFg ? 1 : 0;
    }
  }
}

function clampRectToImage(norm: GrabCutRectNorm, w: number, h: number) {
  const x = Math.max(1, Math.min(w - 6, Math.round(norm.x * w)));
  const y = Math.max(1, Math.min(h - 6, Math.round(norm.y * h)));
  const maxW = w - x - 1;
  const maxH = h - y - 1;
  const rw = Math.max(4, Math.min(maxW, Math.round(norm.w * w)));
  const rh = Math.max(4, Math.min(maxH, Math.round(norm.h * h)));
  return { x, y, width: rw, height: rh };
}

export async function runGrabCutWithRect(
  session: GrabCutSession,
  normRect: GrabCutRectNorm,
  iterCount = 5
): Promise<GrabCutSession> {
  const { workWidth: w, workHeight: h, rgba } = session;
  const rectPx = clampRectToImage(normRect, w, h);
  session.lastRect = { ...normRect };
  session.userBrushSeeds.fill(0);
  session.seedHistory = [];

  const { cv, hasGrabCut } = await initOpenCv();

  if (hasGrabCut && cv) {
    const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
    let rgbaMat: OpenCvModule | null = null;
    let rgbMat: OpenCvModule | null = null;
    let maskMat: OpenCvModule | null = null;
    let bgdModel: OpenCvModule | null = null;
    let fgdModel: OpenCvModule | null = null;

    try {
      rgbaMat = cv.matFromImageData(imgData);
      rgbMat = new cv.Mat();
      cv.cvtColor(rgbaMat, rgbMat, cv.COLOR_RGBA2RGB);

      maskMat = new cv.Mat(h, w, cv.CV_8UC1, new cv.Scalar(cv.GC_BGD ?? 0));
      bgdModel = new cv.Mat();
      fgdModel = new cv.Mat();

      const cvRect = new cv.Rect(rectPx.x, rectPx.y, rectPx.width, rectPx.height);
      const iters = Math.max(1, Math.min(10, Math.round(iterCount)));
      cv.grabCut(
        rgbMat,
        maskMat,
        cvRect,
        bgdModel,
        fgdModel,
        iters,
        cv.GC_INIT_WITH_RECT ?? 0
      );

      const outMask: Uint8Array = maskMat.data;
      session.cvMaskData.set(outMask);
      const GC_FGD = cv.GC_FGD ?? 1;
      const GC_PR_FGD = cv.GC_PR_FGD ?? 3;
      for (let i = 0; i < outMask.length; i++) {
        const cls = outMask[i];
        session.rawBinaryAlpha[i] = cls === GC_FGD || cls === GC_PR_FGD ? 1 : 0;
      }
      session.engineUsed = 'opencv-grabcut';
      session.hasSegmentation = true;
      return session;
    } catch (err) {
      console.warn('[GrabCut] OpenCV grabCut rect failed, falling back to classical:', err);
    } finally {
      rgbaMat?.delete();
      rgbMat?.delete();
      maskMat?.delete();
      bgdModel?.delete();
      fgdModel?.delete();
    }
  }

  runClassicalRectSegmentation(session, rectPx.x, rectPx.y, rectPx.width, rectPx.height);
  session.engineUsed = 'classical-segmentation';
  session.hasSegmentation = true;
  return session;
}

export async function runGrabCutWithBrushSeeds(
  session: GrabCutSession,
  iterCount = 3
): Promise<GrabCutSession> {
  const { workWidth: w, workHeight: h, rgba, cvMaskData, userBrushSeeds } = session;
  if (!session.hasSegmentation) {
    // Initialize a default inner rect if user painted directly before dragging a rect
    const defaultRect: GrabCutRectNorm = { x: 0.08, y: 0.08, w: 0.84, h: 0.84 };
    session.lastRect = defaultRect;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const inDefault =
          x >= w * 0.08 && x <= w * 0.92 && y >= h * 0.08 && y <= h * 0.92;
        cvMaskData[idx] = inDefault ? 3 : 0;
      }
    }
  }

  const { cv, hasGrabCut } = await initOpenCv();
  if (hasGrabCut && cv) {
    const GC_BGD = cv.GC_BGD ?? 0;
    const GC_FGD = cv.GC_FGD ?? 1;
    const GC_PR_FGD = cv.GC_PR_FGD ?? 3;

    // Merge user brush seeds onto GrabCut trimap mask
    for (let i = 0; i < userBrushSeeds.length; i++) {
      if (userBrushSeeds[i] === 1) cvMaskData[i] = GC_FGD;
      else if (userBrushSeeds[i] === 2) cvMaskData[i] = GC_BGD;
    }

    const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
    let rgbaMat: OpenCvModule | null = null;
    let rgbMat: OpenCvModule | null = null;
    let maskMat: OpenCvModule | null = null;
    let bgdModel: OpenCvModule | null = null;
    let fgdModel: OpenCvModule | null = null;

    try {
      rgbaMat = cv.matFromImageData(imgData);
      rgbMat = new cv.Mat();
      cv.cvtColor(rgbaMat, rgbMat, cv.COLOR_RGBA2RGB);

      maskMat = new cv.Mat(h, w, cv.CV_8UC1);
      maskMat.data.set(cvMaskData);
      bgdModel = new cv.Mat();
      fgdModel = new cv.Mat();

      const dummyRect = new cv.Rect(0, 0, 1, 1);
      const iters = Math.max(1, Math.min(8, Math.round(iterCount)));
      cv.grabCut(
        rgbMat,
        maskMat,
        dummyRect,
        bgdModel,
        fgdModel,
        iters,
        cv.GC_INIT_WITH_MASK ?? 1
      );

      const outMask: Uint8Array = maskMat.data;
      session.cvMaskData.set(outMask);
      for (let i = 0; i < outMask.length; i++) {
        if (userBrushSeeds[i] === 1) {
          session.rawBinaryAlpha[i] = 1;
        } else if (userBrushSeeds[i] === 2) {
          session.rawBinaryAlpha[i] = 0;
        } else {
          const cls = outMask[i];
          session.rawBinaryAlpha[i] = cls === GC_FGD || cls === GC_PR_FGD ? 1 : 0;
        }
      }
      session.engineUsed = 'opencv-grabcut';
      session.hasSegmentation = true;
      return session;
    } catch (err) {
      console.warn('[GrabCut] OpenCV mask refinement failed, applying direct seed fallback:', err);
    } finally {
      rgbaMat?.delete();
      rgbMat?.delete();
      maskMat?.delete();
      bgdModel?.delete();
      fgdModel?.delete();
    }
  }

  // Classical fallback: apply seeds directly + local color propagation
  if (session.lastRect) {
    const rectPx = clampRectToImage(session.lastRect, w, h);
    runClassicalRectSegmentation(session, rectPx.x, rectPx.y, rectPx.width, rectPx.height);
  } else {
    for (let i = 0; i < userBrushSeeds.length; i++) {
      if (userBrushSeeds[i] === 1) session.rawBinaryAlpha[i] = 1;
      else if (userBrushSeeds[i] === 2) session.rawBinaryAlpha[i] = 0;
    }
  }
  session.hasSegmentation = true;
  return session;
}

export function pushSeedSnapshot(session: GrabCutSession) {
  session.seedHistory.push(new Uint8Array(session.userBrushSeeds));
  if (session.seedHistory.length > 25) session.seedHistory.shift();
}

export function undoSeedStroke(session: GrabCutSession): boolean {
  const prev = session.seedHistory.pop();
  if (!prev) return false;
  session.userBrushSeeds.set(prev);
  return true;
}

export function stampSeedStroke(
  session: GrabCutSession,
  fromNorm: { u: number; v: number },
  toNorm: { u: number; v: number },
  radiusWorkPx: number,
  mode: 'keep' | 'remove'
) {
  const { workWidth: w, workHeight: h, userBrushSeeds, rawBinaryAlpha } = session;
  const x0 = fromNorm.u * w;
  const y0 = fromNorm.v * h;
  const x1 = toNorm.u * w;
  const y1 = toNorm.v * h;
  const r = Math.max(1.5, radiusWorkPx);
  const rSq = r * r;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, r * 0.35)));
  const seedVal = mode === 'keep' ? 1 : 2;
  const alphaVal = mode === 'keep' ? 1 : 0;

  for (let s = 0; s <= steps; s++) {
    const t = steps === 0 ? 0 : s / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    const minX = Math.max(0, Math.floor(cx - r));
    const maxX = Math.min(w - 1, Math.ceil(cx + r));
    const minY = Math.max(0, Math.floor(cy - r));
    const maxY = Math.min(h - 1, Math.ceil(cy + r));

    for (let py = minY; py <= maxY; py++) {
      const offY = py - cy;
      for (let px = minX; px <= maxX; px++) {
        const offX = px - cx;
        if (offX * offX + offY * offY <= rSq) {
          const idx = py * w + px;
          userBrushSeeds[idx] = seedVal;
          rawBinaryAlpha[idx] = alphaVal;
        }
      }
    }
  }
}

// Fast O(N) separable sliding-window box filter for 2D Float32Array
function boxFilterFloat(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(w - 1, r); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / count;
      const addIdx = x + r + 1;
      const remIdx = x - r;
      if (addIdx < w) {
        sum += src[row + addIdx];
        count++;
      }
      if (remIdx >= 0) {
        sum -= src[row + remIdx];
        count--;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(h - 1, r); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / count;
      const addIdx = y + r + 1;
      const remIdx = y - r;
      if (addIdx < h) {
        sum += tmp[addIdx * w + x];
        count++;
      }
      if (remIdx >= 0) {
        sum -= tmp[remIdx * w + x];
        count--;
      }
    }
  }

  return dst;
}

// Fast O(N) Guided Image Filter (He et al.) for local edge-aligned alpha matting (hair/edges)
function applyGuidedAlphaMatting(
  alpha: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  radius = 6,
  eps = 0.0022
): Float32Array {
  const n = w * h;
  // 1) Identify uncertain boundary trimap band (~radius pixels around alpha transitions)
  const blurredBoundary = boxFilterFloat(alpha, w, h, radius);

  // 2) Normalized luminance guidance image I in [0..1]
  const guideI = new Float32Array(n);
  const guideII = new Float32Array(n);
  const guideIp = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lum = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
    guideI[i] = lum;
    guideII[i] = lum * lum;
    guideIp[i] = lum * alpha[i];
  }

  const meanI = boxFilterFloat(guideI, w, h, radius);
  const meanP = boxFilterFloat(alpha, w, h, radius);
  const corrI = boxFilterFloat(guideII, w, h, radius);
  const corrIp = boxFilterFloat(guideIp, w, h, radius);

  const aArr = new Float32Array(n);
  const bArr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = corrI[i] - meanI[i] * meanI[i];
    const covIp = corrIp[i] - meanI[i] * meanP[i];
    const a = covIp / (varI + eps);
    aArr[i] = a;
    bArr[i] = meanP[i] - a * meanI[i];
  }

  const meanA = boxFilterFloat(aArr, w, h, radius);
  const meanB = boxFilterFloat(bArr, w, h, radius);

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const bVal = blurredBoundary[i];
    // Blend guided matte ONLY in the transition band (0.04 < bVal < 0.96)
    if (bVal > 0.04 && bVal < 0.96) {
      const q = Math.max(0, Math.min(1, meanA[i] * guideI[i] + meanB[i]));
      // Smooth weight peaks at bVal = 0.5 (edge center)
      const bandWeight = 1 - Math.abs(bVal - 0.5) * 2;
      out[i] = alpha[i] * (1 - bandWeight) + q * bandWeight;
    } else {
      out[i] = alpha[i];
    }
  }
  return out;
}

// Local background-color-spill detection & edge halo suppression (purely in alpha)
function applyAlphaDefringe(
  alpha: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  strengthPct: number
): Float32Array {
  if (strengthPct <= 0) return alpha;
  const strength = Math.max(0, Math.min(1, strengthPct / 100));
  const n = w * h;

  // Estimate local exterior background RGB & interior foreground RGB via weighted box filters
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
    if (a < 0.1) {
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

  // Detect pixels right next to the edge (blurred alpha in (0.04..0.96))
  const edgeZone = boxFilterFloat(alpha, w, h, 2);
  const out = new Float32Array(alpha);

  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a <= 0.01) continue;
    const ez = edgeZone[i];
    if (ez >= 0.97) continue; // deep interior: untouched!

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

    // If pixel looks much closer to local background color than interior foreground color,
    // attenuate its fringe alpha proportionally to strength
    if (dBg < dFg * 1.15) {
      const spill = Math.max(0, Math.min(1, 1 - dBg / Math.max(12, dFg * 1.15)));
      const choke = 1 - strength * (0.45 + 0.55 * spill);
      out[i] = Math.max(0, a * choke);
    } else if (a < 0.85) {
      // Slightly tighten weak semi-transparent fringe pixels
      const gamma = 1 + strength * 0.85;
      out[i] = Math.pow(a, gamma);
    }
  }

  return out;
}

export function refineGrabCutAlpha(
  session: GrabCutSession,
  options: GrabCutRefinementOptions
): Float32Array {
  const { workWidth: w, workHeight: h, rgba, rawBinaryAlpha, userBrushSeeds } = session;
  let alpha: Float32Array = new Float32Array(rawBinaryAlpha);

  // 1) Wygładzanie konturu (0..10): smooth stair-stepping + crisp edge S-curve
  if (options.smooth > 0) {
    const r = Math.max(1, Math.round(options.smooth * 0.65));
    const smoothed = boxFilterFloat(alpha, w, h, r);
    const contrast = 3.2;
    for (let i = 0; i < alpha.length; i++) {
      const v = (smoothed[i] - 0.5) * contrast + 0.5;
      alpha[i] = v <= 0 ? 0 : v >= 1 ? 1 : v;
    }
  }

  // 2) Alpha Matting dla włosów i drobnych krawędzi (Guided Image Filter)
  if (options.alphaMatting) {
    alpha = applyGuidedAlphaMatting(alpha, rgba, w, h, 6, 0.0022);
  }

  // 3) Feather (miękka krawędź, 0..20 px)
  if (options.feather > 0) {
    const r = Math.max(1, Math.round(options.feather * (Math.max(w, h) / 720) * 0.7));
    const pass1 = boxFilterFloat(alpha, w, h, r);
    alpha = boxFilterFloat(pass1, w, h, Math.max(1, Math.round(r * 0.7)));
  }

  // 4) Defringe (usuwanie kolorowej poświaty tła z krawędzi, 0..100%)
  if (options.defringe > 0) {
    alpha = applyAlphaDefringe(alpha, rgba, w, h, options.defringe);
  }

  // Respect explicit user "Zachowaj" / "Usuń" brush strokes cleanly at core stroke centers
  for (let i = 0; i < userBrushSeeds.length; i++) {
    if (userBrushSeeds[i] === 1 && alpha[i] < 0.92) {
      alpha[i] = Math.max(alpha[i], 0.96);
    } else if (userBrushSeeds[i] === 2 && alpha[i] > 0.08) {
      alpha[i] = Math.min(alpha[i], 0.04);
    }
  }

  return alpha;
}

export function renderRefinedCutoutToCanvas(
  session: GrabCutSession,
  alphaFloat: Float32Array,
  targetCanvas: HTMLCanvasElement
) {
  const { workWidth: w, workHeight: h, rgba } = session;
  if (targetCanvas.width !== w || targetCanvas.height !== h) {
    targetCanvas.width = w;
    targetCanvas.height = h;
  }
  const ctx = targetCanvas.getContext('2d')!;
  const out = ctx.createImageData(w, h);
  const d = out.data;
  for (let i = 0; i < alphaFloat.length; i++) {
    const p = i * 4;
    d[p] = rgba[p];
    d[p + 1] = rgba[p + 1];
    d[p + 2] = rgba[p + 2];
    d[p + 3] = Math.max(0, Math.min(255, Math.round(alphaFloat[i] * 255)));
  }
  ctx.putImageData(out, 0, 0);
}

export function renderRefinedMaskToDataUrl(
  alphaFloat: Float32Array,
  workW: number,
  workH: number,
  layerWidth: number,
  layerHeight: number
): string {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = workW;
  srcCanvas.height = workH;
  const sctx = srcCanvas.getContext('2d')!;
  const imgData = sctx.createImageData(workW, workH);
  const d = imgData.data;
  for (let i = 0; i < alphaFloat.length; i++) {
    const p = i * 4;
    d[p] = 255;
    d[p + 1] = 255;
    d[p + 2] = 255;
    d[p + 3] = Math.max(0, Math.min(255, Math.round(alphaFloat[i] * 255)));
  }
  sctx.putImageData(imgData, 0, 0);

  const { w: maskW, h: maskH } = getMaskDimensions(layerWidth, layerHeight);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = maskW;
  outCanvas.height = maskH;
  const octx = outCanvas.getContext('2d')!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(srcCanvas, 0, 0, maskW, maskH);
  return outCanvas.toDataURL('image/png');
}
