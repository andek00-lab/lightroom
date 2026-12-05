import {
  BackgroundSettings,
  EditorLayer,
  ElementLayer,
  FaceLandmarks,
  FaceRetouchSettings,
  LightroomSettings,
  PhotoLayer,
  StudioLight,
  TextLayer,
} from '../types/editor';
import { getCanvasFontFamily } from '../data/presets';
import { applyCapCutFaceRetouch, applyLightroomDevelop } from './imageProcessing';
import { blendDenoisedImageData } from './denoiseEngine';
import { applyAdjustmentMasksToImageData } from './adjustmentMasks';
import { drawBacklightsBehindLayer, hasCanvasAlphaTransparency } from './studioRelight';

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawLightCheckerboard(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const size = Math.max(10, Math.round(Math.min(w, h) / 56));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#CCCCCC';
  for (let y = 0; y < h; y += size) {
    const rowOdd = Math.floor(y / size) & 1;
    for (let x = 0; x < w; x += size) {
      const colOdd = Math.floor(x / size) & 1;
      if ((rowOdd ^ colOdd) === 1) {
        ctx.fillRect(x, y, size, size);
      }
    }
  }
}

export function drawBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  bg: BackgroundSettings,
  forExport = false,
  bgImageEl?: HTMLImageElement | null
) {
  ctx.save();
  // 1) Non-deletable Canvas base (light transparency checkerboard in viewport, clear on export)
  ctx.clearRect(0, 0, w, h);
  if (!forExport) {
    drawLightCheckerboard(ctx, w, h);
  }

  // 2) Optional deletable/hideable "Warstwa Tło" (solid color, gradient, or background image)
  if (bg.visible === false || bg.mode === 'transparent' || bg.mode === 'photo') {
    ctx.restore();
    return;
  }

  if (bg.mode === 'solid') {
    ctx.fillStyle = bg.solidColor;
    ctx.fillRect(0, 0, w, h);
  } else if (bg.mode === 'gradient') {
    let grad: CanvasGradient;
    if (bg.gradientType === 'radial') {
      const r = Math.sqrt(w * w + h * h) * 0.55;
      grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, r);
    } else {
      const rad = ((bg.gradientAngle - 90) * Math.PI) / 180;
      const dx = Math.cos(rad) * w * 0.6;
      const dy = Math.sin(rad) * h * 0.6;
      grad = ctx.createLinearGradient(w * 0.5 - dx, h * 0.5 - dy, w * 0.5 + dx, h * 0.5 + dy);
    }
    const stops = bg.gradientStops.length >= 2 ? bg.gradientStops : ['#0F172A', '#3B82F6'];
    stops.forEach((col, i) => {
      grad.addColorStop(i / (stops.length - 1), col);
    });
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  } else if (bg.mode === 'image' && bgImageEl && bgImageEl.naturalWidth > 0) {
    const scale = Math.max(w / bgImageEl.naturalWidth, h / bgImageEl.naturalHeight);
    const dw = bgImageEl.naturalWidth * scale;
    const dh = bgImageEl.naturalHeight * scale;
    ctx.drawImage(bgImageEl, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

// Render Canva-style vector elements cleanly at any scale
export function drawElementLayer(ctx: CanvasRenderingContext2D, layer: ElementLayer) {
  ctx.save();
  ctx.translate(layer.x, layer.y);
  ctx.rotate((layer.rotation * Math.PI) / 180);
  ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
  ctx.globalAlpha = layer.opacity / 100;
  ctx.globalCompositeOperation = layer.blendMode;

  if (layer.shadowBlur > 0) {
    ctx.shadowBlur = layer.shadowBlur;
    ctx.shadowColor = layer.shadowColor;
    ctx.shadowOffsetY = 6;
  }

  const w = layer.width;
  const h = layer.height;
  const hw = w / 2;
  const hh = h / 2;

  ctx.fillStyle = layer.fill;
  ctx.strokeStyle = layer.stroke;
  ctx.lineWidth = layer.strokeWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const fillAndStroke = () => {
    if (layer.fill && layer.fill !== 'transparent') ctx.fill();
    if (layer.strokeWidth > 0 && layer.stroke && layer.stroke !== 'transparent') ctx.stroke();
  };

  switch (layer.shape) {
    case 'rect': {
      ctx.beginPath();
      ctx.rect(-hw, -hh, w, h);
      fillAndStroke();
      break;
    }
    case 'rounded-rect': {
      drawRoundedRectPath(ctx, -hw, -hh, w, h, Math.max(12, layer.cornerRadius || 24));
      fillAndStroke();
      break;
    }
    case 'pill':
    case 'cta-button': {
      drawRoundedRectPath(ctx, -hw, -hh, w, h, hh);
      fillAndStroke();
      break;
    }
    case 'circle':
    case 'ellipse': {
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      fillAndStroke();
      break;
    }
    case 'triangle': {
      ctx.beginPath();
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw, hh);
      ctx.lineTo(-hw, hh);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'polygon':
    case 'hexagon': {
      const sides = Math.max(
        3,
        Math.min(24, Math.round(layer.polygonSides ?? (layer.shape === 'hexagon' ? 6 : 5)))
      );
      ctx.beginPath();
      for (let i = 0; i < sides; i++) {
        const a = ((Math.PI * 2) / sides) * i - Math.PI / 2;
        const px = Math.cos(a) * hw;
        const py = Math.sin(a) * hh;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'star': {
      ctx.beginPath();
      const spikes = Math.max(3, Math.min(32, Math.round(layer.starPoints ?? 5)));
      const innerRatio = Math.max(0.15, Math.min(0.85, (layer.starInnerRatio ?? 44) / 100));
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? 1 : innerRatio;
        const a = (Math.PI / spikes) * i - Math.PI / 2;
        const px = Math.cos(a) * hw * r;
        const py = Math.sin(a) * hh * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'line': {
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.lineTo(hw, 0);
      ctx.lineWidth = Math.max(4, layer.strokeWidth || 6);
      ctx.strokeStyle = layer.fill !== 'transparent' ? layer.fill : layer.stroke;
      ctx.stroke();
      break;
    }
    case 'frame-corner': {
      const len = Math.min(w, h) * 0.24;
      ctx.lineWidth = Math.max(4, layer.strokeWidth || 6);
      ctx.beginPath();
      // TL
      ctx.moveTo(-hw, -hh + len); ctx.lineTo(-hw, -hh); ctx.lineTo(-hw + len, -hh);
      // TR
      ctx.moveTo(hw - len, -hh); ctx.lineTo(hw, -hh); ctx.lineTo(hw, -hh + len);
      // BR
      ctx.moveTo(hw, hh - len); ctx.lineTo(hw, hh); ctx.lineTo(hw - len, hh);
      // BL
      ctx.moveTo(-hw + len, hh); ctx.lineTo(-hw, hh); ctx.lineTo(-hw, hh - len);
      ctx.stroke();
      break;
    }
    case 'rec-frame': {
      const len = Math.min(w, h) * 0.16;
      ctx.lineWidth = Math.max(3, layer.strokeWidth || 4);
      ctx.strokeStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(-hw, -hh + len); ctx.lineTo(-hw, -hh); ctx.lineTo(-hw + len, -hh);
      ctx.moveTo(hw - len, -hh); ctx.lineTo(hw, -hh); ctx.lineTo(hw, -hh + len);
      ctx.moveTo(hw, hh - len); ctx.lineTo(hw, hh); ctx.lineTo(hw - len, hh);
      ctx.moveTo(-hw + len, hh); ctx.lineTo(-hw, hh); ctx.lineTo(-hw, hh - len);
      ctx.stroke();
      // Red REC dot + text
      ctx.fillStyle = layer.stroke || '#EF4444';
      ctx.beginPath();
      ctx.arc(-hw + 28, -hh + 28, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 20px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('REC', -hw + 46, -hh + 29);
      break;
    }
    case 'arrow-right': {
      ctx.beginPath();
      ctx.moveTo(-hw, -hh * 0.32);
      ctx.lineTo(hw * 0.25, -hh * 0.32);
      ctx.lineTo(hw * 0.25, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(hw * 0.25, hh);
      ctx.lineTo(hw * 0.25, hh * 0.32);
      ctx.lineTo(-hw, hh * 0.32);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'arrow-thick': {
      ctx.beginPath();
      ctx.moveTo(-hw, -hh * 0.48);
      ctx.lineTo(hw * 0.15, -hh * 0.48);
      ctx.lineTo(hw * 0.15, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(hw * 0.15, hh);
      ctx.lineTo(hw * 0.15, hh * 0.48);
      ctx.lineTo(-hw, hh * 0.48);
      ctx.lineTo(-hw * 0.72, 0);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'arrow-double': {
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.lineTo(-hw * 0.45, -hh);
      ctx.lineTo(-hw * 0.45, -hh * 0.34);
      ctx.lineTo(hw * 0.45, -hh * 0.34);
      ctx.lineTo(hw * 0.45, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(hw * 0.45, hh);
      ctx.lineTo(hw * 0.45, hh * 0.34);
      ctx.lineTo(-hw * 0.45, hh * 0.34);
      ctx.lineTo(-hw * 0.45, hh);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'arrow-curved': {
      ctx.lineWidth = Math.max(6, layer.strokeWidth || 10);
      ctx.beginPath();
      ctx.moveTo(-hw * 0.85, hh * 0.55);
      ctx.quadraticCurveTo(-hw * 0.15, -hh * 0.95, hw * 0.8, -hh * 0.1);
      ctx.stroke();
      // Arrowhead
      ctx.beginPath();
      ctx.moveTo(hw * 0.46, -hh * 0.5);
      ctx.lineTo(hw * 0.85, -hh * 0.08);
      ctx.lineTo(hw * 0.38, hh * 0.25);
      ctx.stroke();
      break;
    }
    case 'arrow-handdrawn': {
      ctx.lineWidth = Math.max(5, layer.strokeWidth || 8);
      ctx.beginPath();
      ctx.moveTo(-hw * 0.85, -hh * 0.45);
      ctx.bezierCurveTo(-hw * 0.3, hh * 0.85, hw * 0.2, -hh * 0.65, hw * 0.82, hh * 0.28);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(hw * 0.48, hh * 0.05);
      ctx.lineTo(hw * 0.85, hh * 0.3);
      ctx.lineTo(hw * 0.45, hh * 0.65);
      ctx.stroke();
      break;
    }
    case 'arrow-pointer': {
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(hw * 0.35, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(hw * 0.35, hh);
      ctx.lineTo(-hw, hh);
      ctx.lineTo(-hw * 0.45, 0);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'bubble-speech': {
      const bodyH = h * 0.76;
      const top = -hh;
      const bot = top + bodyH;
      const rad = Math.min(28, w * 0.14, bodyH * 0.35);
      ctx.beginPath();
      ctx.moveTo(-hw + rad, top);
      ctx.lineTo(hw - rad, top);
      ctx.quadraticCurveTo(hw, top, hw, top + rad);
      ctx.lineTo(hw, bot - rad);
      ctx.quadraticCurveTo(hw, bot, hw - rad, bot);
      ctx.lineTo(-hw * 0.12, bot);
      ctx.lineTo(-hw * 0.48, hh);
      ctx.lineTo(-hw * 0.42, bot);
      ctx.lineTo(-hw + rad, bot);
      ctx.quadraticCurveTo(-hw, bot, -hw, bot - rad);
      ctx.lineTo(-hw, top + rad);
      ctx.quadraticCurveTo(-hw, top, -hw + rad, top);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'bubble-rounded': {
      const bodyH = h * 0.78;
      const cy = -hh + bodyH / 2;
      ctx.beginPath();
      ctx.ellipse(0, cy, hw, bodyH / 2, 0, 0, Math.PI * 2);
      fillAndStroke();
      // Tail
      ctx.beginPath();
      ctx.moveTo(-hw * 0.32, cy + bodyH * 0.36);
      ctx.lineTo(-hw * 0.58, hh);
      ctx.lineTo(-hw * 0.05, cy + bodyH * 0.44);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'bubble-thought': {
      const cy = -hh * 0.16;
      ctx.beginPath();
      const puffs = [
        { x: -hw * 0.52, y: cy + hh * 0.05, r: Math.min(w, h) * 0.24 },
        { x: -hw * 0.18, y: cy - hh * 0.26, r: Math.min(w, h) * 0.28 },
        { x: hw * 0.24, y: cy - hh * 0.22, r: Math.min(w, h) * 0.26 },
        { x: hw * 0.54, y: cy + hh * 0.06, r: Math.min(w, h) * 0.23 },
        { x: hw * 0.18, y: cy + hh * 0.26, r: Math.min(w, h) * 0.24 },
        { x: -hw * 0.22, y: cy + hh * 0.26, r: Math.min(w, h) * 0.24 },
      ];
      puffs.forEach((p) => {
        ctx.moveTo(p.x + p.r, p.y);
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      });
      fillAndStroke();
      // Inner fill mask to hide overlapping strokes
      if (layer.fill !== 'transparent') {
        ctx.fillStyle = layer.fill;
        puffs.forEach((p) => {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r - Math.max(0, layer.strokeWidth * 0.5), 0, Math.PI * 2);
          ctx.fill();
        });
      }
      // Thought dots
      ctx.beginPath();
      ctx.arc(-hw * 0.36, hh * 0.65, Math.min(w, h) * 0.075, 0, Math.PI * 2);
      fillAndStroke();
      ctx.beginPath();
      ctx.arc(-hw * 0.52, hh * 0.88, Math.min(w, h) * 0.045, 0, Math.PI * 2);
      fillAndStroke();
      break;
    }
    case 'bubble-shout': {
      ctx.beginPath();
      const spikes = 14;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? 1 : 0.72;
        const a = (Math.PI / spikes) * i;
        const px = Math.cos(a) * hw * r;
        const py = Math.sin(a) * hh * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'bubble-chat': {
      const rad = Math.min(28, hh * 0.7);
      ctx.beginPath();
      ctx.moveTo(-hw + rad, -hh);
      ctx.lineTo(hw - rad, -hh);
      ctx.quadraticCurveTo(hw, -hh, hw, -hh + rad);
      ctx.lineTo(hw, hh - rad);
      ctx.quadraticCurveTo(hw, hh, hw - rad, hh);
      ctx.lineTo(-hw, hh);
      ctx.lineTo(-hw, -hh + rad);
      ctx.quadraticCurveTo(-hw, -hh, -hw + rad, -hh);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'badge-starburst': {
      ctx.beginPath();
      const spikes = 18;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? 1 : 0.84;
        const a = (Math.PI / spikes) * i;
        const px = Math.cos(a) * hw * r;
        const py = Math.sin(a) * hh * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'ribbon-banner': {
      const notch = w * 0.09;
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(hw, -hh);
      ctx.lineTo(hw - notch, 0);
      ctx.lineTo(hw, hh);
      ctx.lineTo(-hw, hh);
      ctx.lineTo(-hw + notch, 0);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'tag-price': {
      ctx.beginPath();
      ctx.moveTo(-hw + h * 0.42, -hh);
      ctx.lineTo(hw, -hh);
      ctx.lineTo(hw, hh);
      ctx.lineTo(-hw + h * 0.42, hh);
      ctx.lineTo(-hw, 0);
      ctx.closePath();
      fillAndStroke();
      // Punch hole
      ctx.beginPath();
      ctx.arc(-hw + h * 0.36, 0, Math.min(w, h) * 0.1, 0, Math.PI * 2);
      ctx.fillStyle = '#141416';
      ctx.fill();
      break;
    }
    case 'brush-underline': {
      ctx.beginPath();
      ctx.moveTo(-hw, hh * 0.35);
      ctx.quadraticCurveTo(-hw * 0.2, -hh * 0.8, hw, -hh * 0.1);
      ctx.quadraticCurveTo(hw * 0.15, hh * 0.85, -hw, hh * 0.55);
      ctx.closePath();
      fillAndStroke();
      break;
    }
    case 'rating-stars': {
      const step = w / 5;
      const rOuter = Math.min(step * 0.42, hh * 0.92);
      const rInner = rOuter * 0.44;
      for (let s = 0; s < 5; s++) {
        const cx = -hw + step * (s + 0.5);
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const r = i % 2 === 0 ? rOuter : rInner;
          const a = (Math.PI / 5) * i - Math.PI / 2;
          const px = cx + Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        fillAndStroke();
      }
      break;
    }
    case 'check-badge': {
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(hw, hh), 0, Math.PI * 2);
      fillAndStroke();
      ctx.beginPath();
      ctx.strokeStyle = layer.stroke || '#FFFFFF';
      ctx.lineWidth = Math.max(6, Math.min(w, h) * 0.1);
      ctx.moveTo(-hw * 0.38, 0);
      ctx.lineTo(-hw * 0.08, hh * 0.32);
      ctx.lineTo(hw * 0.42, -hh * 0.28);
      ctx.stroke();
      break;
    }
  }

  // Optional embedded text label (for speech bubbles, badges, CTA buttons, ribbons)
  if (layer.labelText && layer.labelText.trim().length > 0) {
    ctx.save();
    // Unflip text so it remains readable even if bubble is flipped
    ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    const fSize = layer.labelFontSize || Math.max(18, Math.round(Math.min(w * 0.14, h * 0.32)));
    ctx.font = `800 ${fSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = layer.labelColor || '#111827';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const yOffset =
      layer.shape === 'bubble-speech' || layer.shape === 'bubble-rounded'
        ? -hh * 0.18
        : layer.shape === 'bubble-thought'
        ? -hh * 0.15
        : 0;
    ctx.fillText(layer.labelText, 0, yOffset, w * 0.84);
    ctx.restore();
  }

  ctx.restore();
}

// Render rich TextLayer with gradient fill, outline, shadow, and highlight box
export function drawTextLayer(ctx: CanvasRenderingContext2D, layer: TextLayer) {
  ctx.save();
  ctx.translate(layer.x, layer.y);
  ctx.rotate((layer.rotation * Math.PI) / 180);
  ctx.globalAlpha = layer.opacity / 100;
  ctx.globalCompositeOperation = layer.blendMode;

  const rawText = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  const lines = rawText.split('\n');
  const fontStyle = layer.italic ? 'italic ' : '';
  ctx.font = `${fontStyle}${layer.fontWeight} ${layer.fontSize}px ${getCanvasFontFamily(layer.fontFamily)}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = layer.align;

  const lineH = layer.fontSize * layer.lineHeight;
  const totalTextH = lines.length * lineH;

  // Measure widest line with letter spacing
  const measureSpaced = (str: string) => {
    if (layer.letterSpacing === 0) return ctx.measureText(str).width;
    let total = 0;
    for (let i = 0; i < str.length; i++) {
      total += ctx.measureText(str[i]).width + (i < str.length - 1 ? layer.letterSpacing : 0);
    }
    return total;
  };

  let maxLineW = 0;
  lines.forEach((ln) => {
    const lw = measureSpaced(ln);
    if (lw > maxLineW) maxLineW = lw;
  });

  // Optional background highlight box
  if (layer.bgEnabled) {
    ctx.save();
    ctx.fillStyle = layer.bgColor;
    const bw = maxLineW + layer.bgPaddingX * 2;
    const bh = totalTextH + layer.bgPaddingY * 2;
    drawRoundedRectPath(ctx, -bw / 2, -bh / 2, bw, bh, layer.bgRadius);
    ctx.fill();
    ctx.restore();
  }

  // Shadow
  if (layer.shadowBlur > 0 || layer.shadowOffsetX !== 0 || layer.shadowOffsetY !== 0) {
    ctx.shadowBlur = layer.shadowBlur;
    ctx.shadowColor = layer.shadowColor;
    ctx.shadowOffsetX = layer.shadowOffsetX;
    ctx.shadowOffsetY = layer.shadowOffsetY;
  }

  // Fill style (solid or gradient)
  if (layer.useGradient) {
    const grad = ctx.createLinearGradient(-maxLineW / 2, -totalTextH / 2, maxLineW / 2, totalTextH / 2);
    grad.addColorStop(0, layer.gradientFrom);
    grad.addColorStop(1, layer.gradientTo);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = layer.color;
  }

  const drawLineWithSpacing = (str: string, yPos: number, mode: 'fill' | 'stroke') => {
    const lw = measureSpaced(str);
    let startX = 0;
    if (layer.align === 'center') startX = -lw / 2;
    else if (layer.align === 'left') startX = -maxLineW / 2;
    else startX = maxLineW / 2 - lw;

    if (layer.letterSpacing === 0) {
      const anchorX =
        layer.align === 'center' ? 0 : layer.align === 'left' ? -maxLineW / 2 : maxLineW / 2;
      if (mode === 'stroke') ctx.strokeText(str, anchorX, yPos);
      else ctx.fillText(str, anchorX, yPos);
      return;
    }

    ctx.save();
    ctx.textAlign = 'left';
    let cursor = startX;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (mode === 'stroke') ctx.strokeText(ch, cursor, yPos);
      else ctx.fillText(ch, cursor, yPos);
      cursor += ctx.measureText(ch).width + layer.letterSpacing;
    }
    ctx.restore();
  };

  lines.forEach((line, idx) => {
    const yPos = -totalTextH / 2 + lineH * (idx + 0.5);
    if (layer.strokeWidth > 0) {
      ctx.lineWidth = layer.strokeWidth * 2;
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineJoin = 'round';
      drawLineWithSpacing(line, yPos, 'stroke');
    }
    drawLineWithSpacing(line, yPos, 'fill');

    if (layer.underline) {
      const lw = measureSpaced(line);
      const ux =
        layer.align === 'center' ? -lw / 2 : layer.align === 'left' ? -maxLineW / 2 : maxLineW / 2 - lw;
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.fillStyle = layer.useGradient ? layer.gradientFrom : layer.color;
      ctx.fillRect(ux, yPos + layer.fontSize * 0.44, lw, Math.max(2, layer.fontSize * 0.06));
      ctx.restore();
    }
  });

  ctx.restore();
}

// Process a photo image with Denoise + CapCut Retouch + Lightroom Develop + Adjustment Masks
export function buildProcessedPhotoCanvas(
  img: HTMLImageElement,
  lr: LightroomSettings,
  retouch: FaceRetouchSettings,
  landmarks: FaceLandmarks,
  applyDevelop: boolean,
  applyRetouch: boolean,
  maxWorkingDim = 1200,
  cropBox?: { x: number; y: number; w: number; h: number },
  denoisedSourceCanvas?: HTMLCanvasElement | null,
  decodedImages?: Map<string, HTMLImageElement>
): HTMLCanvasElement {
  const sx = cropBox ? Math.round(cropBox.x * img.naturalWidth) : 0;
  const sy = cropBox ? Math.round(cropBox.y * img.naturalHeight) : 0;
  const sw = cropBox ? Math.max(1, Math.round(cropBox.w * img.naturalWidth)) : img.naturalWidth;
  const sh = cropBox ? Math.max(1, Math.round(cropBox.h * img.naturalHeight)) : img.naturalHeight;

  const scale = Math.min(1, maxWorkingDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

  const denoiseAmount = lr.denoiseAmount ?? 0;
  const needsDenoiseBlend = Boolean(applyDevelop && denoiseAmount > 0 && denoisedSourceCanvas);
  const hasAdjMasks = Boolean(applyDevelop && lr.adjustmentMasks && lr.adjustmentMasks.length > 0);

  if (needsDenoiseBlend || applyRetouch || applyDevelop) {
    let imgData = ctx.getImageData(0, 0, w, h);
    if (needsDenoiseBlend && denoisedSourceCanvas) {
      blendDenoisedImageData(imgData, denoisedSourceCanvas, denoiseAmount, cropBox);
    }
    if (applyRetouch) {
      imgData = applyCapCutFaceRetouch(imgData, retouch, landmarks);
    }
    if (applyDevelop) {
      imgData = applyLightroomDevelop(imgData, lr);
    }
    if (hasAdjMasks && lr.adjustmentMasks) {
      imgData = applyAdjustmentMasksToImageData(
        imgData,
        lr.adjustmentMasks,
        decodedImages ?? new Map()
      );
    }
    ctx.putImageData(imgData, 0, 0);
  }
  return c;
}

let _maskScratchCanvas: HTMLCanvasElement | null = null;
let _overlayScratchCanvas: HTMLCanvasElement | null = null;

function getScratchCanvas(kind: 'mask' | 'overlay', w: number, h: number): HTMLCanvasElement {
  let c = kind === 'mask' ? _maskScratchCanvas : _overlayScratchCanvas;
  if (!c) {
    c = document.createElement('canvas');
    if (kind === 'mask') _maskScratchCanvas = c;
    else _overlayScratchCanvas = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

// Draw a photo layer with optional Layer Mask, cutout outline & drop shadow
export function drawPhotoLayer(
  ctx: CanvasRenderingContext2D,
  layer: PhotoLayer,
  sourceCanvas: HTMLCanvasElement,
  bg: BackgroundSettings,
  maskSource?: CanvasImageSource | null,
  showMaskOverlay = false,
  extraOverlayCanvas?: HTMLCanvasElement | null,
  studioLights?: StudioLight[]
) {
  let effectiveSource: HTMLCanvasElement = sourceCanvas;

  if (maskSource && layer.maskEnabled !== false) {
    const masked = getScratchCanvas('mask', sourceCanvas.width, sourceCanvas.height);
    const mctx = masked.getContext('2d')!;
    mctx.clearRect(0, 0, masked.width, masked.height);
    mctx.globalCompositeOperation = 'source-over';
    mctx.drawImage(sourceCanvas, 0, 0);
    mctx.globalCompositeOperation = 'destination-in';
    mctx.drawImage(maskSource, 0, 0, masked.width, masked.height);
    mctx.globalCompositeOperation = 'source-over';
    effectiveSource = masked;
  }

  ctx.save();
  ctx.translate(layer.x, layer.y);
  ctx.rotate((layer.rotation * Math.PI) / 180);
  ctx.globalAlpha = layer.opacity / 100;
  ctx.globalCompositeOperation = layer.blendMode;

  const isSubject = layer.role === 'subject-cutout' || Boolean(layer.useCutout && layer.cutoutSrc);

  // Optional crisp sticker/thumbnail outline around removed-background subject
  if (isSubject && bg.subjectOutlineWidth > 0) {
    const outlineCanvas = document.createElement('canvas');
    outlineCanvas.width = effectiveSource.width;
    outlineCanvas.height = effectiveSource.height;
    const octx = outlineCanvas.getContext('2d')!;
    octx.drawImage(effectiveSource, 0, 0);
    octx.globalCompositeOperation = 'source-in';
    octx.fillStyle = bg.subjectOutlineColor;
    octx.fillRect(0, 0, outlineCanvas.width, outlineCanvas.height);

    const ow = bg.subjectOutlineWidth;
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      const a = (Math.PI * 2 * i) / steps;
      ctx.drawImage(
        outlineCanvas,
        -layer.width / 2 + Math.cos(a) * ow,
        -layer.height / 2 + Math.sin(a) * ow,
        layer.width,
        layer.height
      );
    }
  }

  // Optional drop shadow behind isolated subject
  if (isSubject && bg.subjectShadowOpacity > 0) {
    ctx.shadowBlur = bg.subjectShadowBlur;
    ctx.shadowColor = `rgba(0, 0, 0, ${(bg.subjectShadowOpacity / 100).toFixed(2)})`;
    ctx.shadowOffsetY = bg.subjectShadowOffsetY;
  }

  // Volumetric studio backlight behind isolated/transparent subject (drawn before subject so subject occludes light)
  if (
    layer.applyDevelop &&
    studioLights &&
    studioLights.some((l) => l.enabled && l.type === 'backlight' && l.intensity > 0)
  ) {
    const hasLayerMask =
      Boolean(maskSource && layer.maskEnabled !== false) ||
      isSubject ||
      hasCanvasAlphaTransparency(sourceCanvas);
    if (hasLayerMask) {
      drawBacklightsBehindLayer(ctx, layer.width, layer.height, studioLights);
    }
  }

  ctx.drawImage(effectiveSource, -layer.width / 2, -layer.height / 2, layer.width, layer.height);

  // Optional Rubylith red overlay visualizing hidden areas of this layer's mask
  if (showMaskOverlay && maskSource) {
    const ov = getScratchCanvas('overlay', 512, Math.max(64, Math.round((512 * layer.height) / Math.max(1, layer.width))));
    const octx = ov.getContext('2d')!;
    octx.clearRect(0, 0, ov.width, ov.height);
    octx.globalCompositeOperation = 'source-over';
    octx.fillStyle = 'rgba(239, 68, 68, 0.45)';
    octx.fillRect(0, 0, ov.width, ov.height);
    octx.globalCompositeOperation = 'destination-out';
    octx.drawImage(maskSource, 0, 0, ov.width, ov.height);
    octx.globalCompositeOperation = 'source-over';

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(ov, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
  }

  // Optional extra preview overlay (adjustment mask Rubylith, anatomical face mask, restoration brush)
  if (extraOverlayCanvas) {
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(extraOverlayCanvas, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
  }

  ctx.restore();
}

export function renderCompositionToCanvas(params: {
  targetCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  background: BackgroundSettings;
  bgImageEl?: HTMLImageElement | null;
  layers: EditorLayer[];
  processedPhotoMap: Map<string, HTMLCanvasElement>;
  photoMaskMap?: Map<string, CanvasImageSource>;
  liveMaskOverride?: { layerId: string; canvas: HTMLCanvasElement } | null;
  maskOverlayLayerId?: string | null;
  photoOverlayLayer?: { layerId: string; canvas: HTMLCanvasElement } | null;
  studioLights?: StudioLight[];
  forExport?: boolean;
}) {
  const {
    targetCanvas,
    width,
    height,
    background,
    bgImageEl,
    layers,
    processedPhotoMap,
    photoMaskMap,
    liveMaskOverride,
    maskOverlayLayerId,
    photoOverlayLayer,
    studioLights,
    forExport = false,
  } = params;
  if (targetCanvas.width !== width || targetCanvas.height !== height) {
    targetCanvas.width = width;
    targetCanvas.height = height;
  }
  const ctx = targetCanvas.getContext('2d')!;
  ctx.clearRect(0, 0, width, height);

  drawBackground(ctx, width, height, background, forExport, bgImageEl);

  // Layers array is bottom-to-top rendering order
  for (const layer of layers) {
    if (!layer.visible) continue;
    if (layer.type === 'photo') {
      const srcCanvas = processedPhotoMap.get(layer.id);
      if (srcCanvas) {
        const maskSource =
          liveMaskOverride && liveMaskOverride.layerId === layer.id
            ? liveMaskOverride.canvas
            : photoMaskMap?.get(layer.id) ?? null;
        const showOverlay = !forExport && maskOverlayLayerId === layer.id;
        const extraOverlay =
          !forExport && photoOverlayLayer && photoOverlayLayer.layerId === layer.id
            ? photoOverlayLayer.canvas
            : null;
        drawPhotoLayer(
          ctx,
          layer,
          srcCanvas,
          background,
          maskSource,
          showOverlay,
          extraOverlay,
          studioLights
        );
      }
    } else if (layer.type === 'element') {
      drawElementLayer(ctx, layer);
    } else if (layer.type === 'text') {
      drawTextLayer(ctx, layer);
    }
  }
}
