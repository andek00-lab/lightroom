// Pure Canvas2D utilities for non-destructive PhotoLayer alpha masks ("Maska warstwy")

export function getMaskDimensions(layerWidth: number, layerHeight: number): { w: number; h: number } {
  const maxSide = 900;
  const aspect = Math.max(0.1, layerWidth) / Math.max(0.1, layerHeight);
  if (aspect >= 1) {
    const w = Math.min(maxSide, Math.max(256, Math.round(layerWidth)));
    const h = Math.max(64, Math.round(w / aspect));
    return { w, h };
  }
  const h = Math.min(maxSide, Math.max(256, Math.round(layerHeight)));
  const w = Math.max(64, Math.round(h * aspect));
  return { w, h };
}

export function createInitialMaskDataUrl(
  layerWidth: number,
  layerHeight: number,
  fillVisible = true
): string {
  const { w, h } = getMaskDimensions(layerWidth, layerHeight);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (fillVisible) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.clearRect(0, 0, w, h);
  }
  return canvas.toDataURL('image/png');
}

export function stampMaskBrushStroke(
  ctx: CanvasRenderingContext2D,
  maskW: number,
  maskH: number,
  layerW: number,
  layerH: number,
  fromNorm: { u: number; v: number },
  toNorm: { u: number; v: number },
  brush: {
    mode: 'hide' | 'reveal';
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

  // Smooth airbrush-style flow when opacity < 100%, full opaque when opacity >= 98%
  const rawOpacity = Math.max(0.05, Math.min(1, brush.opacity / 100));
  const stampAlpha = rawOpacity >= 0.98 ? 1 : Math.max(0.06, rawOpacity * 0.32);
  const hardRatio = Math.max(0, Math.min(0.99, brush.hardness / 100));

  ctx.save();
  ctx.scale(maskW / Math.max(1, layerW), maskH / Math.max(1, layerH));
  ctx.globalCompositeOperation = brush.mode === 'hide' ? 'destination-out' : 'source-over';

  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;

    if (hardRatio >= 0.96) {
      ctx.fillStyle =
        brush.mode === 'hide'
          ? `rgba(0, 0, 0, ${stampAlpha})`
          : `rgba(255, 255, 255, ${stampAlpha})`;
    } else {
      const grad = ctx.createRadialGradient(cx, cy, radius * hardRatio, cx, cy, radius);
      if (brush.mode === 'hide') {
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

export async function invertMaskDataUrl(
  maskSrc: string,
  layerWidth: number,
  layerHeight: number
): Promise<string> {
  const { w, h } = getMaskDimensions(layerWidth, layerHeight);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = maskSrc;
  });

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = 255 - d[i + 3];
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}
