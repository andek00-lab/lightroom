import * as ort from 'onnxruntime-web';
import { loadImageElement } from './backgroundRemoval';

export interface YuNetPoint {
  x: number; // pixel coordinate in original image
  y: number;
  nx: number; // normalized 0..1
  ny: number;
}

export interface YuNetFaceDetection {
  id: string;
  score: number;
  // Pixel bounding box in original image coordinates
  box: { x: number; y: number; width: number; height: number };
  // Normalized 0..1 bounding box
  normBox: { x: number; y: number; width: number; height: number };
  // 5 facial landmarks returned by YuNet
  landmarks: {
    rightEye: YuNetPoint;   // viewer-left eye
    leftEye: YuNetPoint;    // viewer-right eye
    noseTip: YuNetPoint;
    rightMouth: YuNetPoint; // viewer-left mouth corner
    leftMouth: YuNetPoint;  // viewer-right mouth corner
  };
}

export interface YuNetDetectionResult {
  faces: YuNetFaceDetection[];
  imageWidth: number;
  imageHeight: number;
  inferenceMs: number;
  modelSource: string;
}

export type CropAspectId = '16:9' | '9:16' | '4:5' | '1:1';
export type FaceCropAlignment = 'left' | 'center' | 'right';

export const YUNET_CROP_ASPECTS: Array<{
  id: CropAspectId;
  label: string;
  ratio: number;
  templateId: string;
  width: number;
  height: number;
}> = [
  { id: '16:9', label: '16:9', ratio: 16 / 9, templateId: 'youtube-16-9', width: 1920, height: 1080 },
  { id: '9:16', label: '9:16', ratio: 9 / 16, templateId: 'reels-9-16', width: 1080, height: 1920 },
  { id: '4:5', label: '4:5', ratio: 4 / 5, templateId: 'fb-ig-portrait', width: 1080, height: 1350 },
  { id: '1:1', label: '1:1', ratio: 1, templateId: 'fb-ads-square', width: 1080, height: 1080 },
];

const YUNET_INPUT_SIZE = 640;
const YUNET_STRIDES = [8, 16, 32] as const;
const LOCAL_MODEL_URLS = [
  '/models/face_detection_yunet_2023mar.onnx',
  '/models/face_detection_yunet.onnx',
  '/api/models/yunet',
];
const FALLBACK_GITHUB_MODEL_URLS = [
  'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
  'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
];
const CACHE_NAME = 'photoclip-yunet-onnx-v2';

let cachedSessionPromise: Promise<{ session: ort.InferenceSession; modelSource: string }> | null =
  null;

function isValidOnnxBinary(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 50_000) return false;
  const head = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buf, 0, 64)).trimStart();
  if (
    head.startsWith('<!') ||
    head.startsWith('<html') ||
    head.startsWith('version https://git-lfs')
  ) {
    return false;
  }
  return true;
}

async function fetchValidOnnxBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    const resp = await fetch(url, { cache: 'no-store' });
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return null;
    const buf = await resp.arrayBuffer();
    if (!isValidOnnxBinary(buf)) return null;
    return buf;
  } catch {
    return null;
  }
}

async function getYuNetModelBytes(): Promise<{ bytes: ArrayBuffer; modelSource: string }> {
  // 1) Try local static models in public/models/ and local /api/models/yunet route
  for (const url of LOCAL_MODEL_URLS) {
    const localBuf = await fetchValidOnnxBuffer(url);
    if (localBuf) {
      return { bytes: localBuf, modelSource: `Lokalny (${url})` };
    }
  }

  // 2) Check browser Cache API if previously downloaded
  if (typeof caches !== 'undefined') {
    for (const remoteUrl of FALLBACK_GITHUB_MODEL_URLS) {
      try {
        const cache = await caches.open(CACHE_NAME);
        const cachedResp = await cache.match(remoteUrl);
        if (cachedResp && cachedResp.ok) {
          const cachedBuf = await cachedResp.arrayBuffer();
          if (isValidOnnxBinary(cachedBuf)) {
            return { bytes: cachedBuf, modelSource: 'Pamięć lokalna (Cache API)' };
          }
          await cache.delete(remoteUrl);
        }
      } catch {
        // Cache API optional
      }
    }
  }

  // 3) Fallback download from official OpenCV Zoo GitHub LFS media endpoint and cache locally
  for (const remoteUrl of FALLBACK_GITHUB_MODEL_URLS) {
    try {
      const remoteResp = await fetch(remoteUrl);
      if (!remoteResp.ok) continue;
      const cloned = remoteResp.clone();
      const bytes = await remoteResp.arrayBuffer();
      if (!isValidOnnxBinary(bytes)) continue;

      if (typeof caches !== 'undefined') {
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(remoteUrl, cloned);
        } catch {
          // Ignore cache write errors
        }
      }
      return { bytes, modelSource: 'OpenCV Zoo (zbuforowano lokalnie)' };
    } catch {
      // Try next fallback URL
    }
  }

  throw new Error(
    'Nie udało się wczytać prawidłowego pliku modelu YuNet ONNX z katalogu /models/ ani z repozytorium OpenCV Zoo.'
  );
}

async function loadYuNetSession(): Promise<{ session: ort.InferenceSession; modelSource: string }> {
  if (cachedSessionPromise) return cachedSessionPromise;

  cachedSessionPromise = (async () => {
    const { bytes, modelSource } = await getYuNetModelBytes();

    const prevWasmPaths = ort.env.wasm.wasmPaths;
    const prevNumThreads = ort.env.wasm.numThreads;
    try {
      ort.env.wasm.wasmPaths = '/ort/';
      ort.env.wasm.numThreads = 1;
      const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return { session, modelSource };
    } finally {
      if (prevWasmPaths !== undefined) {
        ort.env.wasm.wasmPaths = prevWasmPaths;
      }
      if (prevNumThreads !== undefined) {
        ort.env.wasm.numThreads = prevNumThreads;
      }
    }
  })().catch((err) => {
    cachedSessionPromise = null;
    throw err;
  });

  return cachedSessionPromise;
}

interface RawCandidate {
  x1: number;
  y1: number;
  w: number;
  h: number;
  score: number;
  kps: number[]; // length 10: [re_x, re_y, le_x, le_y, nt_x, nt_y, rcm_x, rcm_y, lcm_x, lcm_y]
}

function iou(a: RawCandidate, b: RawCandidate): number {
  const ax2 = a.x1 + a.w;
  const ay2 = a.y1 + a.h;
  const bx2 = b.x1 + b.w;
  const by2 = b.y1 + b.h;
  const interX1 = Math.max(a.x1, b.x1);
  const interY1 = Math.max(a.y1, b.y1);
  const interX2 = Math.min(ax2, bx2);
  const interY2 = Math.min(ay2, by2);
  const interW = Math.max(0, interX2 - interX1);
  const interH = Math.max(0, interY2 - interY1);
  const interArea = interW * interH;
  const unionArea = a.w * a.h + b.w * b.h - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function nms(candidates: RawCandidate[], nmsThreshold: number, topK: number): RawCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score).slice(0, topK);
  const kept: RawCandidate[] = [];
  const suppressed = new Uint8Array(sorted.length);

  for (let i = 0; i < sorted.length; i++) {
    if (suppressed[i]) continue;
    const current = sorted[i];
    kept.push(current);
    for (let j = i + 1; j < sorted.length; j++) {
      if (suppressed[j]) continue;
      if (iou(current, sorted[j]) > nmsThreshold) {
        suppressed[j] = 1;
      }
    }
  }
  return kept;
}

/**
 * Runs OpenCV YuNet ONNX locally via onnxruntime-web on a 640x640 padded BGR tensor,
 * matching cv::FaceDetectorYN preprocessing & multi-stride post-processing.
 */
export async function detectFacesYuNet(
  imageSrc: string,
  options?: { scoreThreshold?: number; nmsThreshold?: number }
): Promise<YuNetDetectionResult> {
  const scoreThreshold = options?.scoreThreshold ?? 0.55;
  const nmsThreshold = options?.nmsThreshold ?? 0.3;

  const t0 = performance.now();
  const [{ session, modelSource }, img] = await Promise.all([
    loadYuNetSession(),
    loadImageElement(imageSrc),
  ]);

  const imgW = img.naturalWidth;
  const imgH = img.naturalHeight;
  if (!imgW || !imgH) {
    throw new Error('Wybrany obraz ma nieprawidłowe wymiary.');
  }

  // Letterbox/top-left scale to 640x640 with black bottom/right padding (OpenCV FaceDetectorYN padWithDivisor)
  const scale = Math.min(YUNET_INPUT_SIZE / imgW, YUNET_INPUT_SIZE / imgH);
  const scaledW = Math.max(1, Math.round(imgW * scale));
  const scaledH = Math.max(1, Math.round(imgH * scale));

  const prepCanvas = document.createElement('canvas');
  prepCanvas.width = YUNET_INPUT_SIZE;
  prepCanvas.height = YUNET_INPUT_SIZE;
  const pctx = prepCanvas.getContext('2d', { willReadFrequently: true })!;
  pctx.fillStyle = '#000000';
  pctx.fillRect(0, 0, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE);
  pctx.drawImage(img, 0, 0, scaledW, scaledH);

  const rgba = pctx.getImageData(0, 0, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE).data;
  const planeSize = YUNET_INPUT_SIZE * YUNET_INPUT_SIZE;
  const inputData = new Float32Array(3 * planeSize);

  // YuNet expects BGR uint8-range floats [0..255] in NCHW layout (cv::dnn::blobFromImage default)
  for (let p = 0; p < planeSize; p++) {
    const rgbaIdx = p * 4;
    inputData[p] = rgba[rgbaIdx + 2]; // B
    inputData[planeSize + p] = rgba[rgbaIdx + 1]; // G
    inputData[2 * planeSize + p] = rgba[rgbaIdx]; // R
  }

  const inputName = session.inputNames[0] || 'input';
  const tensor = new ort.Tensor('float32', inputData, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]);

  const prevWasmPaths = ort.env.wasm.wasmPaths;
  const prevNumThreads = ort.env.wasm.numThreads;
  let outputs: Record<string, ort.Tensor>;
  try {
    ort.env.wasm.wasmPaths = '/ort/';
    ort.env.wasm.numThreads = 1;
    outputs = await session.run({ [inputName]: tensor });
  } finally {
    if (prevWasmPaths !== undefined) ort.env.wasm.wasmPaths = prevWasmPaths;
    if (prevNumThreads !== undefined) ort.env.wasm.numThreads = prevNumThreads;
  }

  const candidates: RawCandidate[] = [];
  for (const stride of YUNET_STRIDES) {
    const cols = YUNET_INPUT_SIZE / stride;
    const rows = YUNET_INPUT_SIZE / stride;
    const cls = outputs[`cls_${stride}`]?.data as Float32Array | undefined;
    const obj = outputs[`obj_${stride}`]?.data as Float32Array | undefined;
    const bbox = outputs[`bbox_${stride}`]?.data as Float32Array | undefined;
    const kps = outputs[`kps_${stride}`]?.data as Float32Array | undefined;
    if (!cls || !obj || !bbox || !kps) continue;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const clsScore = Math.min(1, Math.max(0, cls[idx]));
        const objScore = Math.min(1, Math.max(0, obj[idx]));
        const score = Math.sqrt(clsScore * objScore);
        if (score < scoreThreshold) continue;

        const cx = (c + bbox[idx * 4 + 0]) * stride;
        const cy = (r + bbox[idx * 4 + 1]) * stride;
        const w = Math.exp(bbox[idx * 4 + 2]) * stride;
        const h = Math.exp(bbox[idx * 4 + 3]) * stride;
        const x1 = cx - w / 2;
        const y1 = cy - h / 2;

        // Ignore boxes located purely in black right/bottom padding
        if (cx > scaledW + 4 || cy > scaledH + 4 || w < 6 || h < 6) continue;

        const lm = new Array<number>(10);
        for (let n = 0; n < 5; n++) {
          lm[2 * n] = (kps[idx * 10 + 2 * n] + c) * stride;
          lm[2 * n + 1] = (kps[idx * 10 + 2 * n + 1] + r) * stride;
        }

        candidates.push({ x1, y1, w, h, score, kps: lm });
      }
    }
  }

  const finalBoxes = nms(candidates, nmsThreshold, 5000);
  const invScale = 1 / scale;

  const toPoint = (px640: number, py640: number): YuNetPoint => {
    const px = Math.min(imgW, Math.max(0, px640 * invScale));
    const py = Math.min(imgH, Math.max(0, py640 * invScale));
    return {
      x: px,
      y: py,
      nx: px / imgW,
      ny: py / imgH,
    };
  };

  const faces: YuNetFaceDetection[] = finalBoxes.map((cand, index) => {
    const rawX = Math.max(0, cand.x1 * invScale);
    const rawY = Math.max(0, cand.y1 * invScale);
    const rawX2 = Math.min(imgW, (cand.x1 + cand.w) * invScale);
    const rawY2 = Math.min(imgH, (cand.y1 + cand.h) * invScale);
    const width = Math.max(1, rawX2 - rawX);
    const height = Math.max(1, rawY2 - rawY);

    return {
      id: `face-${index + 1}`,
      score: cand.score,
      box: { x: rawX, y: rawY, width, height },
      normBox: {
        x: rawX / imgW,
        y: rawY / imgH,
        width: width / imgW,
        height: height / imgH,
      },
      landmarks: {
        rightEye: toPoint(cand.kps[0], cand.kps[1]),
        leftEye: toPoint(cand.kps[2], cand.kps[3]),
        noseTip: toPoint(cand.kps[4], cand.kps[5]),
        rightMouth: toPoint(cand.kps[6], cand.kps[7]),
        leftMouth: toPoint(cand.kps[8], cand.kps[9]),
      },
    };
  });

  const inferenceMs = Math.round(performance.now() - t0);
  return { faces, imageWidth: imgW, imageHeight: imgH, inferenceMs, modelSource };
}

/**
 * Computes a normalized (0..1) non-destructive crop box for a target aspect ratio and alignment
 * ('left' | 'center' | 'right'), strictly protecting forehead headroom and chin clearance.
 */
export function computeFaceAwareCrop(params: {
  imageWidth: number;
  imageHeight: number;
  face: YuNetFaceDetection | null;
  aspectRatio: number;
  alignment: FaceCropAlignment;
}): { x: number; y: number; w: number; h: number } {
  const { imageWidth: imgW, imageHeight: imgH, face, aspectRatio, alignment } = params;

  // Largest possible crop inside image matching aspectRatio
  let maxCropW = imgW;
  let maxCropH = maxCropW / aspectRatio;
  if (maxCropH > imgH) {
    maxCropH = imgH;
    maxCropW = maxCropH * aspectRatio;
  }

  // Fallback centered manual crop when no face was detected
  if (!face) {
    const cx = (imgW - maxCropW) / 2;
    const cy = (imgH - maxCropH) / 2;
    return {
      x: cx / imgW,
      y: cy / imgH,
      w: maxCropW / imgW,
      h: maxCropH / imgH,
    };
  }

  const fb = face.box;
  // Safe anatomical head zone: generous forehead/hair headroom (55%) + chin/neck clearance (35%)
  const safeTop = Math.max(0, fb.y - fb.height * 0.55);
  const safeBottom = Math.min(imgH, fb.y + fb.height * 1.35);
  const safeLeft = Math.max(0, fb.x - fb.width * 0.30);
  const safeRight = Math.min(imgW, fb.x + fb.width * 1.30);

  const safeW = safeRight - safeLeft;
  const safeH = safeBottom - safeTop;

  // Minimum crop size that encloses safe head region while preserving aspectRatio
  let minCropH = Math.max(safeH, safeW / aspectRatio);
  let minCropW = minCropH * aspectRatio;
  if (minCropW > maxCropW || minCropH > maxCropH) {
    minCropW = maxCropW;
    minCropH = maxCropH;
  }

  // Aesthetic framing scale: keep face comfortable (~34% of crop height on landscape/square, ~26% on 9:16)
  // while never zooming tighter than minCropH and giving alignment room on 16:9/1:1/4:5
  const idealFaceFraction = aspectRatio >= 1.3 ? 0.36 : aspectRatio <= 0.7 ? 0.28 : 0.34;
  let desiredH = Math.max(minCropH, Math.min(maxCropH, fb.height / idealFaceFraction));
  // If face is already a close-up, preserve full natural framing up to maxCrop
  if (fb.height / imgH > 0.38) {
    desiredH = maxCropH;
  }
  let desiredW = desiredH * aspectRatio;
  if (desiredW > maxCropW) {
    desiredW = maxCropW;
    desiredH = desiredW / aspectRatio;
  }

  const faceCenterX = fb.x + fb.width / 2;
  const eyeLineY =
    (face.landmarks.rightEye.y + face.landmarks.leftEye.y) / 2 || fb.y + fb.height * 0.38;

  // Horizontal target fraction inside crop for alignment ('left' | 'center' | 'right')
  const alignFrac = alignment === 'left' ? 0.30 : alignment === 'right' ? 0.70 : 0.50;
  let cropX = faceCenterX - desiredW * alignFrac;

  // Position eye line around upper ~38% of crop height
  let cropY = eyeLineY - desiredH * 0.38;

  // Strictly enforce forehead & chin safe margins whenever crop dimensions can contain safe zone
  if (desiredH >= safeH) {
    if (cropY > safeTop) cropY = safeTop;
    if (cropY + desiredH < safeBottom) cropY = safeBottom - desiredH;
  }
  if (desiredW >= safeW) {
    if (cropX > safeLeft) cropX = safeLeft;
    if (cropX + desiredW < safeRight) cropX = safeRight - desiredW;
  }

  // Clamp strictly within image boundaries [0, imgW] x [0, imgH]
  cropX = Math.max(0, Math.min(imgW - desiredW, cropX));
  cropY = Math.max(0, Math.min(imgH - desiredH, cropY));

  return {
    x: cropX / imgW,
    y: cropY / imgH,
    w: desiredW / imgW,
    h: desiredH / imgH,
  };
}
