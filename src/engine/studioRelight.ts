import { StudioLight } from '../types/editor';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Cache whether a given Canvas/HTMLImageElement actually contains transparent background pixels
const alphaPresenceCache = new WeakMap<object, boolean>();

export function hasCanvasAlphaTransparency(source: HTMLCanvasElement | HTMLImageElement | null | undefined): boolean {
  if (!source) return false;
  const cached = alphaPresenceCache.get(source);
  if (cached !== undefined) return cached;

  const w = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const h = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (!w || !h) return false;

  const sw = Math.min(96, w);
  const sh = Math.min(96, h);
  const probe = document.createElement('canvas');
  probe.width = sw;
  probe.height = sh;
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  if (!pctx) return false;
  pctx.drawImage(source, 0, 0, sw, sh);
  const data = pctx.getImageData(0, 0, sw, sh).data;

  let transparentCount = 0;
  const total = sw * sh;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 235) transparentCount++;
  }
  const hasTransparency = transparentCount / total > 0.008;
  alphaPresenceCache.set(source, hasTransparency);
  return hasTransparency;
}

// Separable box blur on a single-channel Float32Array [0..1]
function blurFloatMap(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.min(28, Math.round(radius)));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const inv = 1 / (r * 2 + 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += src[row + (k < 0 ? 0 : k >= w ? w - 1 : k)];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      const rx = x - r < 0 ? 0 : x - r;
      const ax = x + r + 1 >= w ? w - 1 : x + r + 1;
      sum += src[row + ax] - src[row + rx];
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const cy = k < 0 ? 0 : k >= h ? h - 1 : k;
      sum += tmp[cy * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      const ry = y - r < 0 ? 0 : y - r;
      const ay = y + r + 1 >= h ? h - 1 : y + r + 1;
      sum += tmp[ay * w + x] - tmp[ry * w + x];
    }
  }

  return dst;
}

interface RimAlphaPyramid {
  rw: number;
  rh: number;
  alpha: Float32Array;
  blurredByRadius: Map<number, Float32Array>;
}

const rimPyramidCache = new WeakMap<object, RimAlphaPyramid>();

function getRimAlphaPyramid(
  maskSource: CanvasImageSource | null | undefined,
  fallbackCanvas: HTMLCanvasElement
): RimAlphaPyramid {
  const cacheKey: object = maskSource ?? fallbackCanvas;
  const cached = rimPyramidCache.get(cacheKey);
  if (cached) return cached;

  const maxSide = 320;
  const fw = fallbackCanvas.width;
  const fh = fallbackCanvas.height;
  const scale = Math.min(1, maxSide / Math.max(fw, fh));
  const rw = Math.max(16, Math.round(fw * scale));
  const rh = Math.max(16, Math.round(fh * scale));

  const c = document.createElement('canvas');
  c.width = rw;
  c.height = rh;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, rw, rh);
  ctx.drawImage(maskSource ?? fallbackCanvas, 0, 0, rw, rh);
  const rgba = ctx.getImageData(0, 0, rw, rh).data;

  const alpha = new Float32Array(rw * rh);
  for (let i = 0; i < rw * rh; i++) {
    alpha[i] = rgba[i * 4 + 3] / 255;
  }

  const pyramid: RimAlphaPyramid = {
    rw,
    rh,
    alpha,
    blurredByRadius: new Map(),
  };
  rimPyramidCache.set(cacheKey, pyramid);
  return pyramid;
}

function getBlurredAlpha(pyramid: RimAlphaPyramid, radius: number): Float32Array {
  const r = Math.max(2, Math.min(26, Math.round(radius)));
  let blurred = pyramid.blurredByRadius.get(r);
  if (!blurred) {
    // Two-pass box blur approximates smooth Gaussian edge transition with zero banding
    const pass1 = blurFloatMap(pyramid.alpha, pyramid.rw, pyramid.rh, r);
    blurred = blurFloatMap(pass1, pyramid.rw, pyramid.rh, Math.max(1, Math.round(r * 0.7)));
    pyramid.blurredByRadius.set(r, blurred);
  }
  return blurred;
}

interface PreparedLight {
  light: StudioLight;
  strength: number; // 0..1.4
  tintR: number;
  tintG: number;
  tintB: number;
  colorMix: number; // 0..0.85
  dx: number;
  dy: number;
  rimBlurred?: Float32Array;
  rimAlpha?: Float32Array;
  rimW?: number;
  rimH?: number;
}

function buildLightTint(light: StudioLight): {
  tintR: number;
  tintG: number;
  tintB: number;
  colorMix: number;
} {
  const t = Math.max(-1, Math.min(1, light.temperature / 100));
  // Subtle photographic Kelvin balance (cool daylight -> warm tungsten)
  let tr = t >= 0 ? 1 + t * 0.24 : 1 + t * 0.16;
  let tg = t >= 0 ? 1 + t * 0.03 : 1 - t * 0.02;
  let tb = t >= 0 ? 1 - t * 0.26 : 1 - t * 0.28;

  // Normalize average luminance of temperature tint to 1.0
  const tAvg = (0.299 * tr + 0.587 * tg + 0.114 * tb) || 1;
  tr /= tAvg;
  tg /= tAvg;
  tb /= tAvg;

  let colorMix = Math.abs(t) * 0.28;

  if (light.useCustomColor && light.color) {
    const [cr, cg, cb] = hexToRgbNorm(light.color);
    const luma = 0.299 * cr + 0.587 * cg + 0.114 * cb;
    const norm = Math.max(0.22, luma);
    const gelR = Math.min(1.65, cr / norm);
    const gelG = Math.min(1.65, cg / norm);
    const gelB = Math.min(1.65, cb / norm);
    tr = tr * 0.45 + gelR * 0.55;
    tg = tg * 0.45 + gelG * 0.55;
    tb = tb * 0.45 + gelB * 0.55;
    colorMix = Math.max(colorMix, 0.42);
  }

  return { tintR: tr, tintG: tg, tintB: tb, colorMix };
}

/**
 * Applies up to 3 virtual studio lights (spot, directional, rim) non-destructively
 * onto a processed photo canvas.
 * - Preserves original PNG alpha transparency
 * - Uses smooth highlight roll-off to prevent blown-out skin highlights
 * - Rim light strictly requires a subject mask or PNG alpha transparency
 */
export function applyStudioRelightToCanvas(
  sourceCanvas: HTMLCanvasElement,
  lights: StudioLight[] | undefined,
  options?: {
    maskSource?: CanvasImageSource | null;
    hasSubjectMask?: boolean;
    maxWorkingDim?: number;
  }
): HTMLCanvasElement {
  const activeRaw = (lights ?? []).filter((l) => l.enabled && l.intensity > 0);
  if (activeRaw.length === 0) return sourceCanvas;

  const hasMask =
    Boolean(options?.hasSubjectMask) ||
    Boolean(options?.maskSource) ||
    hasCanvasAlphaTransparency(sourceCanvas);

  const usable = activeRaw.filter((l) => l.type !== 'rim' || hasMask);
  if (usable.length === 0) return sourceCanvas;

  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  if (!srcW || !srcH) return sourceCanvas;

  const maxWorkingDim = options?.maxWorkingDim ?? Math.max(srcW, srcH);
  const scale = Math.min(1, maxWorkingDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(sourceCanvas, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const needsRim = usable.some((l) => l.type === 'rim' || (l.type === 'backlight' && hasMask));
  const pyramid = needsRim ? getRimAlphaPyramid(options?.maskSource, sourceCanvas) : null;

  const prepared: PreparedLight[] = usable.slice(0, 3).map((light) => {
    const rad = (light.angle * Math.PI) / 180;
    const { tintR, tintG, tintB, colorMix } = buildLightTint(light);
    const item: PreparedLight = {
      light,
      strength: (light.intensity / 100) * 1.15,
      tintR,
      tintG,
      tintB,
      colorMix,
      dx: Math.cos(rad),
      dy: Math.sin(rad),
    };
    if ((light.type === 'rim' || (light.type === 'backlight' && hasMask)) && pyramid) {
      const baseMul = light.type === 'backlight' ? 22 : 16;
      const rimRadius = Math.round((3 + (light.size / 100) * baseMul) * (pyramid.rw / 320));
      item.rimBlurred = getBlurredAlpha(pyramid, rimRadius);
      item.rimAlpha = pyramid.alpha;
      item.rimW = pyramid.rw;
      item.rimH = pyramid.rh;
    }
    return item;
  });

  const maxDim = Math.max(w, h);
  const diag = Math.hypot(w, h) || 1;

  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const alpha = data[idx + 3];
      if (alpha === 0) continue;

      const nx = x / Math.max(1, w - 1);

      let totalBoost = 0;
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accTintWeight = 0;

      for (let li = 0; li < prepared.length; li++) {
        const pl = prepared[li];
        const l = pl.light;
        const soft = clamp01(l.softness / 100);
        const sizeNorm = clamp01(l.size / 100);

        let weight = 0;

        if (l.type === 'spot') {
          const lx = l.x * w;
          const ly = l.y * h;
          const radius = (0.14 + sizeNorm * 0.72) * maxDim;
          const d = Math.hypot(x - lx, y - ly) / Math.max(1, radius);
          if (d < 1.55) {
            const coreExp = Math.exp(-d * d * (2.9 - soft * 1.85));
            const edgeFade = 1 - smoothstep(0.65 + soft * 0.2, 1.45 + soft * 0.1, d);
            weight = coreExp * edgeFade;
          }
        } else if (l.type === 'directional') {
          const px = ((nx - l.x) * w) / diag;
          const py = ((ny - l.y) * h) / diag;
          const along = px * pl.dx + py * pl.dy;
          const perp = Math.abs(-px * pl.dy + py * pl.dx);

          const backStart = -0.16 - soft * 0.18;
          const backRamp = smoothstep(backStart, 0.08 + soft * 0.06, along);
          if (backRamp > 0.001) {
            const decayRate = 1.65 - sizeNorm * 1.05;
            const fwdDecay = Math.exp(-Math.max(0, along) * decayRate);
            const halfWidth = 0.18 + sizeNorm * 0.68;
            const latSharpness = 2.6 - soft * 1.7;
            const u = perp / halfWidth;
            const latFalloff = Math.exp(-u * u * latSharpness);
            weight = backRamp * fwdDecay * latFalloff;
          }
        } else if (l.type === 'rim' && pl.rimBlurred && pl.rimAlpha && pl.rimW && pl.rimH) {
          const rx = Math.min(pl.rimW - 1, Math.max(0, Math.round(nx * (pl.rimW - 1))));
          const ry = Math.min(pl.rimH - 1, Math.max(0, Math.round(ny * (pl.rimH - 1))));
          const rIdx = ry * pl.rimW + rx;
          const a = pl.rimAlpha[rIdx];
          if (a > 0.04) {
            const blurA = pl.rimBlurred[rIdx];
            // Edge band strictly inside subject silhouette (hair, shoulders, arms)
            const edgeGain = clamp01((1 - blurA) * (1.75 + (1 - soft) * 1.15));
            const rimBand = Math.pow(edgeGain, 0.85 + (1 - soft) * 0.65) * Math.pow(a, 0.55);

            // Spatial & directional emphasis from rim light handle
            const lx = l.x * w;
            const ly = l.y * h;
            const distDiag = Math.hypot(x - lx, y - ly) / diag;
            const reach = 0.42 + sizeNorm * 0.95;
            const posFalloff = Math.exp(-(distDiag * distDiag) / (reach * reach));
            const directionalBias = 0.45 + 0.55 * posFalloff;
            weight = rimBand * directionalBias * 1.25;
          }
        } else if (l.type === 'backlight') {
          const lx = l.x * w;
          const ly = l.y * h;
          const radius = (0.24 + sizeNorm * 0.85) * maxDim;
          const d = Math.hypot(x - lx, y - ly) / Math.max(1, radius);

          if (hasMask && pl.rimBlurred && pl.rimAlpha && pl.rimW && pl.rimH) {
            // Soft atmospheric light-wrap bleeding from behind into hair & silhouette edges
            const rx = Math.min(pl.rimW - 1, Math.max(0, Math.round(nx * (pl.rimW - 1))));
            const ry = Math.min(pl.rimH - 1, Math.max(0, Math.round(ny * (pl.rimH - 1))));
            const rIdx = ry * pl.rimW + rx;
            const a = pl.rimAlpha[rIdx];
            if (a > 0.03 && d < 1.65) {
              const blurA = pl.rimBlurred[rIdx];
              const wrapGain = clamp01((1 - blurA) * (1.55 + soft * 0.7));
              const radial = Math.exp(-d * d * (1.85 - soft * 0.95));
              weight = Math.pow(wrapGain, 0.95) * Math.pow(a, 0.45) * radial * 0.92;
            }
          } else if (d < 1.75) {
            // Full-photo backlight halo: gentle radial glow with soft center-haze & skin roll-off
            const halo = Math.exp(-d * d * (2.2 - soft * 1.35));
            const outerFade = 1 - smoothstep(0.75 + soft * 0.2, 1.65, d);
            const rPx = data[idx];
            const gPx = data[idx + 1];
            const bPx = data[idx + 2];
            const lumPx = (0.299 * rPx + 0.587 * gPx + 0.114 * bPx) / 255;
            const bgAffinity = 0.52 + 0.48 * Math.pow(1 - lumPx, 0.7);
            weight = halo * outerFade * bgAffinity * 0.82;
          }
        }

        if (weight > 0.002) {
          const contrib = weight * pl.strength;
          totalBoost += contrib;
          const tw = contrib * (0.35 + pl.colorMix);
          accR += pl.tintR * tw;
          accG += pl.tintG * tw;
          accB += pl.tintB * tw;
          accTintWeight += tw;
        }
      }

      if (totalBoost <= 0.001) continue;

      const r0 = data[idx];
      const g0 = data[idx + 1];
      const b0 = data[idx + 2];

      const lum = clamp01((0.299 * r0 + 0.587 * g0 + 0.114 * b0) / 255);
      // Compress repeated light stacking softly so overlapping lights stay natural
      const effectiveE = 1.45 * Math.tanh(totalBoost / 1.15);

      const tintR = accTintWeight > 0 ? accR / accTintWeight : 1;
      const tintG = accTintWeight > 0 ? accG / accTintWeight : 1;
      const tintB = accTintWeight > 0 ? accB / accTintWeight : 1;

      // Shadow-friendly lift + skin-preserving multiplicative gain
      const shadowAffinity = 0.32 + 0.68 * Math.pow(1 - lum, 0.8);
      const mult = 1 + effectiveE * 0.88 * shadowAffinity;
      const lift = effectiveE * 24 * Math.pow(1 - lum, 1.25);

      // Compute target RGB with color temperature / gel tint
      const colorBlend = clamp01(effectiveE * 0.42);
      const tMixR = 1 + (tintR - 1) * colorBlend;
      const tMixG = 1 + (tintG - 1) * colorBlend;
      const tMixB = 1 + (tintB - 1) * colorBlend;

      const rawR = r0 * mult * tMixR + lift * tintR;
      const rawG = g0 * mult * tMixG + lift * tintG;
      const rawB = b0 * mult * tMixB + lift * tintB;

      // Soft photographic highlight roll-off (prevents harsh clipped white skin)
      const softCompress = (orig: number, target: number): number => {
        const delta = target - orig;
        if (delta <= 0) return clamp255(target);
        const headroom = Math.max(20, 255 - orig);
        return clamp255(255 - (255 - orig) * Math.exp(-delta / headroom));
      };

      data[idx] = softCompress(r0, rawR);
      data[idx + 1] = softCompress(g0, rawG);
      data[idx + 2] = softCompress(b0, rawB);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return outCanvas;
}

/**
 * Draws volumetric studio backlight glow behind a transparent/masked subject layer.
 * Must be invoked right before drawing the subject image so the subject occludes the light source.
 */
export function drawBacklightsBehindLayer(
  ctx: CanvasRenderingContext2D,
  layerWidth: number,
  layerHeight: number,
  lights: StudioLight[] | undefined
): void {
  const backlights = (lights ?? []).filter(
    (l) => l.enabled && l.type === 'backlight' && l.intensity > 0
  );
  if (backlights.length === 0) return;

  const maxDim = Math.max(layerWidth, layerHeight);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';

  for (const light of backlights.slice(0, 3)) {
    const cx = (light.x - 0.5) * layerWidth;
    const cy = (light.y - 0.5) * layerHeight;
    const sizeNorm = clamp01(light.size / 100);
    const softNorm = clamp01(light.softness / 100);
    const radius = (0.28 + sizeNorm * 0.92) * maxDim;
    const strength = clamp01((light.intensity / 100) * 0.95);

    const { tintR, tintG, tintB } = buildLightTint(light);
    const rr = Math.round(clamp255(tintR * 238));
    const gg = Math.round(clamp255(tintG * 238));
    const bb = Math.round(clamp255(tintB * 238));

    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    const coreStop = 0.08 + (1 - softNorm) * 0.22;
    const midStop = 0.42 + softNorm * 0.22;

    grad.addColorStop(0, `rgba(${rr}, ${gg}, ${bb}, ${(strength * 0.92).toFixed(3)})`);
    grad.addColorStop(coreStop, `rgba(${rr}, ${gg}, ${bb}, ${(strength * 0.72).toFixed(3)})`);
    grad.addColorStop(midStop, `rgba(${rr}, ${gg}, ${bb}, ${(strength * 0.26).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${rr}, ${gg}, ${bb}, 0)`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

