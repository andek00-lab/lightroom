import {
  FaceLandmarks,
  FaceRetouchSettings,
  HistogramData,
  LightroomSettings,
  ToneCurvePoint,
} from '../types/editor';

function clamp(v: number, min = 0, max = 255): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [200, 80, 90];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

// Monotonic piecewise interpolation for Lightroom Tone Curve LUT (0..255)
export function buildCurveLut(points: ToneCurvePoint[]): Uint8Array {
  const lut = new Uint8Array(256);
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (sorted.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }

  // Natural cubic/hermite monotone tangents (Fritsch-Carlson)
  const n = sorted.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(Math.max(1e-5, sorted[i + 1].x - sorted[i].x));
    dy.push(sorted[i + 1].y - sorted[i].y);
    m.push(dy[i] / dx[i]);
  }
  const tangents = new Array<number>(n).fill(0);
  tangents[0] = m[0];
  tangents[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (m[i - 1] + m[i]) * 0.5;
    }
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= sorted[0].x) {
      lut[i] = Math.round(clamp01(sorted[0].y) * 255);
      continue;
    }
    if (x >= sorted[n - 1].x) {
      lut[i] = Math.round(clamp01(sorted[n - 1].y) * 255);
      continue;
    }
    let seg = 0;
    while (seg < n - 2 && x > sorted[seg + 1].x) seg++;
    const h = dx[seg];
    const t = (x - sorted[seg].x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y =
      h00 * sorted[seg].y +
      h10 * h * tangents[seg] +
      h01 * sorted[seg + 1].y +
      h11 * h * tangents[seg + 1];
    lut[i] = Math.round(clamp01(y) * 255);
  }
  return lut;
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
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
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

function hasHslAdjustment(lr: LightroomSettings): boolean {
  const channels = Object.values(lr.hsl);
  return channels.some((c) => c.hue !== 0 || c.saturation !== 0 || c.luminance !== 0);
}

function hasAnyRetouch(rt: FaceRetouchSettings): boolean {
  if (!rt.enabled) return false;
  return (
    rt.smooth > 0 ||
    rt.brighten > 0 ||
    rt.evenTone > 0 ||
    rt.darkCircles > 0 ||
    rt.matte > 0 ||
    rt.blemish > 0 ||
    rt.slimFace > 0 ||
    rt.vLine > 0 ||
    rt.eyeEnlarge > 0 ||
    rt.noseSlim > 0 ||
    rt.lipPlump > 0 ||
    rt.eyeBrighten > 0 ||
    rt.teethWhiten > 0 ||
    rt.lipstick > 0 ||
    rt.blush > 0 ||
    rt.contour > 0 ||
    rt.brows > 0
  );
}

// Fast separable box blur for surface/frequency-separation smoothing & clarity
function boxBlurRGBA(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
): Uint8ClampedArray {
  const r = Math.max(1, Math.min(18, Math.round(radius)));
  const tmp = new Uint8ClampedArray(src.length);
  const dst = new Uint8ClampedArray(src.length);
  const div = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    const rowOffset = y * w;
    for (let k = -r; k <= r; k++) {
      const idx = (rowOffset + clamp(k, 0, w - 1)) * 4;
      sr += src[idx];
      sg += src[idx + 1];
      sb += src[idx + 2];
    }
    for (let x = 0; x < w; x++) {
      const outIdx = (rowOffset + x) * 4;
      tmp[outIdx] = sr / div;
      tmp[outIdx + 1] = sg / div;
      tmp[outIdx + 2] = sb / div;
      tmp[outIdx + 3] = src[outIdx + 3];

      const removeX = clamp(x - r, 0, w - 1);
      const addX = clamp(x + r + 1, 0, w - 1);
      const rIdx = (rowOffset + removeX) * 4;
      const aIdx = (rowOffset + addX) * 4;
      sr += src[aIdx] - src[rIdx];
      sg += src[aIdx + 1] - src[rIdx + 1];
      sb += src[aIdx + 2] - src[rIdx + 2];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (clamp(k, 0, h - 1) * w + x) * 4;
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

      const removeY = clamp(y - r, 0, h - 1);
      const addY = clamp(y + r + 1, 0, h - 1);
      const rIdx = (removeY * w + x) * 4;
      const aIdx = (addY * w + x) * 4;
      sr += tmp[aIdx] - tmp[rIdx];
      sg += tmp[aIdx + 1] - tmp[rIdx + 1];
      sb += tmp[aIdx + 2] - tmp[rIdx + 2];
    }
  }
  return dst;
}

// Skin tone probability in YCbCr (0..1) so retouch affects ONLY real skin pixels
function skinProbability(r: number, g: number, b: number): number {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  // Wide natural human skin range across skin tones
  const dCb = cb < 75 ? (75 - cb) / 14 : cb > 130 ? (cb - 130) / 14 : 0;
  const dCr = cr < 130 ? (130 - cr) / 14 : cr > 178 ? (cr - 178) / 14 : 0;
  const dist = Math.sqrt(dCb * dCb + dCr * dCr);
  return clamp01(1 - dist);
}

// Smooth radial falloff inside ellipse (1 at center -> 0 at boundary)
function ellipseMask(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  softness = 0.45
): number {
  const nx = (x - cx) / Math.max(1, rx);
  const ny = (y - cy) / Math.max(1, ry);
  const d = Math.sqrt(nx * nx + ny * ny);
  if (d >= 1) return 0;
  if (d <= 1 - softness) return 1;
  const t = (1 - d) / softness;
  return t * t * (3 - 2 * t);
}

// Bilinear pixel sample for CapCut Face Reshape spatial warps
function sampleBilinear(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  fx: number,
  fy: number,
  out: [number, number, number, number]
) {
  const x0 = clamp(Math.floor(fx), 0, w - 1);
  const y0 = clamp(Math.floor(fy), 0, h - 1);
  const x1 = clamp(x0 + 1, 0, w - 1);
  const y1 = clamp(y0 + 1, 0, h - 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  out[0] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
  out[1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
  out[2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
  out[3] = src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11;
}

// Apply CapCut-style real-time Face Retouch strictly on face & skin regions
export function applyCapCutFaceRetouch(
  imageData: ImageData,
  retouch: FaceRetouchSettings,
  landmarks: FaceLandmarks
): ImageData {
  if (!hasAnyRetouch(retouch) || !landmarks.detected) {
    return imageData;
  }

  const { width: w, height: h } = imageData;
  let data = imageData.data;

  // Convert normalized landmarks to pixel coordinates
  const fcx = landmarks.faceCenterX * w;
  const fcy = landmarks.faceCenterY * h;
  const frx = Math.max(12, landmarks.faceRadiusX * w);
  const fry = Math.max(12, landmarks.faceRadiusY * h);
  const lex = landmarks.leftEyeX * w;
  const ley = landmarks.leftEyeY * h;
  const rex = landmarks.rightEyeX * w;
  const rey = landmarks.rightEyeY * h;
  const er = Math.max(6, landmarks.eyeRadius * w);
  const nx = landmarks.noseX * w;
  const ny = landmarks.noseY * h;
  const mx = landmarks.mouthX * w;
  const my = landmarks.mouthY * h;
  const mw = Math.max(12, landmarks.mouthWidth * w);
  const mh = Math.max(6, landmarks.mouthHeight * h);
  const chinY = landmarks.chinY * h;

  // STEP 1: CapCut Face Reshape (inverse-mapped smooth local displacement warps)
  const needsWarp =
    retouch.slimFace > 0 ||
    retouch.vLine > 0 ||
    retouch.eyeEnlarge > 0 ||
    retouch.noseSlim > 0 ||
    retouch.lipPlump > 0;

  if (needsWarp) {
    const srcCopy = new Uint8ClampedArray(data);
    const outSample: [number, number, number, number] = [0, 0, 0, 255];

    const slimStr = (retouch.slimFace / 100) * 0.16;
    const vLineStr = (retouch.vLine / 100) * 0.15;
    const eyeStr = (retouch.eyeEnlarge / 100) * 0.28;
    const noseStr = (retouch.noseSlim / 100) * 0.18;
    const lipStr = (retouch.lipPlump / 100) * 0.22;

    // Limit warp bounding box to around the face for blazing 60fps performance
    const minX = Math.max(0, Math.floor(fcx - frx * 1.65));
    const maxX = Math.min(w - 1, Math.ceil(fcx + frx * 1.65));
    const minY = Math.max(0, Math.floor(fcy - fry * 1.55));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(chinY + fry * 0.4, fcy + fry * 1.55)));

    const eyeWarpR = er * 2.1;
    const noseWarpR = frx * 0.48;
    const lipWarpRx = mw * 0.8;
    const lipWarpRy = mh * 1.6;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let sx = x;
        let sy = y;

        // Jawline / Cheek Slimming (pinch horizontally toward face centerline in lower 60% of face)
        if (slimStr > 0 && y > ley && y < chinY + fry * 0.25) {
          const dx = x - fcx;
          const dy = (y - (fcy + fry * 0.22)) / (fry * 0.95);
          const distX = Math.abs(dx) / (frx * 1.35);
          const r2 = distX * distX + dy * dy;
          if (r2 < 1) {
            const weight = (1 - r2) * (1 - r2) * Math.min(1, Math.abs(dx) / (frx * 0.35));
            sx += dx * slimStr * weight;
          }
        }

        // V-Line Chin taper
        if (vLineStr > 0 && y > my && y < chinY + fry * 0.3) {
          const dx = x - fcx;
          const dy = (y - chinY) / (fry * 0.55);
          const distX = Math.abs(dx) / (frx * 1.0);
          const r2 = distX * distX + dy * dy;
          if (r2 < 1) {
            const wgt = (1 - r2) * (1 - r2);
            sx += dx * vLineStr * wgt;
            sy += (y - chinY) * vLineStr * 0.35 * wgt;
          }
        }

        // Eye Enlarge (left & right eyes)
        if (eyeStr > 0) {
          const dlx = x - lex;
          const dly = y - ley;
          const dl2 = (dlx * dlx + dly * dly) / (eyeWarpR * eyeWarpR);
          if (dl2 < 1) {
            const f = 1 - eyeStr * (1 - dl2) * (1 - dl2);
            sx = lex + dlx * f;
            sy = ley + dly * f;
          } else {
            const drx = x - rex;
            const dry = y - rey;
            const dr2 = (drx * drx + dry * dry) / (eyeWarpR * eyeWarpR);
            if (dr2 < 1) {
              const f = 1 - eyeStr * (1 - dr2) * (1 - dr2);
              sx = rex + drx * f;
              sy = rey + dry * f;
            }
          }
        }

        // Nose Slimming
        if (noseStr > 0) {
          const dnx = x - nx;
          const dny = y - ny;
          const dn2 = (dnx * dnx + dny * dny) / (noseWarpR * noseWarpR);
          if (dn2 < 1) {
            const wgt = (1 - dn2) * (1 - dn2);
            sx += dnx * noseStr * wgt;
          }
        }

        // Lip Plumping
        if (lipStr > 0) {
          const dmx = (x - mx) / lipWarpRx;
          const dmy = (y - my) / lipWarpRy;
          const dm2 = dmx * dmx + dmy * dmy;
          if (dm2 < 1) {
            const wgt = (1 - dm2) * (1 - dm2);
            sy -= (y - my) * lipStr * wgt;
          }
        }

        if (sx !== x || sy !== y) {
          sampleBilinear(srcCopy, w, h, sx, sy, outSample);
          const idx = (y * w + x) * 4;
          data[idx] = outSample[0];
          data[idx + 1] = outSample[1];
          data[idx + 2] = outSample[2];
          data[idx + 3] = outSample[3];
        }
      }
    }
  }

  // STEP 2: Surface / Frequency-Separation Smoothing Buffer (for Smooth + Blemish)
  const smoothAmt = retouch.smooth / 100;
  const blemishAmt = retouch.blemish / 100;
  let blurred: Uint8ClampedArray | null = null;
  if (smoothAmt > 0 || blemishAmt > 0) {
    const blurRadius = Math.max(2, Math.round((frx * 0.09) * (0.5 + smoothAmt * 0.8)));
    blurred = boxBlurRGBA(data, w, h, blurRadius);
  }

  // STEP 3: Pixel-level Skin, Under-Eye, Teeth, Eye Brighten & Makeup pass
  const brightenAmt = retouch.brighten / 100;
  const evenToneAmt = retouch.evenTone / 100;
  const darkCirclesAmt = retouch.darkCircles / 100;
  const matteAmt = retouch.matte / 100;
  const eyeBrightenAmt = retouch.eyeBrighten / 100;
  const teethAmt = retouch.teethWhiten / 100;
  const lipAmt = retouch.lipstick / 100;
  const blushAmt = retouch.blush / 100;
  const contourAmt = retouch.contour / 100;
  const browsAmt = retouch.brows / 100;

  const [lipR, lipG, lipB] = hexToRgb(retouch.lipstickColor);
  const [blushR, blushG, blushB] = hexToRgb(retouch.blushColor);

  // Extended skin bounding box (face + neck)
  const minX = Math.max(0, Math.floor(fcx - frx * 1.45));
  const maxX = Math.min(w - 1, Math.ceil(fcx + frx * 1.45));
  const minY = Math.max(0, Math.floor(fcy - fry * 1.35));
  const maxY = Math.min(h - 1, Math.ceil(chinY + fry * 0.85));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] < 10) continue;

      let r = data[idx];
      let g = data[idx + 1];
      let b = data[idx + 2];

      // Core spatial masks
      const faceArea = Math.max(
        ellipseMask(x, y, fcx, fcy, frx * 1.18, fry * 1.22, 0.42),
        // Neck skin continuation below chin
        ellipseMask(x, y, fcx, chinY + fry * 0.35, frx * 0.65, fry * 0.55, 0.5) * 0.78
      );
      if (faceArea <= 0.005) continue;

      const leftEyeM = ellipseMask(x, y, lex, ley, er * 1.35, er * 0.85, 0.45);
      const rightEyeM = ellipseMask(x, y, rex, rey, er * 1.35, er * 0.85, 0.45);
      const eyesM = Math.max(leftEyeM, rightEyeM);
      const mouthM = ellipseMask(x, y, mx, my, mw * 0.62, mh * 0.72, 0.42);
      const leftBrowM = ellipseMask(x, y, lex, ley - er * 1.15, er * 1.55, er * 0.45, 0.5);
      const rightBrowM = ellipseMask(x, y, rex, rey - er * 1.15, er * 1.55, er * 0.45, 0.5);
      const browsM = Math.max(leftBrowM, rightBrowM);

      const skinProb = skinProbability(r, g, b);
      // Exclude sharp facial features (eyes, mouth, eyebrows) from skin blur
      const featureGuard = clamp01(1 - Math.max(eyesM * 1.2, mouthM * 1.15, browsM * 0.9));
      const skinMask = faceArea * skinProb * featureGuard;

      // 1) Surface / Edge-Preserving Skin Smoothing + Blemish Softening
      if (blurred && skinMask > 0.01 && (smoothAmt > 0 || blemishAmt > 0)) {
        const br = blurred[idx];
        const bg = blurred[idx + 1];
        const bb = blurred[idx + 2];
        const diff = (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb)) / 3;

        // Edge-preserving bilateral weight (keeps fine texture & sharp boundaries)
        const edgePreserve = Math.exp(-(diff * diff) / (2 * 26 * 26));
        const mix = clamp01(smoothAmt * 0.78 * skinMask * edgePreserve);
        if (mix > 0) {
          // Retain 15% natural micro-texture so skin looks editorial, not plastic wax
          const naturalMix = mix * 0.85;
          r = r * (1 - naturalMix) + br * naturalMix;
          g = g * (1 - naturalMix) + bg * naturalMix;
          b = b * (1 - naturalMix) + bb * naturalMix;
        }

        // Blemish & Redness Reduction (targets localized red/dark spots on skin)
        if (blemishAmt > 0) {
          const redness = Math.max(0, (r - g) - (br - bg));
          const darkness = Math.max(0, (br + bg + bb) / 3 - (r + g + b) / 3);
          const spotScore = clamp01((redness * 0.08 + darkness * 0.05) * blemishAmt * skinMask);
          if (spotScore > 0.01) {
            r = r * (1 - spotScore) + br * spotScore;
            g = g * (1 - spotScore) + bg * spotScore;
            b = b * (1 - spotScore) + bb * spotScore;
          }
        }
      }

      // 2) Skin Brightening & Even Tone
      if (skinMask > 0.01) {
        if (brightenAmt > 0) {
          const lift = brightenAmt * 26 * skinMask;
          r += lift;
          g += lift * 0.98;
          b += lift * 0.95;
        }
        if (evenToneAmt > 0) {
          // Pull excessive red/yellow casts slightly toward balanced warm neutral skin
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const targetR = lum * 1.12;
          const targetG = lum * 0.96;
          const targetB = lum * 0.86;
          const k = evenToneAmt * 0.26 * skinMask;
          r = r * (1 - k) + targetR * k;
          g = g * (1 - k) + targetG * k;
          b = b * (1 - k) + targetB * k;
        }
      }

      // 3) Under-Eye Dark Circles Removal
      if (darkCirclesAmt > 0) {
        const leftUnder = ellipseMask(x, y, lex, ley + er * 1.08, er * 1.35, er * 0.65, 0.55);
        const rightUnder = ellipseMask(x, y, rex, rey + er * 1.08, er * 1.35, er * 0.65, 0.55);
        const underM = Math.max(leftUnder, rightUnder) * skinProb;
        if (underM > 0.01) {
          const lift = darkCirclesAmt * 28 * underM;
          r += lift * 1.06;
          g += lift * 1.02;
          b += lift * 0.88; // gently cancels cool purple/blue under-eye shadow
        }
      }

      // 4) Matte T-Zone (Specular shine dampening on forehead & nose bridge)
      if (matteAmt > 0 && skinMask > 0.01) {
        const foreheadM = ellipseMask(x, y, fcx, ley - er * 2.1, frx * 0.65, fry * 0.34, 0.55);
        const noseBridgeM = ellipseMask(x, y, nx, (ley + ny) * 0.52, frx * 0.22, fry * 0.32, 0.55);
        const tZone = Math.max(foreheadM, noseBridgeM) * skinMask;
        const lum = (r + g + b) / 3;
        if (tZone > 0.01 && lum > 175) {
          const excess = ((lum - 175) / 80) * matteAmt * 0.45 * tZone;
          r -= excess * 28;
          g -= excess * 26;
          b -= excess * 24;
        }
      }

      // 5) Eye Brightening & Crisp Catchlight
      if (eyeBrightenAmt > 0 && eyesM > 0.02) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Boost whites/catchlights and slightly deepen dark iris contrast
        const contrastBoost = (lum - 110) * (eyeBrightenAmt * 0.28 * eyesM);
        const lift = eyeBrightenAmt * 16 * eyesM;
        r += lift + contrastBoost;
        g += lift + contrastBoost;
        b += lift * 1.06 + contrastBoost;
      }

      // 6) Teeth Whitening (strictly inside mouth zone on bright warm/yellow teeth pixels)
      if (teethAmt > 0 && mouthM > 0.05) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const warmth = (r + g) * 0.5 - b;
        if (lum > 115 && warmth > 5 && r - g < 48) {
          const teethW = clamp01((lum - 115) / 55) * mouthM * teethAmt;
          const neutral = Math.min(252, lum + 24 * teethW);
          r = r * (1 - teethW * 0.7) + neutral * (teethW * 0.7);
          g = g * (1 - teethW * 0.72) + neutral * (teethW * 0.72);
          b = b * (1 - teethW * 0.85) + Math.min(255, neutral + 6) * (teethW * 0.85);
        }
      }

      // 7) CapCut Makeup: Lipstick (targets reddish/pinkish lip pixels, excludes white teeth)
      if (lipAmt > 0 && mouthM > 0.04) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const isLipPixel = clamp01(((r - g) - 10) / 28) * clamp01((215 - lum) / 70);
        const lMix = mouthM * isLipPixel * lipAmt * 0.58;
        if (lMix > 0.01) {
          // Multiply + Soft Tint blend for natural lip texture preservation
          const tintR = (r * lipR) / 255 * 0.45 + lipR * 0.55;
          const tintG = (g * lipG) / 255 * 0.45 + lipG * 0.55;
          const tintB = (b * lipB) / 255 * 0.45 + lipB * 0.55;
          r = r * (1 - lMix) + tintR * lMix;
          g = g * (1 - lMix) + tintG * lMix;
          b = b * (1 - lMix) + tintB * lMix;
        }
      }

      // 8) CapCut Makeup: Cheek Blush
      if (blushAmt > 0 && skinMask > 0.02) {
        const leftCheek = ellipseMask(x, y, fcx - frx * 0.52, (ley + ny) * 0.55 + er * 0.65, frx * 0.34, fry * 0.22, 0.7);
        const rightCheek = ellipseMask(x, y, fcx + frx * 0.52, (rey + ny) * 0.55 + er * 0.65, frx * 0.34, fry * 0.22, 0.7);
        const blushM = Math.max(leftCheek, rightCheek) * skinMask * blushAmt * 0.34;
        if (blushM > 0.005) {
          r = r * (1 - blushM) + blushR * blushM;
          g = g * (1 - blushM) + blushG * blushM;
          b = b * (1 - blushM) + blushB * blushM;
        }
      }

      // 9) CapCut Makeup: Contouring (sculpts cheekbones & jawline shadow)
      if (contourAmt > 0 && skinMask > 0.02) {
        const leftJaw = ellipseMask(x, y, fcx - frx * 0.78, my - mh * 0.4, frx * 0.28, fry * 0.36, 0.65);
        const rightJaw = ellipseMask(x, y, fcx + frx * 0.78, my - mh * 0.4, frx * 0.28, fry * 0.36, 0.65);
        const cM = Math.max(leftJaw, rightJaw) * skinMask * contourAmt * 0.22;
        if (cM > 0.005) {
          r *= 1 - cM * 0.85;
          g *= 1 - cM * 0.95;
          b *= 1 - cM * 1.05;
        }
      }

      // 10) CapCut Makeup: Eyebrows Enhancement
      if (browsAmt > 0 && browsM > 0.05) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < 145) {
          const bFactor = 1 - browsAmt * 0.32 * browsM * clamp01((145 - lum) / 70);
          r *= bFactor;
          g *= bFactor;
          b *= bFactor;
        }
      }

      data[idx] = clamp(r);
      data[idx + 1] = clamp(g);
      data[idx + 2] = clamp(b);
    }
  }

  return imageData;
}

// Full Real-time Adobe Lightroom Develop Pixel Pipeline
export function applyLightroomDevelop(
  imageData: ImageData,
  lr: LightroomSettings
): ImageData {
  const { width: w, height: h, data } = imageData;

  const lutRgb = buildCurveLut(lr.curveRgb);
  const lutR = buildCurveLut(lr.curveR);
  const lutG = buildCurveLut(lr.curveG);
  const lutB = buildCurveLut(lr.curveB);

  const expMult = Math.pow(2, lr.exposure);
  const contrastFactor = 1 + lr.contrast / 100;
  const temp = lr.temperature / 100;
  const tint = lr.tint / 100;
  const highlights = lr.highlights / 100;
  const shadows = lr.shadows / 100;
  const whites = lr.whites / 100;
  const blacks = lr.blacks / 100;
  const dehaze = lr.dehaze / 100;
  const vibrance = lr.vibrance / 100;
  const saturation = lr.saturation / 100;
  const desatAmt = clamp01((lr.desaturation ?? 0) / 100);
  const isBlackAndWhite = Boolean(lr.blackAndWhite);
  const useHsl = hasHslAdjustment(lr);
  const vig = lr.vignette / 100;
  const grain = lr.grain / 100;

  // Optional local clarity / texture / sharpening / noise reduction buffer
  const needsLocal =
    lr.clarity !== 0 || lr.texture !== 0 || lr.sharpening > 0 || lr.noiseReduction > 0;
  let localBlur: Uint8ClampedArray | null = null;
  if (needsLocal) {
    const r = lr.clarity !== 0 ? 5 : 2;
    localBlur = boxBlurRGBA(data, w, h, r);
  }
  const clarityAmt = (lr.clarity * 0.55 + lr.texture * 0.35 + lr.sharpening * 0.45) / 100;
  const nrAmt = (lr.noiseReduction / 100) * 0.6;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const maxDistSq = cx * cx + cy * cy;

  // Fast deterministic grain PRNG
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const alpha = data[idx + 3];
      if (alpha === 0) continue;

      let r = data[idx];
      let g = data[idx + 1];
      let b = data[idx + 2];

      // Local Clarity / Texture / Sharpening / Noise Reduction
      if (localBlur) {
        const br = localBlur[idx];
        const bg = localBlur[idx + 1];
        const bb = localBlur[idx + 2];
        if (nrAmt > 0) {
          const diff = (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb)) / 3;
          const edgeW = Math.exp(-(diff * diff) / 320);
          const mix = nrAmt * edgeW;
          r = r * (1 - mix) + br * mix;
          g = g * (1 - mix) + bg * mix;
          b = b * (1 - mix) + bb * mix;
        }
        if (clarityAmt !== 0) {
          r += (r - br) * clarityAmt;
          g += (g - bg) * clarityAmt;
          b += (b - bb) * clarityAmt;
        }
      }

      // White Balance (Temperature & Tint)
      if (temp !== 0 || tint !== 0) {
        r *= 1 + temp * 0.22 + tint * 0.08;
        g *= 1 - tint * 0.14;
        b *= 1 - temp * 0.22 + tint * 0.08;
      }

      // Exposure EV
      if (expMult !== 1) {
        r *= expMult;
        g *= expMult;
        b *= expMult;
      }

      // Dehaze
      if (dehaze !== 0) {
        const lift = -dehaze * 28;
        const gain = 1 + dehaze * 0.24;
        r = (r + lift) * gain;
        g = (g + lift) * gain;
        b = (b + lift) * gain;
      }

      // Tonal regions: Shadows, Highlights, Blacks, Whites
      if (highlights !== 0 || shadows !== 0 || whites !== 0 || blacks !== 0) {
        const lum = clamp01((0.299 * r + 0.587 * g + 0.114 * b) / 255);
        const shadowMask = (1 - lum) * (1 - lum);
        const highlightMask = lum * lum;
        const blackMask = Math.pow(1 - lum, 4);
        const whiteMask = Math.pow(lum, 4);
        const delta =
          shadows * 62 * shadowMask +
          highlights * 62 * highlightMask +
          blacks * 55 * blackMask +
          whites * 55 * whiteMask;
        r += delta;
        g += delta;
        b += delta;
      }

      // Contrast around mid-gray (128)
      if (contrastFactor !== 1) {
        r = (r - 128) * contrastFactor + 128;
        g = (g - 128) * contrastFactor + 128;
        b = (b - 128) * contrastFactor + 128;
      }

      // Tone Curves (RGB + Per-Channel)
      r = lutR[lutRgb[clamp(Math.round(r))]];
      g = lutG[lutRgb[clamp(Math.round(g))]];
      b = lutB[lutRgb[clamp(Math.round(b))]];

      // Vibrance & Saturation
      if (vibrance !== 0 || saturation !== 0) {
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const avg = (r + g + b) / 3;
        const satNow = maxC > 0 ? (maxC - minC) / maxC : 0;
        // Vibrance boosts muted colors more & protects skin tones slightly
        const vibFactor = vibrance * (1 - satNow) * 0.85;
        const totalSat = Math.max(-1, saturation + vibFactor);
        r = avg + (r - avg) * (1 + totalSat);
        g = avg + (g - avg) * (1 + totalSat);
        b = avg + (b - avg) * (1 + totalSat);
      }

      // 6-Channel HSL Color Mixer
      if (useHsl) {
        const [hue, sat, lum] = rgbToHsl(clamp(r), clamp(g), clamp(b));
        if (sat > 0.03) {
          // Determine color band weights
          const bandWeight = (center: number, width: number) => {
            let diff = Math.abs(hue - center);
            if (diff > 180) diff = 360 - diff;
            return diff < width ? 1 - diff / width : 0;
          };
          const wRed = bandWeight(0, 35);
          const wOrange = bandWeight(32, 32);
          const wYellow = bandWeight(62, 32);
          const wGreen = bandWeight(125, 55);
          const wBlue = bandWeight(218, 55);
          const wPurple = bandWeight(285, 50);

          const dh =
            wRed * lr.hsl.red.hue +
            wOrange * lr.hsl.orange.hue +
            wYellow * lr.hsl.yellow.hue +
            wGreen * lr.hsl.green.hue +
            wBlue * lr.hsl.blue.hue +
            wPurple * lr.hsl.purple.hue;
          const ds =
            wRed * lr.hsl.red.saturation +
            wOrange * lr.hsl.orange.saturation +
            wYellow * lr.hsl.yellow.saturation +
            wGreen * lr.hsl.green.saturation +
            wBlue * lr.hsl.blue.saturation +
            wPurple * lr.hsl.purple.saturation;
          const dl =
            wRed * lr.hsl.red.luminance +
            wOrange * lr.hsl.orange.luminance +
            wYellow * lr.hsl.yellow.luminance +
            wGreen * lr.hsl.green.luminance +
            wBlue * lr.hsl.blue.luminance +
            wPurple * lr.hsl.purple.luminance;

          if (dh !== 0 || ds !== 0 || dl !== 0) {
            const [nr, ng, nb] = hslToRgb(
              hue + dh * 0.45,
              clamp01(sat * (1 + ds / 100)),
              clamp01(lum + (dl / 100) * 0.25 * sat)
            );
            r = nr;
            g = ng;
            b = nb;
          }
        }
      }

      // Kolorystyka: Desaturacja & Filtr czarno-biały
      if (isBlackAndWhite || desatAmt > 0) {
        const bwLuma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (isBlackAndWhite) {
          r = bwLuma;
          g = bwLuma;
          b = bwLuma;
        } else {
          r = r + (bwLuma - r) * desatAmt;
          g = g + (bwLuma - g) * desatAmt;
          b = b + (bwLuma - b) * desatAmt;
        }
      }

      // Vignette
      if (vig !== 0) {
        const dx = x - cx;
        const distNorm = (dx * dx + dy * dy) / maxDistSq;
        const vAmount = Math.pow(distNorm, 1.35) * vig * 0.9;
        const mult = Math.max(0.15, 1 + vAmount);
        r *= mult;
        g *= mult;
        b *= mult;
      }

      // Film Grain
      if (grain > 0) {
        const gNoise = nextRand() * grain * 28;
        r += gNoise;
        g += gNoise;
        b += gNoise;
      }

      data[idx] = clamp(r);
      data[idx + 1] = clamp(g);
      data[idx + 2] = clamp(b);
    }
  }

  return imageData;
}

// Compute live RGB + Luminance Histogram (64 bins) for Lightroom Develop panel
export function computeHistogram(canvas: HTMLCanvasElement): HistogramData {
  const bins = 64;
  const r = new Array<number>(bins).fill(0);
  const g = new Array<number>(bins).fill(0);
  const b = new Array<number>(bins).fill(0);
  const luma = new Array<number>(bins).fill(0);

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return { r, g, b, luma };
  }

  // Sample on a downscaled grid for instant performance
  const stepX = Math.max(1, Math.floor(canvas.width / 160));
  const stepY = Math.max(1, Math.floor(canvas.height / 160));
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;

  let maxVal = 1;
  for (let y = 0; y < canvas.height; y += stepY) {
    for (let x = 0; x < canvas.width; x += stepX) {
      const idx = (y * canvas.width + x) * 4;
      if (imgData[idx + 3] < 20) continue;
      const rv = imgData[idx];
      const gv = imgData[idx + 1];
      const bv = imgData[idx + 2];
      const lv = Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv);

      const rb = Math.min(bins - 1, rv >> 2);
      const gb = Math.min(bins - 1, gv >> 2);
      const bb = Math.min(bins - 1, bv >> 2);
      const lb = Math.min(bins - 1, lv >> 2);

      r[rb]++;
      g[gb]++;
      b[bb]++;
      luma[lb]++;

      if (r[rb] > maxVal) maxVal = r[rb];
      if (g[gb] > maxVal) maxVal = g[gb];
      if (b[bb] > maxVal) maxVal = b[bb];
      if (luma[lb] > maxVal) maxVal = luma[lb];
    }
  }

  for (let i = 0; i < bins; i++) {
    r[i] /= maxVal;
    g[i] /= maxVal;
    b[i] /= maxVal;
    luma[i] /= maxVal;
  }
  return { r, g, b, luma };
}
