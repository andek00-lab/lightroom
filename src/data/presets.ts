import {
  AdjustmentMask,
  AdjustmentMaskSource,
  AdjustmentMaskValues,
  BackgroundSettings,
  BrandKitData,
  CanvasTemplate,
  CustomGradient,
  ElementShapeKind,
  FaceLandmarks,
  FaceRetouchSettings,
  LightroomSettings,
  SamplePhoto,
  StudioLight,
  StudioLightType,
  TextTemplate,
} from '../types/editor';

export const DEFAULT_CURVE = [
  { x: 0, y: 0 },
  { x: 0.25, y: 0.25 },
  { x: 0.5, y: 0.5 },
  { x: 0.75, y: 0.75 },
  { x: 1, y: 1 },
];

export const DEFAULT_LIGHTROOM: LightroomSettings = {
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  vibrance: 0,
  saturation: 0,
  desaturation: 0,
  blackAndWhite: false,
  curveRgb: DEFAULT_CURVE.map((p) => ({ ...p })),
  curveR: DEFAULT_CURVE.map((p) => ({ ...p })),
  curveG: DEFAULT_CURVE.map((p) => ({ ...p })),
  curveB: DEFAULT_CURVE.map((p) => ({ ...p })),
  hsl: {
    red: { hue: 0, saturation: 0, luminance: 0 },
    orange: { hue: 0, saturation: 0, luminance: 0 },
    yellow: { hue: 0, saturation: 0, luminance: 0 },
    green: { hue: 0, saturation: 0, luminance: 0 },
    blue: { hue: 0, saturation: 0, luminance: 0 },
    purple: { hue: 0, saturation: 0, luminance: 0 },
  },
  sharpening: 0,
  noiseReduction: 0,
  denoiseMode: 'standard',
  denoiseAmount: 0,
  vignette: 0,
  grain: 0,
  studioLights: [],
  adjustmentMasks: [],
};

export const DEFAULT_ADJUSTMENT_MASK_VALUES: AdjustmentMaskValues = {
  exposure: 0,
  contrast: 0,
  temperature: 0,
  tint: 0,
  saturation: 0,
  vibrance: 0,
  hueShift: 0,
  sharpness: 0,
  clarity: 0,
};

export function createDefaultAdjustmentMask(
  source: AdjustmentMaskSource,
  index: number
): AdjustmentMask {
  const names: Record<AdjustmentMaskSource, string> = {
    'auto-sky': 'Niebo (Auto)',
    'auto-subject': 'Postać (Auto)',
    'auto-face': 'Twarz (Auto)',
    'auto-background': 'Tło (Auto)',
    linear: 'Gradient liniowy',
    radial: 'Gradient radialny',
    brush: 'Pędzel korekcyjny',
  };
  const id = `adjmask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name: `${names[source]} ${index + 1}`,
    enabled: true,
    inverted: false,
    showOverlay: false,
    opacity: 100,
    feather: source.startsWith('auto-') ? 10 : 45,
    source,
    linear:
      source === 'linear'
        ? { startX: 0.5, startY: 0.08, endX: 0.5, endY: 0.58 }
        : undefined,
    radial:
      source === 'radial'
        ? { centerX: 0.5, centerY: 0.48, radiusX: 0.32, radiusY: 0.36 }
        : undefined,
    adjustments: { ...DEFAULT_ADJUSTMENT_MASK_VALUES },
  };
}

export const DEFAULT_BRAND_KIT: BrandKitData = {
  brandName: 'Moja Marka',
  logos: [],
  colors: ['#2563EB', '#0F172A', '#FACC15', '#F8FAFC', '#E11D48'],
  headingFont: 'Montserrat',
  bodyFont: 'Inter',
};

export const DEFAULT_FACE_LANDMARKS: FaceLandmarks = {
  detected: true,
  faceCenterX: 0.5,
  faceCenterY: 0.44,
  faceRadiusX: 0.24,
  faceRadiusY: 0.28,
  leftEyeX: 0.39,
  leftEyeY: 0.42,
  rightEyeX: 0.61,
  rightEyeY: 0.41,
  eyeRadius: 0.055,
  noseX: 0.5,
  noseY: 0.51,
  mouthX: 0.5,
  mouthY: 0.62,
  mouthWidth: 0.22,
  mouthHeight: 0.075,
  chinY: 0.75,
  faces: [],
  activeFaceId: 'all',
  showMesh: true,
  maskPreviewLayer: 'none',
};

export const DEFAULT_RETOUCH: FaceRetouchSettings = {
  enabled: true,
  smooth: 0,
  brighten: 0,
  evenTone: 0,
  darkCircles: 0,
  matte: 0,
  blemish: 0,
  slimFace: 0,
  vLine: 0,
  eyeEnlarge: 0,
  noseSlim: 0,
  lipPlump: 0,
  eyeBrighten: 0,
  teethWhiten: 0,
  hairShine: 0,
  lipstick: 0,
  lipstickColor: '#C94B5C',
  blush: 0,
  blushColor: '#E57A7A',
  contour: 0,
  brows: 0,
};

export const DEFAULT_BACKGROUND: BackgroundSettings = {
  mode: 'photo',
  solidColor: '#181A20',
  gradientType: 'linear',
  gradientAngle: 135,
  gradientStops: ['#0F172A', '#1E3A8A', '#3B82F6'],
  subjectOutlineWidth: 0,
  subjectOutlineColor: '#FFFFFF',
  subjectShadowBlur: 24,
  subjectShadowOpacity: 0,
  subjectShadowOffsetY: 10,
  maskFeather: 1,
  maskContrast: 0,
};

export const SAMPLE_PHOTOS: SamplePhoto[] = [
  {
    id: 'lumina-demo',
    name: 'Plansza demonstracyjna (grafika geometryczna)',
    src: '/assets/demo/geometry.png',
    category: 'Demo',
    cameraMeta: 'Grafika syntetyczna',
  },
];

export const CANVAS_TEMPLATES: CanvasTemplate[] = [
  {
    id: 'original',
    name: 'Oryginał zdjęcia',
    category: 'original',
    ratioLabel: 'Auto',
    width: 960,
    height: 1200,
    description: 'Dopasowuje płótno do naturalnych proporcji zdjęcia',
  },
  {
    id: 'reels-9-16',
    name: 'Reels / TikTok / Stories',
    category: 'social',
    ratioLabel: '9:16',
    width: 1080,
    height: 1920,
    description: 'Pionowy format wideo i relacji (1080 × 1920)',
    safeZone: 'reels',
  },
  {
    id: 'youtube-16-9',
    name: 'YouTube / Baner / Prezentacja',
    category: 'social',
    ratioLabel: '16:9',
    width: 1920,
    height: 1080,
    description: 'Panoramiczny format HD (1920 × 1080)',
    safeZone: 'youtube',
  },
  {
    id: 'yt-thumb',
    name: 'Miniatura YouTube (1280×720)',
    category: 'social',
    ratioLabel: '16:9',
    width: 1280,
    height: 720,
    description: 'Zoptymalizowany format miniatury YouTube 16:9 z ochroną narożnika czasu',
    safeZone: 'youtube',
  },
  {
    id: 'fb-ads-link',
    name: 'FB Ads Poziomy (Link)',
    category: 'ads',
    ratioLabel: '1.91:1',
    width: 1200,
    height: 628,
    description: 'Reklama Facebook / Meta Feed Link (1200 × 628)',
    safeZone: 'fb-ads',
  },
  {
    id: 'fb-ads-square',
    name: 'FB Ads Kwadrat / Karuzela',
    category: 'ads',
    ratioLabel: '1:1',
    width: 1080,
    height: 1080,
    description: 'Uniwersalna reklama Meta Feed i IG (1080 × 1080)',
    safeZone: 'fb-ads',
  },
  {
    id: 'fb-ig-portrait',
    name: 'FB / IG Post Portretowy',
    category: 'ads',
    ratioLabel: '4:5',
    width: 1080,
    height: 1350,
    description: 'Maksymalna powierzchnia na ekranie mobilnym (1080 × 1350)',
    safeZone: 'fb-ads',
  },
];

export type LightroomPresetGroup = 'face' | 'film' | 'social' | 'basic';

export interface LightroomPreset {
  id: string;
  name: string;
  category: string;
  group: LightroomPresetGroup;
  accent: string;
  values: Partial<LightroomSettings>;
}

const skinHsl = (overrides: Partial<LightroomSettings['hsl']>): LightroomSettings['hsl'] => ({
  ...DEFAULT_LIGHTROOM.hsl,
  ...overrides,
});

export const LIGHTROOM_PRESETS: LightroomPreset[] = [
  {
    id: 'original',
    name: 'Oryginał RAW',
    category: 'Podstawowe',
    group: 'basic',
    accent: '#64748B',
    values: { ...DEFAULT_LIGHTROOM },
  },
  // === PRESETY TWARZ I CERA (LIGHTROOM PORTRAIT) ===
  {
    id: 'face-porcelain',
    name: 'Cera Porcelain',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#F5D0C5',
    values: {
      temperature: 4,
      tint: 5,
      exposure: 0.24,
      contrast: 6,
      highlights: -26,
      shadows: 30,
      whites: 12,
      blacks: -4,
      texture: -18,
      clarity: -8,
      vibrance: 8,
      saturation: -6,
      hsl: skinHsl({
        red: { hue: 4, saturation: -16, luminance: 10 },
        orange: { hue: -4, saturation: -8, luminance: 18 },
      }),
    },
  },
  {
    id: 'face-golden-skin',
    name: 'Złota Skóra Glow',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#E6A15C',
    values: {
      temperature: 16,
      tint: 4,
      exposure: 0.14,
      contrast: 14,
      highlights: -22,
      shadows: 26,
      whites: 10,
      blacks: -10,
      texture: -10,
      clarity: 4,
      vibrance: 16,
      saturation: 2,
      vignette: -12,
      hsl: skinHsl({
        red: { hue: 6, saturation: -6, luminance: 6 },
        orange: { hue: 4, saturation: 10, luminance: 12 },
      }),
    },
  },
  {
    id: 'face-anti-redness',
    name: 'Redukcja Zaczerwienień',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#86EFAC',
    values: {
      temperature: 2,
      tint: -5,
      exposure: 0.12,
      contrast: 8,
      highlights: -18,
      shadows: 22,
      texture: -12,
      clarity: -4,
      vibrance: 10,
      saturation: -4,
      hsl: skinHsl({
        red: { hue: 12, saturation: -38, luminance: 14 },
        orange: { hue: 2, saturation: -4, luminance: 8 },
      }),
    },
  },
  {
    id: 'face-beauty-soft',
    name: 'Beauty Studio Soft',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#F9A8D4',
    values: {
      temperature: 6,
      tint: 6,
      exposure: 0.22,
      contrast: 10,
      highlights: -24,
      shadows: 34,
      whites: 14,
      blacks: -6,
      texture: -22,
      clarity: -10,
      vibrance: 14,
      saturation: -4,
      sharpening: 14,
      hsl: skinHsl({
        red: { hue: 2, saturation: -10, luminance: 8 },
        orange: { hue: -2, saturation: -4, luminance: 14 },
      }),
    },
  },
  {
    id: 'face-matte-skin',
    name: 'Matowa Cera (Anty-błysk)',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#D6B89C',
    values: {
      temperature: 4,
      tint: 2,
      exposure: 0.08,
      contrast: 12,
      highlights: -48,
      shadows: 22,
      whites: -12,
      blacks: -6,
      texture: -14,
      clarity: -6,
      vibrance: 10,
      saturation: -6,
      hsl: skinHsl({
        orange: { hue: 0, saturation: -8, luminance: 6 },
      }),
    },
  },
  {
    id: 'face-glamour-glow',
    name: 'Glamour Blask Twarzy',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#F472B6',
    values: {
      temperature: 10,
      tint: 6,
      exposure: 0.26,
      contrast: 18,
      highlights: -16,
      shadows: 28,
      whites: 18,
      blacks: -12,
      texture: -16,
      clarity: 6,
      vibrance: 18,
      saturation: 4,
      sharpening: 22,
      vignette: -14,
      hsl: skinHsl({
        red: { hue: -4, saturation: 10, luminance: 4 },
        orange: { hue: 0, saturation: 4, luminance: 16 },
      }),
    },
  },
  {
    id: 'face-peach-beauty',
    name: 'Brzoskwiniowa Cera',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#FDBA74',
    values: {
      temperature: 12,
      tint: 8,
      exposure: 0.25,
      contrast: -2,
      highlights: -20,
      shadows: 36,
      whites: 10,
      blacks: 4,
      texture: -18,
      clarity: -8,
      vibrance: 14,
      saturation: -2,
      hsl: skinHsl({
        red: { hue: 6, saturation: -8, luminance: 10 },
        orange: { hue: -6, saturation: 6, luminance: 18 },
      }),
    },
  },
  {
    id: 'face-business-clean',
    name: 'Biznes / LinkedIn Twarz',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#60A5FA',
    values: {
      temperature: 4,
      tint: 2,
      exposure: 0.16,
      contrast: 16,
      highlights: -22,
      shadows: 26,
      whites: 12,
      blacks: -10,
      texture: -6,
      clarity: 8,
      vibrance: 12,
      saturation: -4,
      sharpening: 18,
      hsl: skinHsl({
        red: { hue: 6, saturation: -14, luminance: 8 },
        orange: { hue: 0, saturation: -4, luminance: 10 },
      }),
    },
  },
  {
    id: 'face-daylight-natural',
    name: 'Naturalny Portret',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#E2A784',
    values: {
      temperature: 8,
      tint: 4,
      exposure: 0.2,
      contrast: 12,
      highlights: -18,
      shadows: 24,
      whites: 10,
      blacks: -8,
      clarity: 6,
      vibrance: 14,
      saturation: -4,
      vignette: -12,
      hsl: skinHsl({
        orange: { hue: 0, saturation: 2, luminance: 8 },
      }),
    },
  },
  {
    id: 'face-bw-sculpt',
    name: 'Portret B&W Rzeźbiarski',
    category: 'Twarz i Cera',
    group: 'face',
    accent: '#E2E8F0',
    values: {
      exposure: 0.1,
      contrast: 36,
      highlights: -18,
      shadows: 16,
      whites: 22,
      blacks: -24,
      texture: -4,
      clarity: 20,
      saturation: -100,
      vignette: -26,
      grain: 14,
      hsl: skinHsl({
        orange: { hue: 0, saturation: 0, luminance: 18 },
      }),
    },
  },
  // === PRESETY FILM / KOLOR / EDITORIAL ===
  {
    id: 'kodak-portra-skin',
    name: 'Film Portra 400',
    category: 'Film',
    group: 'film',
    accent: '#F59E0B',
    values: {
      temperature: 14,
      tint: 6,
      exposure: 0.14,
      contrast: 14,
      highlights: -28,
      shadows: 24,
      blacks: 8,
      clarity: -4,
      vibrance: 12,
      saturation: -8,
      grain: 18,
      vignette: -14,
      hsl: skinHsl({
        orange: { hue: 4, saturation: -4, luminance: 12 },
        green: { hue: -12, saturation: -20, luminance: -6 },
      }),
    },
  },
  {
    id: 'cinema-warm',
    name: 'Kinowy Warm',
    category: 'Film',
    group: 'film',
    accent: '#D97706',
    values: {
      temperature: 22,
      tint: 6,
      exposure: -0.05,
      contrast: 22,
      highlights: -32,
      shadows: 16,
      blacks: -18,
      dehaze: 10,
      vibrance: 12,
      saturation: -6,
      vignette: -26,
      grain: 16,
    },
  },
  {
    id: 'moody-matte',
    name: 'Moody Matte',
    category: 'Editorial',
    group: 'film',
    accent: '#475569',
    values: {
      temperature: -12,
      tint: 4,
      exposure: -0.15,
      contrast: 18,
      highlights: -35,
      shadows: -12,
      blacks: 18,
      clarity: 18,
      dehaze: 12,
      vibrance: -8,
      saturation: -22,
      vignette: -30,
      grain: 22,
    },
  },
  {
    id: 'editorial-bw',
    name: 'Editorial B&W',
    category: 'Monochrom',
    group: 'film',
    accent: '#CBD5E1',
    values: {
      contrast: 34,
      highlights: -15,
      shadows: 14,
      whites: 20,
      blacks: -22,
      clarity: 26,
      saturation: -100,
      vignette: -24,
      grain: 24,
    },
  },
  {
    id: 'golden-hour',
    name: 'Złota Godzina',
    category: 'Plener',
    group: 'film',
    accent: '#F59E0B',
    values: {
      temperature: 34,
      tint: 10,
      exposure: 0.12,
      contrast: 10,
      highlights: -26,
      shadows: 22,
      vibrance: 22,
      saturation: 8,
      vignette: -18,
    },
  },
  {
    id: 'cool-nordic',
    name: 'Nordycki Chłód',
    category: 'Editorial',
    group: 'film',
    accent: '#38BDF8',
    values: {
      temperature: -24,
      tint: -4,
      exposure: 0.08,
      contrast: 16,
      highlights: -22,
      shadows: 18,
      clarity: 12,
      vibrance: 10,
      saturation: -14,
    },
  },
  // === PRESETY SOCIAL MEDIA / REKLAMA ===
  {
    id: 'vivid-ads',
    name: 'Social Vivid Ads',
    category: 'Social Media',
    group: 'social',
    accent: '#3B82F6',
    values: {
      temperature: 6,
      exposure: 0.18,
      contrast: 24,
      highlights: -14,
      shadows: 28,
      whites: 16,
      clarity: 16,
      dehaze: 8,
      vibrance: 28,
      saturation: 12,
      sharpening: 25,
    },
  },
  {
    id: 'clean-commercial',
    name: 'Clean Commercial',
    category: 'Social Media',
    group: 'social',
    accent: '#2DD4BF',
    values: {
      temperature: 2,
      tint: 0,
      exposure: 0.22,
      contrast: 18,
      highlights: -20,
      shadows: 30,
      whites: 18,
      blacks: -8,
      clarity: 12,
      vibrance: 16,
      saturation: 4,
      sharpening: 24,
    },
  },
];

export interface RetouchPreset {
  id: string;
  name: string;
  values: Partial<FaceRetouchSettings>;
}

export const RETOUCH_PRESETS: RetouchPreset[] = [
  {
    id: 'reset',
    name: 'Brak',
    values: { ...DEFAULT_RETOUCH },
  },
  {
    id: 'natural',
    name: 'Naturalny',
    values: {
      enabled: true,
      smooth: 32,
      brighten: 14,
      evenTone: 20,
      darkCircles: 35,
      matte: 18,
      blemish: 28,
      eyeBrighten: 22,
      teethWhiten: 30,
      slimFace: 10,
      eyeEnlarge: 8,
      lipstick: 12,
      blush: 10,
    },
  },
  {
    id: 'studio-beauty',
    name: 'Studio Beauty',
    values: {
      enabled: true,
      smooth: 58,
      brighten: 26,
      evenTone: 38,
      darkCircles: 55,
      matte: 35,
      blemish: 48,
      slimFace: 22,
      vLine: 18,
      eyeEnlarge: 16,
      noseSlim: 14,
      eyeBrighten: 42,
      teethWhiten: 55,
      lipstick: 28,
      lipstickColor: '#C94B5C',
      blush: 24,
      contour: 22,
      brows: 20,
    },
  },
  {
    id: 'glamour-reels',
    name: 'Glamour Social',
    values: {
      enabled: true,
      smooth: 72,
      brighten: 32,
      evenTone: 45,
      darkCircles: 65,
      matte: 45,
      blemish: 55,
      slimFace: 32,
      vLine: 26,
      eyeEnlarge: 24,
      noseSlim: 22,
      lipPlump: 22,
      eyeBrighten: 55,
      teethWhiten: 68,
      lipstick: 42,
      lipstickColor: '#B8334E',
      blush: 32,
      contour: 34,
      brows: 30,
    },
  },
  {
    id: 'fresh-business',
    name: 'Biznes / LinkedIn',
    values: {
      enabled: true,
      smooth: 24,
      brighten: 10,
      evenTone: 18,
      darkCircles: 48,
      matte: 40,
      blemish: 35,
      eyeBrighten: 30,
      teethWhiten: 42,
      slimFace: 6,
      lipstick: 0,
      blush: 0,
      contour: 10,
    },
  },
];

export const STUDIO_SOLID_COLORS = [
  '#0F1115',
  '#1E222B',
  '#F8FAFC',
  '#EAE6DF',
  '#D6C7B2',
  '#1D4ED8',
  '#0F766E',
  '#BE123C',
  '#CA8A04',
  '#4F46E5',
  '#15803D',
  '#9333EA',
];

export const STUDIO_GRADIENTS: CustomGradient[] = [
  {
    id: 'grad-midnight',
    name: 'Midnight Cobalt',
    type: 'linear',
    angle: 135,
    stops: ['#0B1120', '#1E3A8A', '#2563EB'],
  },
  {
    id: 'grad-sunset-ads',
    name: 'Sunset Kampania',
    type: 'linear',
    angle: 120,
    stops: ['#F97316', '#E11D48'],
  },
  {
    id: 'grad-studio-grey',
    name: 'Studio Cyklora',
    type: 'radial',
    angle: 0,
    stops: ['#3F3F46', '#18181B'],
  },
  {
    id: 'grad-cream-lux',
    name: 'Warm Editorial',
    type: 'linear',
    angle: 160,
    stops: ['#F5F0E6', '#D6C4AE'],
  },
  {
    id: 'grad-emerald-dark',
    name: 'Głęboki Szmaragd',
    type: 'linear',
    angle: 140,
    stops: ['#052E16', '#0F766E'],
  },
  {
    id: 'grad-violet-neon',
    name: 'Reels Studio',
    type: 'linear',
    angle: 135,
    stops: ['#1E1B4B', '#6D28D9', '#DB2777'],
  },
];

export type TextFontCategory = 'sans' | 'display' | 'serif' | 'script' | 'system';

export interface TextFontOption {
  name: string;
  label: string;
  category: TextFontCategory;
  popular?: boolean;
  fallback: string;
}

export const TEXT_FONT_CATEGORIES: { id: 'all' | 'popular' | TextFontCategory; label: string }[] = [
  { id: 'all', label: 'Wszystkie' },
  { id: 'popular', label: 'Popularne' },
  { id: 'sans', label: 'Sans' },
  { id: 'display', label: 'Display' },
  { id: 'serif', label: 'Szeryf' },
  { id: 'script', label: 'Odręczne' },
  { id: 'system', label: 'System' },
];

export const TEXT_FONTS: TextFontOption[] = [
  // Najpopularniejsze (Social Media, Canva, Reklamy)
  { name: 'Poppins', label: 'Poppins', category: 'sans', popular: true, fallback: 'sans-serif' },
  { name: 'Gagalin', label: 'Gagalin', category: 'display', popular: true, fallback: '"Bangers", "Anton", sans-serif' },
  { name: 'Inter', label: 'Inter', category: 'sans', popular: true, fallback: 'sans-serif' },
  { name: 'Arial', label: 'Arial', category: 'system', popular: true, fallback: 'Helvetica, sans-serif' },
  { name: 'Montserrat', label: 'Montserrat', category: 'sans', popular: true, fallback: 'sans-serif' },
  { name: 'Bebas Neue', label: 'Bebas Neue', category: 'display', popular: true, fallback: 'Impact, sans-serif' },
  { name: 'Oswald', label: 'Oswald', category: 'display', popular: true, fallback: 'sans-serif' },
  { name: 'Anton', label: 'Anton', category: 'display', popular: true, fallback: 'Impact, sans-serif' },
  { name: 'Playfair Display', label: 'Playfair Display', category: 'serif', popular: true, fallback: 'Georgia, serif' },
  { name: 'Plus Jakarta Sans', label: 'Plus Jakarta Sans', category: 'sans', popular: true, fallback: 'sans-serif' },
  { name: 'Roboto', label: 'Roboto', category: 'sans', popular: true, fallback: 'Arial, sans-serif' },
  { name: 'Pacifico', label: 'Pacifico', category: 'script', popular: true, fallback: 'cursive' },

  // Sans-Serif (Nowoczesne & Czytelne)
  { name: 'Lato', label: 'Lato', category: 'sans', fallback: 'sans-serif' },
  { name: 'Open Sans', label: 'Open Sans', category: 'sans', fallback: 'sans-serif' },
  { name: 'Raleway', label: 'Raleway', category: 'sans', fallback: 'sans-serif' },
  { name: 'Nunito', label: 'Nunito', category: 'sans', fallback: 'sans-serif' },
  { name: 'Work Sans', label: 'Work Sans', category: 'sans', fallback: 'sans-serif' },
  { name: 'DM Sans', label: 'DM Sans', category: 'sans', fallback: 'sans-serif' },
  { name: 'Rubik', label: 'Rubik', category: 'sans', fallback: 'sans-serif' },
  { name: 'Manrope', label: 'Manrope', category: 'sans', fallback: 'sans-serif' },
  { name: 'Bricolage Grotesque', label: 'Bricolage Grotesque', category: 'sans', fallback: 'sans-serif' },

  // Display / Plakat / Komiks / YouTube
  { name: 'Archivo Black', label: 'Archivo Black', category: 'display', fallback: 'Impact, sans-serif' },
  { name: 'Bangers', label: 'Bangers (Komiks)', category: 'display', fallback: 'Impact, sans-serif' },
  { name: 'Syne', label: 'Syne', category: 'display', fallback: 'sans-serif' },
  { name: 'Righteous', label: 'Righteous', category: 'display', fallback: 'sans-serif' },
  { name: 'Titan One', label: 'Titan One', category: 'display', fallback: 'Impact, sans-serif' },
  { name: 'Abril Fatface', label: 'Abril Fatface', category: 'display', fallback: 'Georgia, serif' },
  { name: 'JetBrains Mono', label: 'JetBrains Mono', category: 'display', fallback: 'monospace' },

  // Szeryfowe / Editorial / Premium
  { name: 'Lora', label: 'Lora Editorial', category: 'serif', fallback: 'Georgia, serif' },
  { name: 'Merriweather', label: 'Merriweather', category: 'serif', fallback: 'Georgia, serif' },
  { name: 'Cinzel', label: 'Cinzel (Luksus)', category: 'serif', fallback: 'Georgia, serif' },
  { name: 'Cormorant Garamond', label: 'Cormorant Garamond', category: 'serif', fallback: 'Georgia, serif' },

  // Odręczne / Script / Kaligrafia
  { name: 'Dancing Script', label: 'Dancing Script', category: 'script', fallback: 'cursive' },
  { name: 'Caveat', label: 'Caveat (Odręczna)', category: 'script', fallback: 'cursive' },
  { name: 'Permanent Marker', label: 'Permanent Marker', category: 'script', fallback: 'cursive' },
  { name: 'Lobster', label: 'Lobster', category: 'script', fallback: 'cursive' },
  { name: 'Great Vibes', label: 'Great Vibes', category: 'script', fallback: 'cursive' },

  // Systemowe Windows / Klasyczne
  { name: 'Arial Black', label: 'Arial Black', category: 'system', fallback: 'Arial, sans-serif' },
  { name: 'Impact', label: 'Impact', category: 'system', fallback: 'Arial Black, sans-serif' },
  { name: 'Verdana', label: 'Verdana', category: 'system', fallback: 'Geneva, sans-serif' },
  { name: 'Georgia', label: 'Georgia', category: 'system', fallback: 'serif' },
  { name: 'Trebuchet MS', label: 'Trebuchet MS', category: 'system', fallback: 'sans-serif' },
  { name: 'Times New Roman', label: 'Times New Roman', category: 'system', fallback: 'Times, serif' },
  { name: 'Comic Sans MS', label: 'Comic Sans MS', category: 'system', fallback: 'cursive' },
];

export function getCanvasFontFamily(fontFamily: string): string {
  const match = TEXT_FONTS.find((f) => f.name.toLowerCase() === fontFamily.toLowerCase());
  const fallback = match?.fallback || 'sans-serif';
  return `"${fontFamily}", ${fallback}`;
}

export const BUILTIN_TEXT_TEMPLATES: TextTemplate[] = [
  {
    id: 'tpl-gagalin-wow',
    name: 'Canva Komiks (Gagalin)',
    previewText: 'MEGA HIT!',
    style: {
      text: 'MEGA HIT!',
      fontFamily: 'Gagalin',
      fontSize: 92,
      fontWeight: 400,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 2,
      lineHeight: 1.05,
      color: '#FDE047',
      useGradient: false,
      gradientFrom: '#FDE047',
      gradientTo: '#FB923C',
      strokeWidth: 7,
      strokeColor: '#111827',
      shadowBlur: 16,
      shadowColor: 'rgba(0,0,0,0.8)',
      shadowOffsetX: 4,
      shadowOffsetY: 6,
      bgEnabled: false,
      bgColor: '#000000',
      bgPaddingX: 20,
      bgPaddingY: 10,
      bgRadius: 10,
    },
  },
  {
    id: 'tpl-poppins-modern',
    name: 'Modern Ads (Poppins)',
    previewText: 'NOWA KOLEKCJA',
    style: {
      text: 'NOWA KOLEKCJA',
      fontFamily: 'Poppins',
      fontSize: 66,
      fontWeight: 800,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 1.5,
      lineHeight: 1.1,
      color: '#FFFFFF',
      useGradient: false,
      gradientFrom: '#FFFFFF',
      gradientTo: '#E2E8F0',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 14,
      shadowColor: 'rgba(0,0,0,0.45)',
      shadowOffsetX: 0,
      shadowOffsetY: 4,
      bgEnabled: true,
      bgColor: '#2563EB',
      bgPaddingX: 28,
      bgPaddingY: 14,
      bgRadius: 14,
    },
  },
  {
    id: 'tpl-yt-impact',
    name: 'YouTube Impact',
    previewText: 'NOWY ODCINEK',
    style: {
      text: 'NOWY ODCINEK',
      fontFamily: 'Bebas Neue',
      fontSize: 96,
      fontWeight: 700,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 3,
      lineHeight: 1.05,
      color: '#FACC15',
      useGradient: false,
      gradientFrom: '#FDE047',
      gradientTo: '#F97316',
      strokeWidth: 6,
      strokeColor: '#09090B',
      shadowBlur: 18,
      shadowColor: 'rgba(0,0,0,0.85)',
      shadowOffsetX: 0,
      shadowOffsetY: 8,
      bgEnabled: false,
      bgColor: '#000000',
      bgPaddingX: 20,
      bgPaddingY: 10,
      bgRadius: 8,
    },
  },
  {
    id: 'tpl-fb-promo',
    name: 'FB Ads Promo -40%',
    previewText: 'OFERTA -40%',
    style: {
      text: 'OFERTA -40%',
      fontFamily: 'Montserrat',
      fontSize: 64,
      fontWeight: 900,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 1,
      lineHeight: 1.1,
      color: '#FFFFFF',
      useGradient: false,
      gradientFrom: '#FFFFFF',
      gradientTo: '#E2E8F0',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 12,
      shadowColor: 'rgba(0,0,0,0.35)',
      shadowOffsetX: 0,
      shadowOffsetY: 4,
      bgEnabled: true,
      bgColor: '#E11D48',
      bgPaddingX: 28,
      bgPaddingY: 14,
      bgRadius: 12,
    },
  },
  {
    id: 'tpl-editorial-serif',
    name: 'Editorial Vogue',
    previewText: 'Jesienna Kolekcja',
    style: {
      text: 'Jesienna Kolekcja',
      fontFamily: 'Playfair Display',
      fontSize: 72,
      fontWeight: 800,
      italic: true,
      underline: false,
      uppercase: false,
      align: 'center',
      letterSpacing: 0,
      lineHeight: 1.15,
      color: '#FAF8F5',
      useGradient: false,
      gradientFrom: '#FFFFFF',
      gradientTo: '#E7E5E4',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 20,
      shadowColor: 'rgba(0,0,0,0.55)',
      shadowOffsetX: 0,
      shadowOffsetY: 4,
      bgEnabled: false,
      bgColor: '#000000',
      bgPaddingX: 16,
      bgPaddingY: 8,
      bgRadius: 4,
    },
  },
  {
    id: 'tpl-reels-caption',
    name: 'Reels / TikTok Napis',
    previewText: 'Zobacz ten trik!',
    style: {
      text: 'Zobacz ten trik!',
      fontFamily: 'Plus Jakarta Sans',
      fontSize: 54,
      fontWeight: 800,
      italic: false,
      underline: false,
      uppercase: false,
      align: 'center',
      letterSpacing: -0.5,
      lineHeight: 1.2,
      color: '#111827',
      useGradient: false,
      gradientFrom: '#111827',
      gradientTo: '#111827',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 0,
      shadowColor: 'rgba(0,0,0,0)',
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      bgEnabled: true,
      bgColor: '#FFFFFF',
      bgPaddingX: 24,
      bgPaddingY: 12,
      bgRadius: 14,
    },
  },
  {
    id: 'tpl-gradient-hero',
    name: 'Gradient Premium',
    previewText: 'NOWA ERA',
    style: {
      text: 'NOWA ERA',
      fontFamily: 'Bricolage Grotesque',
      fontSize: 82,
      fontWeight: 800,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 2,
      lineHeight: 1.05,
      color: '#FFFFFF',
      useGradient: true,
      gradientFrom: '#60A5FA',
      gradientTo: '#F472B6',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 22,
      shadowColor: 'rgba(0,0,0,0.65)',
      shadowOffsetX: 0,
      shadowOffsetY: 8,
      bgEnabled: false,
      bgColor: '#000000',
      bgPaddingX: 16,
      bgPaddingY: 8,
      bgRadius: 8,
    },
  },
  {
    id: 'tpl-minimal-sub',
    name: 'Minimalistyczny Podpis',
    previewText: 'Warszawa · 2026',
    style: {
      text: 'Warszawa · 2026',
      fontFamily: 'JetBrains Mono',
      fontSize: 32,
      fontWeight: 500,
      italic: false,
      underline: false,
      uppercase: true,
      align: 'center',
      letterSpacing: 5,
      lineHeight: 1.3,
      color: '#F4F4F5',
      useGradient: false,
      gradientFrom: '#FFFFFF',
      gradientTo: '#FFFFFF',
      strokeWidth: 0,
      strokeColor: '#000000',
      shadowBlur: 8,
      shadowColor: 'rgba(0,0,0,0.5)',
      shadowOffsetX: 0,
      shadowOffsetY: 2,
      bgEnabled: true,
      bgColor: 'rgba(18,18,22,0.72)',
      bgPaddingX: 20,
      bgPaddingY: 10,
      bgRadius: 6,
    },
  },
];

export interface CanvaElementCatalogItem {
  id: string;
  name: string;
  category: 'shapes' | 'arrows' | 'bubbles' | 'social';
  shape: ElementShapeKind;
  defaultFill: string;
  defaultStroke: string;
  defaultStrokeWidth: number;
  defaultWidth: number;
  defaultHeight: number;
  defaultLabel?: string;
  defaultLabelColor?: string;
}

export const CANVA_ELEMENTS: CanvaElementCatalogItem[] = [
  // Kształty
  { id: 'el-rect', name: 'Prostokąt', category: 'shapes', shape: 'rect', defaultFill: '#3B82F6', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 260, defaultHeight: 160 },
  { id: 'el-rounded', name: 'Zaokrąglony blok', category: 'shapes', shape: 'rounded-rect', defaultFill: '#18181B', defaultStroke: '#3B82F6', defaultStrokeWidth: 4, defaultWidth: 280, defaultHeight: 160 },
  { id: 'el-circle', name: 'Koło', category: 'shapes', shape: 'circle', defaultFill: '#F59E0B', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 200, defaultHeight: 200 },
  { id: 'el-triangle', name: 'Trójkąt', category: 'shapes', shape: 'triangle', defaultFill: '#10B981', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 200, defaultHeight: 180 },
  { id: 'el-star', name: 'Gwiazda', category: 'shapes', shape: 'star', defaultFill: '#FACC15', defaultStroke: '#18181B', defaultStrokeWidth: 3, defaultWidth: 180, defaultHeight: 180 },
  { id: 'el-hexagon', name: 'Sześciokąt', category: 'shapes', shape: 'hexagon', defaultFill: '#6366F1', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 200, defaultHeight: 180 },
  { id: 'el-pill', name: 'Kapsuła / Etykieta', category: 'shapes', shape: 'pill', defaultFill: '#E11D48', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 260, defaultHeight: 84, defaultLabel: 'NOWOŚĆ', defaultLabelColor: '#FFFFFF' },
  { id: 'el-line', name: 'Linia ozdobna', category: 'shapes', shape: 'line', defaultFill: '#FFFFFF', defaultStroke: '#FFFFFF', defaultStrokeWidth: 6, defaultWidth: 320, defaultHeight: 24 },
  { id: 'el-frame', name: 'Ramka narożna', category: 'shapes', shape: 'frame-corner', defaultFill: 'transparent', defaultStroke: '#FFFFFF', defaultStrokeWidth: 6, defaultWidth: 320, defaultHeight: 220 },

  // Strzałki
  { id: 'el-arrow-r', name: 'Strzałka prosta', category: 'arrows', shape: 'arrow-right', defaultFill: '#FACC15', defaultStroke: '#111827', defaultStrokeWidth: 3, defaultWidth: 240, defaultHeight: 90 },
  { id: 'el-arrow-thick', name: 'Gruba strzałka CTA', category: 'arrows', shape: 'arrow-thick', defaultFill: '#E11D48', defaultStroke: '#FFFFFF', defaultStrokeWidth: 4, defaultWidth: 250, defaultHeight: 120 },
  { id: 'el-arrow-curved', name: 'Strzałka łukowa', category: 'arrows', shape: 'arrow-curved', defaultFill: 'transparent', defaultStroke: '#FACC15', defaultStrokeWidth: 10, defaultWidth: 240, defaultHeight: 150 },
  { id: 'el-arrow-hand', name: 'Strzałka odręczna', category: 'arrows', shape: 'arrow-handdrawn', defaultFill: 'transparent', defaultStroke: '#FFFFFF', defaultStrokeWidth: 8, defaultWidth: 230, defaultHeight: 140 },
  { id: 'el-arrow-double', name: 'Strzałka podwójna', category: 'arrows', shape: 'arrow-double', defaultFill: '#38BDF8', defaultStroke: '#0F172A', defaultStrokeWidth: 3, defaultWidth: 280, defaultHeight: 90 },
  { id: 'el-arrow-pointer', name: 'Wskaźnik / Chevron', category: 'arrows', shape: 'arrow-pointer', defaultFill: '#22C55E', defaultStroke: '#FFFFFF', defaultStrokeWidth: 3, defaultWidth: 220, defaultHeight: 100 },

  // Dymki i bańki do tekstów
  { id: 'el-bubble-speech', name: 'Dymek mowy', category: 'bubbles', shape: 'bubble-speech', defaultFill: '#FFFFFF', defaultStroke: '#111827', defaultStrokeWidth: 4, defaultWidth: 300, defaultHeight: 190, defaultLabel: 'Sprawdź to!', defaultLabelColor: '#111827' },
  { id: 'el-bubble-round', name: 'Bańka zaokrąglona', category: 'bubbles', shape: 'bubble-rounded', defaultFill: '#3B82F6', defaultStroke: '#FFFFFF', defaultStrokeWidth: 4, defaultWidth: 300, defaultHeight: 170, defaultLabel: 'Hej! 👋', defaultLabelColor: '#FFFFFF' },
  { id: 'el-bubble-thought', name: 'Chmurka myśli', category: 'bubbles', shape: 'bubble-thought', defaultFill: '#FFFFFF', defaultStroke: '#18181B', defaultStrokeWidth: 4, defaultWidth: 310, defaultHeight: 200, defaultLabel: 'Pomysł...', defaultLabelColor: '#18181B' },
  { id: 'el-bubble-shout', name: 'Dymek WOW (Komiks)', category: 'bubbles', shape: 'bubble-shout', defaultFill: '#FACC15', defaultStroke: '#111827', defaultStrokeWidth: 5, defaultWidth: 270, defaultHeight: 210, defaultLabel: 'HIT!', defaultLabelColor: '#111827' },
  { id: 'el-bubble-chat', name: 'Bańka czatu', category: 'bubbles', shape: 'bubble-chat', defaultFill: '#10B981', defaultStroke: '#FFFFFF', defaultStrokeWidth: 0, defaultWidth: 300, defaultHeight: 110, defaultLabel: 'Napisz do nas', defaultLabelColor: '#FFFFFF' },
  { id: 'el-badge-starburst', name: 'Naklejka Promo', category: 'bubbles', shape: 'badge-starburst', defaultFill: '#E11D48', defaultStroke: '#FFFFFF', defaultStrokeWidth: 4, defaultWidth: 200, defaultHeight: 200, defaultLabel: '-50%', defaultLabelColor: '#FFFFFF' },
  { id: 'el-ribbon', name: 'Wstążka tytułowa', category: 'bubbles', shape: 'ribbon-banner', defaultFill: '#1D4ED8', defaultStroke: '#FFFFFF', defaultStrokeWidth: 3, defaultWidth: 340, defaultHeight: 96, defaultLabel: 'BESTSELLER', defaultLabelColor: '#FFFFFF' },
  { id: 'el-tag-price', name: 'Metka cenowa', category: 'bubbles', shape: 'tag-price', defaultFill: '#F97316', defaultStroke: '#FFFFFF', defaultStrokeWidth: 3, defaultWidth: 240, defaultHeight: 110, defaultLabel: '99 PLN', defaultLabelColor: '#FFFFFF' },

  // Akcenty Social Media & FB Ads
  { id: 'el-cta-btn', name: 'Przycisk CTA', category: 'social', shape: 'cta-button', defaultFill: '#2563EB', defaultStroke: '#FFFFFF', defaultStrokeWidth: 2, defaultWidth: 310, defaultHeight: 84, defaultLabel: 'KUP TERAZ →', defaultLabelColor: '#FFFFFF' },
  { id: 'el-stars', name: 'Ocena 5 gwiazdek', category: 'social', shape: 'rating-stars', defaultFill: '#FACC15', defaultStroke: '#18181B', defaultStrokeWidth: 2, defaultWidth: 270, defaultHeight: 62 },
  { id: 'el-brush', name: 'Podkreślenie pędzlem', category: 'social', shape: 'brush-underline', defaultFill: '#FACC15', defaultStroke: 'transparent', defaultStrokeWidth: 0, defaultWidth: 320, defaultHeight: 42 },
  { id: 'el-check', name: 'Znak Zweryfikowano', category: 'social', shape: 'check-badge', defaultFill: '#16A34A', defaultStroke: '#FFFFFF', defaultStrokeWidth: 4, defaultWidth: 120, defaultHeight: 120 },
  { id: 'el-rec', name: 'Kadr Kamery REC', category: 'social', shape: 'rec-frame', defaultFill: 'transparent', defaultStroke: '#EF4444', defaultStrokeWidth: 4, defaultWidth: 360, defaultHeight: 240 },
];

export interface StudioLightPreset {
  id:
    | 'soft-window'
    | 'portrait-key'
    | 'contour-rim'
    | 'warm-glow'
    | 'studio-backlight'
    | 'dual-backlight';
  name: string;
  description: string;
  requiresMask?: boolean;
  buildLights: (landmarks?: FaceLandmarks) => StudioLight[];
}

export function createDefaultStudioLight(
  index: number,
  type: StudioLightType = 'spot',
  landmarks?: FaceLandmarks
): StudioLight {
  const id = `light-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (type === 'directional') {
    return {
      id,
      name: `Światło kierunkowe ${index + 1}`,
      type: 'directional',
      enabled: true,
      x: 0.16,
      y: 0.36,
      intensity: 62,
      temperature: 12,
      color: '#FFF4E0',
      useCustomColor: false,
      size: 62,
      softness: 78,
      angle: 14,
    };
  }
  if (type === 'rim') {
    return {
      id,
      name: `Światło konturowe ${index + 1}`,
      type: 'rim',
      enabled: true,
      x: 0.78,
      y: 0.28,
      intensity: 68,
      temperature: -12,
      color: '#BAE6FD',
      useCustomColor: false,
      size: 55,
      softness: 72,
      angle: 205,
    };
  }
  if (type === 'backlight') {
    const fx = landmarks?.detected ? Math.max(0.15, Math.min(0.85, landmarks.faceCenterX)) : 0.5;
    const fy = landmarks?.detected
      ? Math.max(0.15, Math.min(0.85, landmarks.faceCenterY - 0.02))
      : 0.36;
    return {
      id,
      name: `Światło z tyłu ${index + 1}`,
      type: 'backlight',
      enabled: true,
      x: fx,
      y: fy,
      intensity: 74,
      temperature: 26,
      color: '#FDE68A',
      useCustomColor: false,
      size: 64,
      softness: 84,
      angle: 0,
    };
  }
  const fx = landmarks?.detected ? Math.max(0.15, Math.min(0.85, landmarks.faceCenterX)) : 0.5;
  const fy = landmarks?.detected ? Math.max(0.15, Math.min(0.85, landmarks.faceCenterY - 0.04)) : 0.38;
  return {
    id,
    name: `Światło punktowe ${index + 1}`,
    type: 'spot',
    enabled: true,
    x: index === 0 ? fx : index === 1 ? 0.24 : 0.76,
    y: index === 0 ? fy : 0.32,
    intensity: 58,
    temperature: 10,
    color: '#FFE8C8',
    useCustomColor: false,
    size: 46,
    softness: 76,
    angle: 25,
  };
}

export const STUDIO_LIGHT_PRESETS: StudioLightPreset[] = [
  {
    id: 'soft-window',
    name: 'Miękkie okno',
    description: 'Naturalne światło boczne z miękkim przejściem',
    buildLights: () => [
      {
        id: `light-win-${Date.now().toString(36)}`,
        name: 'Miękkie okno (boczne)',
        type: 'directional',
        enabled: true,
        x: 0.12,
        y: 0.36,
        intensity: 64,
        temperature: 8,
        color: '#F8FAFC',
        useCustomColor: false,
        size: 72,
        softness: 86,
        angle: 12,
      },
    ],
  },
  {
    id: 'portrait-key',
    name: 'Światło portretowe',
    description: 'Delikatne, naturalne rozjaśnienie twarzy',
    buildLights: (landmarks) => {
      const fx = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterX)) : 0.5;
      const fy = landmarks?.detected ? Math.max(0.16, Math.min(0.82, landmarks.faceCenterY - 0.03)) : 0.38;
      return [
        {
          id: `light-port-${Date.now().toString(36)}`,
          name: 'Światło portretowe',
          type: 'spot',
          enabled: true,
          x: fx,
          y: fy,
          intensity: 54,
          temperature: 12,
          color: '#FFF3E0',
          useCustomColor: false,
          size: 48,
          softness: 84,
          angle: 0,
        },
      ];
    },
  },
  {
    id: 'contour-rim',
    name: 'Kontur',
    description: 'Subtelne oddzielenie sylwetki i włosów od tła',
    requiresMask: true,
    buildLights: () => [
      {
        id: `light-rim-${Date.now().toString(36)}`,
        name: 'Kontur sylwetki',
        type: 'rim',
        enabled: true,
        x: 0.82,
        y: 0.24,
        intensity: 72,
        temperature: -18,
        color: '#93C5FD',
        useCustomColor: false,
        size: 62,
        softness: 74,
        angle: 210,
      },
    ],
  },
  {
    id: 'warm-glow',
    name: 'Ciepły blask',
    description: 'Miękkie, złociste oświetlenie studyjne',
    buildLights: (landmarks) => {
      const fx = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterX - 0.08)) : 0.38;
      const fy = landmarks?.detected ? Math.max(0.16, Math.min(0.82, landmarks.faceCenterY - 0.06)) : 0.34;
      return [
        {
          id: `light-warm-${Date.now().toString(36)}`,
          name: 'Ciepły blask',
          type: 'spot',
          enabled: true,
          x: fx,
          y: fy,
          intensity: 62,
          temperature: 68,
          color: '#FDBA74',
          useCustomColor: true,
          size: 60,
          softness: 88,
          angle: 20,
        },
      ];
    },
  },
  {
    id: 'studio-backlight',
    name: 'Światło z tyłu',
    description: 'Miękka poświata studyjna za sylwetką i włosami',
    buildLights: (landmarks) => {
      const fx = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterX)) : 0.5;
      const fy = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterY - 0.02)) : 0.36;
      return [
        {
          id: `light-back-${Date.now().toString(36)}`,
          name: 'Światło z tyłu',
          type: 'backlight',
          enabled: true,
          x: fx,
          y: fy,
          intensity: 78,
          temperature: 28,
          color: '#FDE68A',
          useCustomColor: false,
          size: 68,
          softness: 86,
          angle: 0,
        },
      ];
    },
  },
  {
    id: 'dual-backlight',
    name: 'Z tyłu + Kontur',
    description: 'Efekt głębi z tylną poświatą i podświetleniem krawędzi',
    requiresMask: true,
    buildLights: (landmarks) => {
      const fx = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterX)) : 0.5;
      const fy = landmarks?.detected ? Math.max(0.18, Math.min(0.82, landmarks.faceCenterY - 0.02)) : 0.36;
      return [
        {
          id: `light-back2-${Date.now().toString(36)}`,
          name: 'Poświata z tyłu',
          type: 'backlight',
          enabled: true,
          x: fx,
          y: fy,
          intensity: 76,
          temperature: -22,
          color: '#93C5FD',
          useCustomColor: false,
          size: 72,
          softness: 88,
          angle: 0,
        },
        {
          id: `light-rim2-${Date.now().toString(36)}`,
          name: 'Kontur krawędzi',
          type: 'rim',
          enabled: true,
          x: Math.min(0.86, fx + 0.24),
          y: Math.max(0.16, fy - 0.08),
          intensity: 64,
          temperature: 34,
          color: '#FDBA74',
          useCustomColor: false,
          size: 54,
          softness: 74,
          angle: 205,
        },
      ];
    },
  },
];

