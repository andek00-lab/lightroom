import { removeBackground } from '@imgly/background-removal';

export interface BgRemovalProgress {
  stage: string;
  percent: number;
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Nie udało się wczytać obrazu.'));
    img.src = src;
  });
}

export async function imageToDataUrl(
  src: string,
  maxDim = 1024,
  mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg',
  quality = 0.88
): Promise<string> {
  const img = await loadImageElement(src);
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL(mimeType, quality);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Błąd konwersji maski PNG.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * High-precision AI Background Removal:
 * 1) Primary Engine: Neural ISNet segmentation via @imgly/background-removal (preserves hair strands & fine edges).
 * 2) Precision Fallback: Server-side Gemini 4 Hydrogen tight contour polygon + local edge-aware color-distance matting.
 */
export async function removeBackgroundPrecise(
  imageSrc: string,
  onProgress?: (p: BgRemovalProgress) => void
): Promise<{ cutoutDataUrl: string; engine: 'neural-isnet' | 'gemini-contour-matting' }> {
  onProgress?.({ stage: 'Ładowanie sieci neuronowej segmentacji...', percent: 12 });

  try {
    const img = await loadImageElement(imageSrc);
    const canvas = document.createElement('canvas');
    // Cap processing size at 1400px for crisp quality & rapid turnaround
    const scale = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const inputBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Blob conversion failed'))), 'image/png');
    });

    const resultBlob = await removeBackground(inputBlob, {
      model: 'isnet_fp16',
      output: { format: 'image/png', quality: 1 },
      progress: (key: string, current: number, total: number) => {
        const ratio = total > 0 ? current / total : 0;
        const pct = Math.min(96, Math.max(15, Math.round(15 + ratio * 80)));
        const stageLabel = key.includes('fetch')
          ? 'Pobieranie wag modelu AI (jednorazowo)...'
          : 'Precyzyjne wycinanie postaci i włosów...';
        onProgress?.({ stage: stageLabel, percent: pct });
      },
    });

    onProgress?.({ stage: 'Finalizacja przezroczystości PNG...', percent: 98 });
    const cutoutDataUrl = await blobToDataUrl(resultBlob);
    onProgress?.({ stage: 'Gotowe', percent: 100 });
    return { cutoutDataUrl, engine: 'neural-isnet' };
  } catch (neuralErr) {
    console.warn('[removeBackgroundPrecise] Primary neural engine unavailable, switching to Gemini contour + alpha matting:', neuralErr);
    onProgress?.({ stage: 'Analiza konturu postaci przez Gemini AI...', percent: 45 });

    const dataUrl = await imageToDataUrl(imageSrc, 1024, 'image/jpeg', 0.88);
    const resp = await fetch('/api/ai/segment-contour', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl: dataUrl }),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || 'Nie udało się usunąć tła.');
    }
    const { polygon } = (await resp.json()) as { polygon: Array<{ x: number; y: number }> };
    if (!polygon || polygon.length < 3) {
      throw new Error('Model AI nie rozpoznał wyraźnej postaci na zdjęciu.');
    }

    onProgress?.({ stage: 'Wygładzanie krawędzi i matowanie alfa...', percent: 80 });
    const img = await loadImageElement(imageSrc);
    const w = img.naturalWidth;
    const h = img.naturalHeight;

    // Draw smooth feathered polygon mask
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = w;
    maskCanvas.height = h;
    const mctx = maskCanvas.getContext('2d')!;
    mctx.fillStyle = '#000000';
    mctx.fillRect(0, 0, w, h);
    mctx.save();
    mctx.filter = `blur(${Math.max(2, Math.round(Math.min(w, h) * 0.004))}px)`;
    mctx.beginPath();
    polygon.forEach((pt, idx) => {
      const px = pt.x * w;
      const py = pt.y * h;
      if (idx === 0) mctx.moveTo(px, py);
      else mctx.lineTo(px, py);
    });
    mctx.closePath();
    mctx.fillStyle = '#FFFFFF';
    mctx.fill();
    mctx.restore();

    const outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    const octx = outCanvas.getContext('2d')!;
    octx.drawImage(img, 0, 0, w, h);
    const imgData = octx.getImageData(0, 0, w, h);
    const maskData = mctx.getImageData(0, 0, w, h).data;

    // Sample border background color to refine outer halo pixels
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgCount = 0;
    for (let i = 0; i < imgData.data.length; i += 16) {
      if (maskData[i] < 10) {
        bgR += imgData.data[i];
        bgG += imgData.data[i + 1];
        bgB += imgData.data[i + 2];
        bgCount++;
      }
    }
    if (bgCount > 0) {
      bgR /= bgCount;
      bgG /= bgCount;
      bgB /= bgCount;
    }

    for (let i = 0; i < imgData.data.length; i += 4) {
      let a = maskData[i];
      // Refine semi-transparent edge band using color distance from average background
      if (a > 10 && a < 245 && bgCount > 0) {
        const dr = imgData.data[i] - bgR;
        const dg = imgData.data[i + 1] - bgG;
        const db = imgData.data[i + 2] - bgB;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        if (dist < 42) {
          a = Math.round(a * (dist / 42));
        }
      }
      imgData.data[i + 3] = a;
    }
    octx.putImageData(imgData, 0, 0);

    onProgress?.({ stage: 'Gotowe', percent: 100 });
    return {
      cutoutDataUrl: outCanvas.toDataURL('image/png'),
      engine: 'gemini-contour-matting',
    };
  }
}

/**
 * Multi-scale diffusion inpainting for Canva-style "Wyodrębnij warstwy" (Magic Grab):
 * Reconstructs the clean background behind the extracted subject so moving/scaling the subject
 * reveals a clean seamless backdrop instead of an empty hole!
 */
export async function inpaintCleanBackground(
  originalSrc: string,
  cutoutSrc: string
): Promise<string> {
  const [origImg, cutImg] = await Promise.all([
    loadImageElement(originalSrc),
    loadImageElement(cutoutSrc),
  ]);

  const w = origImg.naturalWidth;
  const h = origImg.naturalHeight;

  // Work at balanced inpaint resolution then upscale smoothly for background fill
  const maxDim = 640;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const sw = Math.max(16, Math.round(w * scale));
  const sh = Math.max(16, Math.round(h * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = sw;
  workCanvas.height = sh;
  const wctx = workCanvas.getContext('2d')!;
  wctx.drawImage(origImg, 0, 0, sw, sh);
  const bgData = wctx.getImageData(0, 0, sw, sh);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = sw;
  maskCanvas.height = sh;
  const mctx = maskCanvas.getContext('2d')!;
  mctx.drawImage(cutImg, 0, 0, sw, sh);
  const cutData = mctx.getImageData(0, 0, sw, sh).data;

  // Build dilated hole mask (alpha > 20 => inside subject)
  const hole = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    if (cutData[i * 4 + 3] > 20) hole[i] = 1;
  }
  // Dilate mask by 4px to cover anti-aliased fringe
  const dilated = new Uint8Array(hole);
  const dilateR = 4;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (hole[y * sw + x]) {
        for (let dy = -dilateR; dy <= dilateR; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= sh) continue;
          for (let dx = -dilateR; dx <= dilateR; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < sw) dilated[ny * sw + nx] = 1;
          }
        }
      }
    }
  }

  // Initialize hole pixels by horizontal scanline linear interpolation from left & right known background pixels
  const d = bgData.data;
  for (let y = 0; y < sh; y++) {
    let x = 0;
    while (x < sw) {
      if (!dilated[y * sw + x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < sw && dilated[y * sw + x]) x++;
      const end = x - 1;

      const hasLeft = start > 0;
      const hasRight = end < sw - 1;
      const lIdx = (y * sw + Math.max(0, start - 1)) * 4;
      const rIdx = (y * sw + Math.min(sw - 1, end + 1)) * 4;

      for (let ix = start; ix <= end; ix++) {
        const outIdx = (y * sw + ix) * 4;
        const t = end > start ? (ix - start) / (end - start) : 0.5;
        if (hasLeft && hasRight) {
          d[outIdx] = d[lIdx] * (1 - t) + d[rIdx] * t;
          d[outIdx + 1] = d[lIdx + 1] * (1 - t) + d[rIdx + 1] * t;
          d[outIdx + 2] = d[lIdx + 2] * (1 - t) + d[rIdx + 2] * t;
        } else if (hasLeft) {
          d[outIdx] = d[lIdx];
          d[outIdx + 1] = d[lIdx + 1];
          d[outIdx + 2] = d[lIdx + 2];
        } else if (hasRight) {
          d[outIdx] = d[rIdx];
          d[outIdx + 1] = d[rIdx + 1];
          d[outIdx + 2] = d[rIdx + 2];
        }
        d[outIdx + 3] = 255;
      }
    }
  }

  // Iterative harmonic diffusion passes strictly inside the hole for seamless 2D smoothness
  const copy = new Uint8ClampedArray(d);
  for (let iter = 0; iter < 18; iter++) {
    copy.set(d);
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        if (!dilated[y * sw + x]) continue;
        const idx = (y * sw + x) * 4;
        const up = ((y - 1) * sw + x) * 4;
        const dn = ((y + 1) * sw + x) * 4;
        const lt = (y * sw + (x - 1)) * 4;
        const rt = (y * sw + (x + 1)) * 4;
        d[idx] = (copy[up] + copy[dn] + copy[lt] + copy[rt]) * 0.25;
        d[idx + 1] = (copy[up + 1] + copy[dn + 1] + copy[lt + 1] + copy[rt + 1]) * 0.25;
        d[idx + 2] = (copy[up + 2] + copy[dn + 2] + copy[lt + 2] + copy[rt + 2]) * 0.25;
      }
    }
  }
  wctx.putImageData(bgData, 0, 0);

  // Composite inpainted region smoothly back onto full-res original
  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = w;
  finalCanvas.height = h;
  const fctx = finalCanvas.getContext('2d')!;
  fctx.drawImage(origImg, 0, 0, w, h);

  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = w;
  patchCanvas.height = h;
  const pctx = patchCanvas.getContext('2d')!;
  pctx.filter = 'blur(8px)';
  pctx.drawImage(workCanvas, 0, 0, w, h);
  pctx.filter = 'none';
  pctx.globalCompositeOperation = 'destination-in';
  pctx.drawImage(cutImg, 0, 0, w, h);

  fctx.drawImage(patchCanvas, 0, 0, w, h);
  return finalCanvas.toDataURL('image/jpeg', 0.92);
}

/**
 * Compute tight non-transparent bounding box of a PNG cutout (normalized 0..1)
 */
export async function getCutoutTightBounds(
  cutoutSrc: string
): Promise<{ x: number; y: number; w: number; h: number; croppedDataUrl: string }> {
  const img = await loadImageElement(cutoutSrc);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;

  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return { x: 0, y: 0, w: 1, h: 1, croppedDataUrl: cutoutSrc };
  }

  const pad = 6;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad);
  maxY = Math.min(h - 1, maxY + pad);

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = cw;
  cropCanvas.height = ch;
  const cctx = cropCanvas.getContext('2d')!;
  cctx.drawImage(img, minX, minY, cw, ch, 0, 0, cw, ch);

  return {
    x: minX / w,
    y: minY / h,
    w: cw / w,
    h: ch / h,
    croppedDataUrl: cropCanvas.toDataURL('image/png'),
  };
}
