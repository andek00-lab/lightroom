import {
  FaceLandmarks,
  FaceMaskPreviewLayer,
  FaceMeshContours,
  FaceMeshPerson,
  FaceMeshPoint,
} from '../types/editor';
import { YuNetFaceDetection } from './yunetFaceDetection';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rotatePoint(
  px: number,
  py: number,
  cx: number,
  cy: number,
  angleRad: number,
  aspectRatio: number
): FaceMeshPoint {
  // Rotate in isotropic coordinates then map back to normalized [0..1]
  const dx = (px - cx) * aspectRatio;
  const dy = py - cy;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const rx = dx * cos - dy * sin;
  const ry = dx * sin + dy * cos;
  return {
    x: clamp01(cx + rx / Math.max(0.1, aspectRatio)),
    y: clamp01(cy + ry),
  };
}

export function buildDenseContoursForFace(params: {
  faceCenterX: number;
  faceCenterY: number;
  faceRadiusX: number;
  faceRadiusY: number;
  leftEyeX: number;
  leftEyeY: number;
  rightEyeX: number;
  rightEyeY: number;
  eyeRadius: number;
  noseX: number;
  noseY: number;
  mouthX: number;
  mouthY: number;
  mouthWidth: number;
  mouthHeight: number;
  chinY: number;
  aspectRatio?: number;
}): {
  rollAngle: number;
  contours: FaceMeshContours;
  densePoints: FaceMeshPoint[];
} {
  const aspect = params.aspectRatio ?? 1;
  const {
    faceCenterX: fcx,
    faceCenterY: fcy,
    faceRadiusX: frx,
    faceRadiusY: fry,
    leftEyeX: lex,
    leftEyeY: ley,
    rightEyeX: rex,
    rightEyeY: rey,
    eyeRadius: er,
    noseX: nx,
    noseY: ny,
    mouthX: mx,
    mouthY: my,
    mouthWidth: mw,
    mouthHeight: mh,
    chinY,
  } = params;

  const rollAngle = Math.atan2((rey - ley), (rex - lex) * aspect);

  // 1) Jawline (17 points from left temple -> chin -> right temple)
  const jawline: FaceMeshPoint[] = [];
  const jawTopY = (ley + rey) * 0.5 - fry * 0.05;
  const jawHeight = Math.max(fry * 0.9, chinY - jawTopY);
  for (let i = 0; i <= 16; i++) {
    const t = i / 16; // 0 (viewer left) .. 0.5 (chin) .. 1 (viewer right)
    const angle = Math.PI * (1 - t); // pi .. 0
    const taper = 1 - 0.14 * Math.pow(Math.abs(t - 0.5) * 2, 1.5);
    const x = fcx + Math.cos(angle) * frx * 0.96 * taper;
    const y = jawTopY + Math.sin(angle) * jawHeight;
    jawline.push({ x: clamp01(x), y: clamp01(y) });
  }

  // 2) Forehead / hairline arc (5 points)
  const forehead: FaceMeshPoint[] = [];
  const browMidY = (ley + rey) * 0.5 - er * 1.1;
  const hairLineY = Math.max(0.02, fcy - fry * 1.05);
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const u = (t - 0.5) * 2; // -1..1
    const x = fcx + u * frx * 0.78;
    const y = hairLineY + u * u * (browMidY - hairLineY) * 0.45;
    forehead.push({ x: clamp01(x), y: clamp01(y) });
  }

  // 3) Eyebrows (5 points each)
  const makeBrow = (ex: number, ey: number, side: -1 | 1): FaceMeshPoint[] => {
    const pts: FaceMeshPoint[] = [];
    for (let i = 0; i < 5; i++) {
      const t = i / 4 - 0.5; // -0.5..0.5
      const arch = Math.cos(t * Math.PI) * er * 0.38;
      const slant = side * t * er * 0.22;
      const px = ex + t * er * 2.5;
      const py = ey - er * 1.05 - arch + slant;
      pts.push(rotatePoint(px, py, ex, ey, rollAngle, aspect));
    }
    return pts;
  };
  const leftBrow = makeBrow(lex, ley, -1);
  const rightBrow = makeBrow(rex, rey, 1);

  // 4) Eyes (8 points almond contour each)
  const makeEye = (ex: number, ey: number): FaceMeshPoint[] => {
    const pts: FaceMeshPoint[] = [];
    const rx = er * 1.15;
    const ry = er * 0.52;
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI * 2 * i) / 8;
      const px = ex + Math.cos(a) * rx;
      const py = ey + Math.sin(a) * ry * (1 - 0.18 * Math.abs(Math.cos(a)));
      pts.push(rotatePoint(px, py, ex, ey, rollAngle, aspect));
    }
    return pts;
  };
  const leftEye = makeEye(lex, ley);
  const rightEye = makeEye(rex, rey);

  // 5) Nose (4 bridge points + 5 tip/alar wing points = 9 points)
  const eyeMidX = (lex + rex) * 0.5;
  const eyeMidY = (ley + rey) * 0.5;
  const nose: FaceMeshPoint[] = [];
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    nose.push({
      x: clamp01(eyeMidX + (nx - eyeMidX) * t),
      y: clamp01(eyeMidY + (ny - eyeMidY) * t),
    });
  }
  const alarW = Math.max(frx * 0.24, mw * 0.34);
  for (let i = 0; i < 5; i++) {
    const t = i / 4 - 0.5; // -0.5..0.5
    const px = nx + t * alarW * 1.6;
    const py = ny + (1 - Math.abs(t) * 2) * mh * 0.35;
    nose.push(rotatePoint(px, py, nx, ny, rollAngle, aspect));
  }

  // 6) Outer & Inner Lips (12 outer + 8 inner points with cupid's bow)
  const outerLip: FaceMeshPoint[] = [];
  const halfLipW = mw * 0.52;
  const halfLipH = mh * 0.62;
  for (let i = 0; i < 12; i++) {
    const a = (Math.PI * 2 * i) / 12;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    // Cupid's bow dip at top center (a around -PI/2 -> sin ~ -1)
    const cupidDip = sin < 0 ? Math.cos(cos * Math.PI * 1.4) * halfLipH * 0.22 : 0;
    const px = mx + cos * halfLipW;
    const py = my + sin * halfLipH + cupidDip;
    outerLip.push(rotatePoint(px, py, mx, my, rollAngle, aspect));
  }

  const innerLip: FaceMeshPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI * 2 * i) / 8;
    const px = mx + Math.cos(a) * halfLipW * 0.72;
    const py = my + Math.sin(a) * halfLipH * 0.26;
    innerLip.push(rotatePoint(px, py, mx, my, rollAngle, aspect));
  }

  const contours: FaceMeshContours = {
    jawline,
    leftBrow,
    rightBrow,
    nose,
    leftEye,
    rightEye,
    outerLip,
    innerLip,
    forehead,
  };

  const densePoints: FaceMeshPoint[] = [
    ...jawline,
    ...forehead,
    ...leftBrow,
    ...rightBrow,
    ...nose,
    ...leftEye,
    ...rightEye,
    ...outerLip,
    ...innerLip,
  ];

  return { rollAngle, contours, densePoints };
}

export function createFacePersonFromYuNet(
  face: YuNetFaceDetection,
  index: number,
  aspectRatio = 1
): FaceMeshPerson {
  const nb = face.normBox;
  const lm = face.landmarks;
  const leftEye = lm.rightEye.nx <= lm.leftEye.nx ? lm.rightEye : lm.leftEye;
  const rightEye = lm.rightEye.nx <= lm.leftEye.nx ? lm.leftEye : lm.rightEye;
  const leftMouth = lm.rightMouth.nx <= lm.leftMouth.nx ? lm.rightMouth : lm.leftMouth;
  const rightMouth = lm.rightMouth.nx <= lm.leftMouth.nx ? lm.leftMouth : lm.rightMouth;

  const faceCenterX = Math.max(0.05, Math.min(0.95, nb.x + nb.width / 2));
  const faceCenterY = Math.max(0.05, Math.min(0.95, nb.y + nb.height * 0.48));
  const faceRadiusX = Math.max(0.03, nb.width * 0.52);
  const faceRadiusY = Math.max(0.04, nb.height * 0.54);
  const eyeDist = Math.hypot((rightEye.nx - leftEye.nx) * aspectRatio, rightEye.ny - leftEye.ny);
  const eyeRadius = Math.max(0.012, Math.min(0.14, (eyeDist / Math.max(0.25, aspectRatio)) * 0.24 || faceRadiusX * 0.23));
  const mouthX = (leftMouth.nx + rightMouth.nx) / 2;
  const mouthY = (leftMouth.ny + rightMouth.ny) / 2;
  const mouthWidth = Math.max(0.03, Math.abs(rightMouth.nx - leftMouth.nx) * 1.15);
  const mouthHeight = Math.max(0.015, faceRadiusY * 0.24);
  const chinY = Math.min(0.98, nb.y + nb.height * 0.98);

  const { rollAngle, contours, densePoints } = buildDenseContoursForFace({
    faceCenterX,
    faceCenterY,
    faceRadiusX,
    faceRadiusY,
    leftEyeX: leftEye.nx,
    leftEyeY: leftEye.ny,
    rightEyeX: rightEye.nx,
    rightEyeY: rightEye.ny,
    eyeRadius,
    noseX: lm.noseTip.nx,
    noseY: lm.noseTip.ny,
    mouthX,
    mouthY,
    mouthWidth,
    mouthHeight,
    chinY,
    aspectRatio,
  });

  return {
    id: face.id || `face-${index + 1}`,
    label: `Osoba ${index + 1}`,
    enabled: true,
    score: face.score,
    box: nb,
    faceCenterX,
    faceCenterY,
    faceRadiusX,
    faceRadiusY,
    leftEyeX: leftEye.nx,
    leftEyeY: leftEye.ny,
    rightEyeX: rightEye.nx,
    rightEyeY: rightEye.ny,
    eyeRadius,
    noseX: lm.noseTip.nx,
    noseY: lm.noseTip.ny,
    mouthX,
    mouthY,
    mouthWidth,
    mouthHeight,
    chinY,
    rollAngle,
    densePoints,
    contours,
  };
}

export function getEffectiveFacePersons(
  landmarks: FaceLandmarks,
  aspectRatio = 1
): FaceMeshPerson[] {
  if (landmarks.faces && landmarks.faces.length > 0) {
    return landmarks.faces;
  }
  if (!landmarks.detected) return [];
  const { rollAngle, contours, densePoints } = buildDenseContoursForFace({
    ...landmarks,
    aspectRatio,
  });
  return [
    {
      id: 'face-1',
      label: 'Osoba 1',
      enabled: true,
      score: 0.99,
      box: {
        x: clamp01(landmarks.faceCenterX - landmarks.faceRadiusX),
        y: clamp01(landmarks.faceCenterY - landmarks.faceRadiusY),
        width: Math.min(1, landmarks.faceRadiusX * 2),
        height: Math.min(1, landmarks.faceRadiusY * 2),
      },
      faceCenterX: landmarks.faceCenterX,
      faceCenterY: landmarks.faceCenterY,
      faceRadiusX: landmarks.faceRadiusX,
      faceRadiusY: landmarks.faceRadiusY,
      leftEyeX: landmarks.leftEyeX,
      leftEyeY: landmarks.leftEyeY,
      rightEyeX: landmarks.rightEyeX,
      rightEyeY: landmarks.rightEyeY,
      eyeRadius: landmarks.eyeRadius,
      noseX: landmarks.noseX,
      noseY: landmarks.noseY,
      mouthX: landmarks.mouthX,
      mouthY: landmarks.mouthY,
      mouthWidth: landmarks.mouthWidth,
      mouthHeight: landmarks.mouthHeight,
      chinY: landmarks.chinY,
      rollAngle,
      densePoints,
      contours,
    },
  ];
}

export function pointInPolygon(px: number, py: number, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function distanceToPolygonEdge(
  px: number,
  py: number,
  poly: Array<{ x: number; y: number }>
): number {
  let minSq = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j].x;
    const ay = poly[j].y;
    const bx = poly[i].x;
    const by = poly[i].y;
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq > 1e-6 ? clamp01(((px - ax) * abx + (py - ay) * aby) / lenSq) : 0;
    const dx = px - (ax + t * abx);
    const dy = py - (ay + t * aby);
    const dSq = dx * dx + dy * dy;
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

export function softPolygonMask(
  px: number,
  py: number,
  poly: Array<{ x: number; y: number }>,
  featherPx: number
): number {
  const inside = pointInPolygon(px, py, poly);
  const dist = distanceToPolygonEdge(px, py, poly);
  if (inside) {
    return dist >= featherPx ? 1 : 0.5 + 0.5 * (dist / Math.max(0.5, featherPx));
  }
  if (dist >= featherPx) return 0;
  return 0.5 * (1 - dist / Math.max(0.5, featherPx));
}

export interface AnatomicalFaceMasks {
  skin: Float32Array;
  lips: Float32Array;
  eyes: Float32Array;
  hair: Float32Array;
}

function skinToneProb(r: number, g: number, b: number): number {
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const dCb = cb < 75 ? (75 - cb) / 14 : cb > 130 ? (cb - 130) / 14 : 0;
  const dCr = cr < 130 ? (130 - cr) / 14 : cr > 178 ? (cr - 178) / 14 : 0;
  return clamp01(1 - Math.hypot(dCb, dCr));
}

/**
 * Computes anatomical soft masks (skin, lips, eyes, hair) inside a face bounding region
 * using the dense 76-point mesh contours + color-guided pixel probability.
 */
export function buildAnatomicalMasksForPerson(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  person: FaceMeshPerson
): {
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  masks: AnatomicalFaceMasks;
} {
  const fcx = person.faceCenterX * w;
  const fcy = person.faceCenterY * h;
  const frx = Math.max(12, person.faceRadiusX * w);
  const fry = Math.max(12, person.faceRadiusY * h);
  const chinY = person.chinY * h;

  const minX = Math.max(0, Math.floor(fcx - frx * 1.9));
  const maxX = Math.min(w - 1, Math.ceil(fcx + frx * 1.9));
  const minY = Math.max(0, Math.floor(fcy - fry * 1.95));
  const maxY = Math.min(h - 1, Math.ceil(chinY + fry * 0.95));

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const n = bw * bh;

  const skin = new Float32Array(n);
  const lips = new Float32Array(n);
  const eyes = new Float32Array(n);
  const hair = new Float32Array(n);

  const toPx = (pts: FaceMeshPoint[]) => pts.map((p) => ({ x: p.x * w, y: p.y * h }));
  const faceHeadPoly = [
    ...toPx(person.contours.jawline),
    ...toPx([...person.contours.forehead].reverse()),
  ];
  const leftEyePoly = toPx(person.contours.leftEye);
  const rightEyePoly = toPx(person.contours.rightEye);
  const outerLipPoly = toPx(person.contours.outerLip);
  const leftBrowPoly = toPx(person.contours.leftBrow);
  const rightBrowPoly = toPx(person.contours.rightBrow);

  // Sample average hair color right above forehead crown (non-skin pixels in upper crown arc)
  let hairRSum = 0;
  let hairGSum = 0;
  let hairBSum = 0;
  let hairSamples = 0;
  const sampleY0 = Math.max(0, Math.round(fcy - fry * 1.28));
  const sampleY1 = Math.max(0, Math.round(fcy - fry * 0.92));
  const sampleX0 = Math.max(0, Math.round(fcx - frx * 0.55));
  const sampleX1 = Math.min(w - 1, Math.round(fcx + frx * 0.55));

  for (let sy = sampleY0; sy <= sampleY1; sy += 2) {
    for (let sx = sampleX0; sx <= sampleX1; sx += 2) {
      const idx = (sy * w + sx) * 4;
      if (data[idx + 3] < 20) continue;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (skinToneProb(r, g, b) < 0.35) {
        hairRSum += r;
        hairGSum += g;
        hairBSum += b;
        hairSamples++;
      }
    }
  }
  const hasHairSample = hairSamples >= 6;
  const hAvgR = hasHairSample ? hairRSum / hairSamples : 42;
  const hAvgG = hasHairSample ? hairGSum / hairSamples : 34;
  const hAvgB = hasHairSample ? hairBSum / hairSamples : 30;

  const faceFeather = Math.max(3, frx * 0.08);
  const featureFeather = Math.max(1.5, frx * 0.035);

  for (let y = minY; y <= maxY; y++) {
    const rowOff = (y - minY) * bw;
    for (let x = minX; x <= maxX; x++) {
      const pIdx = (y * w + x) * 4;
      if (data[pIdx + 3] < 10) continue;
      const r = data[pIdx];
      const g = data[pIdx + 1];
      const b = data[pIdx + 2];
      const mIdx = rowOff + (x - minX);

      // Eyes mask
      const lEye = softPolygonMask(x, y, leftEyePoly, featureFeather);
      const rEye = softPolygonMask(x, y, rightEyePoly, featureFeather);
      const eyeW = Math.max(lEye, rEye);
      eyes[mIdx] = eyeW;

      // Lips mask (polygon + lip chroma guard)
      const lipPolyW = softPolygonMask(x, y, outerLipPoly, featureFeather * 1.1);
      if (lipPolyW > 0.01) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const lipColorProb = clamp01(((r - g) - 6) / 24) * clamp01((228 - lum) / 58);
        lips[mIdx] = lipPolyW * Math.max(0.25, lipColorProb);
      }

      // Brows exclusion
      const lBrowDist = distanceToPolygonEdge(x, y, leftBrowPoly);
      const rBrowDist = distanceToPolygonEdge(x, y, rightBrowPoly);
      const browBand = Math.max(
        clamp01(1 - lBrowDist / Math.max(3, frx * 0.09)),
        clamp01(1 - rBrowDist / Math.max(3, frx * 0.09))
      );

      // Face + neck polygon + YCbCr skin probability
      const inFacePoly = softPolygonMask(x, y, faceHeadPoly, faceFeather);
      const ndx = (x - fcx) / (frx * 0.68);
      const ndy = (y - (chinY + fry * 0.34)) / (fry * 0.52);
      const neckEll = clamp01(1 - Math.hypot(ndx, ndy)) * 0.85;
      const skinGeo = Math.max(inFacePoly, neckEll);
      const sProb = skinToneProb(r, g, b);
      const featureGuard = clamp01(1 - Math.max(eyeW * 1.25, lipPolyW * 1.15, browBand * 0.85));
      skin[mIdx] = skinGeo * sProb * featureGuard;

      // Hair crown/temple halo mask (non-skin region around top & sides of head matching sampled hair color)
      if (y < chinY + fry * 0.25 && inFacePoly < 0.72 && sProb < 0.45) {
        const hdx = (x - fcx) / (frx * 1.65);
        const hdy = (y - (fcy - fry * 0.35)) / (fry * 1.38);
        const headHalo = clamp01(1 - Math.hypot(hdx, hdy) * 0.88);
        if (headHalo > 0.04) {
          const colorDist = Math.hypot(r - hAvgR, g - hAvgG, b - hAvgB);
          const colorSim = hasHairSample
            ? clamp01(1 - (colorDist - 22) / 68)
            : clamp01((165 - (r + g + b) / 3) / 90);
          hair[mIdx] = headHalo * colorSim * (1 - inFacePoly * 0.85);
        }
      }
    }
  }

  return {
    bounds: { minX, maxX, minY, maxY },
    masks: { skin, lips, eyes, hair },
  };
}

/**
 * Generates an RGBA overlay ImageData highlighting the selected anatomical mask
 * ('skin' | 'lips' | 'eyes' | 'hair') for all enabled detected faces.
 */
export function renderAnatomicalMaskPreviewCanvas(
  sourceCanvas: HTMLCanvasElement,
  landmarks: FaceLandmarks,
  layer: Exclude<FaceMaskPreviewLayer, 'none'>
): HTMLCanvasElement {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const sctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const octx = out.getContext('2d');
  if (!sctx || !octx) return out;

  const imgData = sctx.getImageData(0, 0, w, h);
  const overlayData = octx.createImageData(w, h);
  const od = overlayData.data;

  const tintMap: Record<Exclude<FaceMaskPreviewLayer, 'none'>, [number, number, number]> = {
    skin: [52, 211, 153],  // Emerald
    lips: [244, 114, 182], // Rose
    eyes: [56, 189, 248],  // Sky
    hair: [167, 139, 250], // Violet
  };
  const [tr, tg, tb] = tintMap[layer];
  const persons = getEffectiveFacePersons(landmarks, w / Math.max(1, h)).filter((p) => p.enabled);

  for (const person of persons) {
    if (
      landmarks.activeFaceId &&
      landmarks.activeFaceId !== 'all' &&
      person.id !== landmarks.activeFaceId
    ) {
      continue;
    }
    const { bounds, masks } = buildAnatomicalMasksForPerson(imgData.data, w, h, person);
    const maskArr = masks[layer];
    const bw = bounds.maxX - bounds.minX + 1;
    for (let y = bounds.minY; y <= bounds.maxY; y++) {
      const mRow = (y - bounds.minY) * bw;
      for (let x = bounds.minX; x <= bounds.maxX; x++) {
        const wgt = maskArr[mRow + (x - bounds.minX)];
        if (wgt <= 0.04) continue;
        const p = (y * w + x) * 4;
        const alpha = Math.min(185, Math.round(wgt * 175));
        if (alpha > od[p + 3]) {
          od[p] = tr;
          od[p + 1] = tg;
          od[p + 2] = tb;
          od[p + 3] = alpha;
        }
      }
    }
  }

  octx.putImageData(overlayData, 0, 0);
  return out;
}
