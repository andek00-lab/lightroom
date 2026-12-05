import {
  FaceLandmarks,
  FaceRetouchSettings,
  LightroomSettings,
  SamplePhoto,
} from '../types/editor';
import { DEFAULT_FACE_LANDMARKS, DEFAULT_RETOUCH } from '../data/presets';
import { buildProcessedPhotoCanvas } from './canvasRenderer';
import { applyStudioRelightToCanvas } from './studioRelight';
import { canvasToUint8Array, createZipBlob } from './zipArchive';

export type BatchResizeMode = 'original' | 'max-side' | 'exact-cover' | 'exact-contain';

export interface BatchExportOptions {
  photos: SamplePhoto[];
  lightroom: LightroomSettings;
  applyRetouch: boolean;
  retouch: FaceRetouchSettings;
  resizeMode: BatchResizeMode;
  targetWidth: number;
  targetHeight: number;
  format: 'jpeg' | 'png';
  quality: number; // 0..1
  filePrefix: string;
  onProgress?: (done: number, total: number, currentName: string) => void;
}

export interface BatchProcessedFile {
  id: string;
  name: string;
  width: number;
  height: number;
  data: Uint8Array;
  previewUrl: string;
}

function loadPhotoImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Nie udało się wczytać pliku: ${src}`));
    img.src = src;
  });
}

function sanitizeFileBase(name: string): string {
  return name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9ąćęłńóśźż_-]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'zdjecie';
}

function resizeCanvas(
  srcCanvas: HTMLCanvasElement,
  mode: BatchResizeMode,
  targetW: number,
  targetH: number
): HTMLCanvasElement {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  if (mode === 'original') return srcCanvas;

  let outW = sw;
  let outH = sh;
  if (mode === 'max-side') {
    const maxDim = Math.max(128, targetW);
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    outW = Math.max(1, Math.round(sw * scale));
    outH = Math.max(1, Math.round(sh * scale));
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, outW, outH);
    return out;
  }

  outW = Math.max(64, targetW);
  outH = Math.max(64, targetH);
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const scale =
    mode === 'exact-cover'
      ? Math.max(outW / sw, outH / sh)
      : Math.min(outW / sw, outH / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (outW - dw) / 2;
  const dy = (outH - dh) / 2;

  if (mode === 'exact-contain') {
    ctx.fillStyle = '#0B0B0E';
    ctx.fillRect(0, 0, outW, outH);
  }
  ctx.drawImage(srcCanvas, dx, dy, dw, dh);
  return out;
}

export async function runBatchProcessing(options: BatchExportOptions): Promise<{
  files: BatchProcessedFile[];
  zipBlob: Blob;
}> {
  const {
    photos,
    lightroom,
    applyRetouch,
    retouch,
    resizeMode,
    targetWidth,
    targetHeight,
    format,
    quality,
    filePrefix,
    onProgress,
  } = options;

  const files: BatchProcessedFile[] = [];
  const total = photos.length;
  const ext = format === 'png' ? 'png' : 'jpg';
  const cleanPrefix = filePrefix.trim() ? `${sanitizeFileBase(filePrefix)}-` : '';

  // Preload any adjustment brush/auto mask images once
  const decodedMasks = new Map<string, HTMLImageElement>();
  for (const m of lightroom.adjustmentMasks ?? []) {
    const src = m.autoDataUrl || m.brushDataUrl;
    if (src && !decodedMasks.has(src)) {
      try {
        decodedMasks.set(src, await loadPhotoImage(src));
      } catch {
        // skip unavailable mask image
      }
    }
  }

  for (let i = 0; i < total; i++) {
    const photo = photos[i];
    onProgress?.(i, total, photo.name);

    const img = await loadPhotoImage(photo.src);
    const landmarks: FaceLandmarks = DEFAULT_FACE_LANDMARKS;
    const effectiveRetouch: FaceRetouchSettings = applyRetouch ? retouch : DEFAULT_RETOUCH;

    // 1. Develop + Adjustment Masks
    const processed = buildProcessedPhotoCanvas(
      img,
      lightroom,
      effectiveRetouch,
      landmarks,
      true,
      applyRetouch,
      2400,
      undefined,
      null,
      decodedMasks
    );

    // 2. Studio Relight if present
    const finalSource =
      lightroom.studioLights && lightroom.studioLights.some((l) => l.enabled)
        ? applyStudioRelightToCanvas(processed, lightroom.studioLights)
        : processed;

    // 3. Resize
    const resized = resizeCanvas(finalSource, resizeMode, targetWidth, targetHeight);
    const data = await canvasToUint8Array(resized, format, quality);
    const previewUrl = resized.toDataURL('image/jpeg', 0.72);
    const fileName = `${cleanPrefix}${String(i + 1).padStart(2, '0')}-${sanitizeFileBase(photo.name)}.${ext}`;

    files.push({
      id: photo.id,
      name: fileName,
      width: resized.width,
      height: resized.height,
      data,
      previewUrl,
    });
  }

  onProgress?.(total, total, 'Pakowanie ZIP...');
  const zipBlob = createZipBlob(files.map((f) => ({ name: f.name, data: f.data })));
  return { files, zipBlob };
}
