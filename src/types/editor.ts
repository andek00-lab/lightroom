export type LeftModuleId =
  | 'import'
  | 'create-ai'
  | 'andy-ai'
  | 'presets'
  | 'restoration'
  | 'batch'
  | 'templates'
  | 'background'
  | 'text'
  | 'elements'
  | 'brand-kit'
  | 'settings';
export type RightTabId = 'develop' | 'retouch' | 'layers';
export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'soft-light';

export interface ToneCurvePoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface HslChannel {
  hue: number;        // -100..100
  saturation: number; // -100..100
  luminance: number;  // -100..100
}

export type AdjustmentMaskSource =
  | 'auto-sky'
  | 'auto-subject'
  | 'auto-face'
  | 'auto-background'
  | 'linear'
  | 'radial'
  | 'brush';

export interface AdjustmentMaskValues {
  exposure: number;    // -2..2
  contrast: number;    // -100..100
  temperature: number; // -100..100
  tint: number;        // -100..100
  saturation: number;  // -100..100
  vibrance: number;    // -100..100
  hueShift: number;    // -180..180
  sharpness: number;   // 0..100
  clarity: number;     // -100..100
}

export interface AdjustmentMask {
  id: string;
  name: string;
  enabled: boolean;
  inverted: boolean;
  showOverlay?: boolean;
  opacity: number; // 0..100
  feather: number; // 0..100
  source: AdjustmentMaskSource;
  linear?: { startX: number; startY: number; endX: number; endY: number };
  radial?: { centerX: number; centerY: number; radiusX: number; radiusY: number };
  brushDataUrl?: string; // grayscale alpha mask PNG (independent from transparency maskSrc)
  autoDataUrl?: string;  // cached generated grayscale mask PNG for auto-sky/subject/face/bg
  adjustments: AdjustmentMaskValues;
}

export interface AdjustmentBrushSettings {
  active: boolean;
  maskId: string | null;
  mode: 'paint' | 'erase';
  size: number;
  hardness: number;
  opacity: number;
  showOverlay: boolean;
}

export interface LightroomSettings {
  // White Balance
  temperature: number; // -100..100
  tint: number;        // -100..100
  // Tone
  exposure: number;    // -3..3
  contrast: number;    // -100..100
  highlights: number;  // -100..100
  shadows: number;     // -100..100
  whites: number;      // -100..100
  blacks: number;      // -100..100
  // Presence
  texture: number;     // -100..100
  clarity: number;     // -100..100
  dehaze: number;      // -100..100
  vibrance: number;    // -100..100
  saturation: number;  // -100..100
  // Kolorystyka / Czarno-białe
  desaturation: number;   // 0..100
  blackAndWhite: boolean; // filtr czarno-biały
  // Tone Curve (RGB + individual channels)
  curveRgb: ToneCurvePoint[];
  curveR: ToneCurvePoint[];
  curveG: ToneCurvePoint[];
  curveB: ToneCurvePoint[];
  // HSL Color Mixer
  hsl: {
    red: HslChannel;
    orange: HslChannel;
    yellow: HslChannel;
    green: HslChannel;
    blue: HslChannel;
    purple: HslChannel;
  };
  // Detail & Effects
  sharpening: number;  // 0..100
  noiseReduction: number; // 0..100
  denoiseMode?: 'standard' | 'ai';
  denoiseAmount?: number; // 0..100
  vignette: number;    // -100..100
  grain: number;       // 0..100
  // Studio Relight (up to 3 non-destructive virtual lights)
  studioLights?: StudioLight[];
  // Localized Adjustment Masks (independent from layer transparency masks)
  adjustmentMasks?: AdjustmentMask[];
}

export type StudioLightType = 'spot' | 'directional' | 'rim' | 'backlight';

export interface StudioLight {
  id: string;
  name: string;
  type: StudioLightType;
  enabled: boolean;
  x: number;           // normalized [0..1]
  y: number;           // normalized [0..1]
  intensity: number;   // 0..100
  temperature: number; // -100 (cool) .. 0 (neutral) .. 100 (warm)
  color: string;       // optional hex tint
  useCustomColor: boolean;
  size: number;        // 10..100
  softness: number;    // 0..100
  angle: number;       // 0..360 degrees
}

export type DenoiseMode = 'standard' | 'ai';

export interface FaceMeshPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface FaceMeshContours {
  jawline: FaceMeshPoint[];
  leftBrow: FaceMeshPoint[];
  rightBrow: FaceMeshPoint[];
  nose: FaceMeshPoint[];
  leftEye: FaceMeshPoint[];
  rightEye: FaceMeshPoint[];
  outerLip: FaceMeshPoint[];
  innerLip: FaceMeshPoint[];
  forehead: FaceMeshPoint[];
}

export interface FaceMeshPerson {
  id: string;
  label: string;
  enabled: boolean;
  score: number;
  box: { x: number; y: number; width: number; height: number };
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
  rollAngle: number;
  densePoints: FaceMeshPoint[];
  contours: FaceMeshContours;
  retouchOverrides?: Partial<FaceRetouchSettings>;
}

export type FaceMaskPreviewLayer = 'none' | 'skin' | 'lips' | 'eyes' | 'hair';

export interface FaceLandmarks {
  detected: boolean;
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
  faces?: FaceMeshPerson[];
  activeFaceId?: string | 'all';
  showMesh?: boolean;
  maskPreviewLayer?: FaceMaskPreviewLayer;
}

export interface FaceRetouchSettings {
  enabled: boolean;
  // CapCut Skin
  smooth: number;        // 0..100 Wygładzanie skóry
  brighten: number;      // 0..100 Rozjaśnienie skóry
  evenTone: number;      // 0..100 Wyrównanie kolorytu
  darkCircles: number;   // 0..100 Redukcja cieni pod oczami
  matte: number;         // 0..100 Matowienie strefy T
  blemish: number;       // 0..100 Redukcja zaczerwienień / niedoskonałości
  // CapCut Reshape
  slimFace: number;      // 0..100 Wyszczuplanie twarzy
  vLine: number;         // 0..100 Wyszczuplanie podbródka V-Line
  eyeEnlarge: number;    // 0..100 Powiększanie oczu
  noseSlim: number;      // 0..100 Wyszczuplanie nosa
  lipPlump: number;      // 0..100 Pełniejsze usta
  // Eyes & Smile & Hair
  eyeBrighten: number;   // 0..100 Rozjaśnienie i ostrość oczu
  teethWhiten: number;   // 0..100 Wybielanie zębów
  hairShine?: number;    // 0..100 Blask i głębia włosów (maska włosów)
  // CapCut Makeup
  lipstick: number;      // 0..100 Pomadka
  lipstickColor: string;
  blush: number;         // 0..100 Róż na policzkach
  blushColor: string;
  contour: number;       // 0..100 Konturowanie
  brows: number;         // 0..100 Podkreślenie brwi
}

export interface CustomGradient {
  id: string;
  name: string;
  type: 'linear' | 'radial';
  angle: number;
  stops: [string, string] | [string, string, string];
}

export interface BackgroundSettings {
  mode: 'photo' | 'solid' | 'gradient' | 'image' | 'transparent';
  visible?: boolean;
  solidColor: string;
  gradientType: 'linear' | 'radial';
  gradientAngle: number;
  gradientStops: string[]; // 2 or 3 hex colors
  imageSrc?: string;
  imageName?: string;
  subjectOutlineWidth: number; // 0..24
  subjectOutlineColor: string;
  subjectShadowBlur: number;   // 0..60
  subjectShadowOpacity: number; // 0..100
  subjectShadowOffsetY: number; // -30..40
  maskFeather: number;         // 0..10
  maskContrast: number;        // -50..50
}

export interface CanvasTemplate {
  id: string;
  name: string;
  category: 'social' | 'ads' | 'original';
  ratioLabel: string;
  width: number;
  height: number;
  description: string;
  safeZone?: 'reels' | 'fb-ads' | 'youtube';
}

export interface BaseLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0..100
  blendMode: BlendMode;
  x: number;      // center X in canvas px
  y: number;      // center Y in canvas px
  width: number;  // px
  height: number; // px
  rotation: number; // degrees
  groupId?: string;
}

export interface PhotoLayer extends BaseLayer {
  type: 'photo';
  role: 'main' | 'subject-cutout' | 'extracted-bg' | 'extracted-object' | 'overlay';
  imageSrc: string;
  cutoutSrc?: string; // if background was removed on main layer
  useCutout?: boolean;
  maskSrc?: string;      // PNG alpha mask data URL (opaque = visible, transparent = hidden)
  maskEnabled?: boolean; // toggle mask visibility without deleting it
  applyDevelop?: boolean;
  applyRetouch?: boolean;
  cropBox?: { x: number; y: number; w: number; h: number }; // normalized source crop
}

export interface MaskBrushSettings {
  active: boolean;
  layerId: string | null;
  mode: 'hide' | 'reveal';
  size: number;
  hardness: number;
  opacity: number;
  showOverlay: boolean;
}

export interface TextLayer extends BaseLayer {
  type: 'text';
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  underline: boolean;
  uppercase: boolean;
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  color: string;
  useGradient: boolean;
  gradientFrom: string;
  gradientTo: string;
  strokeWidth: number;
  strokeColor: string;
  shadowBlur: number;
  shadowColor: string;
  shadowOffsetX: number;
  shadowOffsetY: number;
  bgEnabled: boolean;
  bgColor: string;
  bgPaddingX: number;
  bgPaddingY: number;
  bgRadius: number;
}

export type ElementShapeKind =
  | 'rect'
  | 'rounded-rect'
  | 'polygon'
  | 'circle'
  | 'ellipse'
  | 'triangle'
  | 'star'
  | 'hexagon'
  | 'pill'
  | 'line'
  | 'frame-corner'
  | 'arrow-right'
  | 'arrow-thick'
  | 'arrow-curved'
  | 'arrow-double'
  | 'arrow-handdrawn'
  | 'arrow-pointer'
  | 'bubble-speech'
  | 'bubble-rounded'
  | 'bubble-thought'
  | 'bubble-shout'
  | 'bubble-chat'
  | 'badge-starburst'
  | 'ribbon-banner'
  | 'tag-price'
  | 'brush-underline'
  | 'rating-stars'
  | 'cta-button'
  | 'check-badge'
  | 'rec-frame';

export interface ElementLayer extends BaseLayer {
  type: 'element';
  shape: ElementShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
  cornerRadius: number;
  polygonSides?: number;
  starPoints?: number;
  starInnerRatio?: number;
  flipX: boolean;
  flipY: boolean;
  shadowBlur: number;
  shadowColor: string;
  labelText?: string;
  labelColor?: string;
  labelFontSize?: number;
}

export type EditorLayer = PhotoLayer | TextLayer | ElementLayer;

export interface LayerGroup {
  id: string;
  name: string;
  collapsed: boolean;
  visible: boolean;
  locked: boolean;
}

export interface CanvasGuide {
  id: string;
  orientation: 'horizontal' | 'vertical';
  position: number; // normalized 0..1
}

export interface BrandLogoItem {
  id: string;
  name: string;
  src: string;
}

export interface BrandKitData {
  brandName: string;
  logos: BrandLogoItem[];
  colors: string[];
  headingFont: string;
  bodyFont: string;
}

export interface CustomCompositionTemplate {
  id: string;
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  ratioLabel: string;
  background: BackgroundSettings;
  overlayLayers: EditorLayer[];
  createdAt: number;
}

export interface ColorHintPin {
  id: string;
  x: number; // 0..1 normalized on photo
  y: number; // 0..1 normalized on photo
  color: string;
  radius: number; // 0.05..0.5
}

export type RestorationToolMode =
  | 'scratch'
  | 'object-remove'
  | 'sharpen'
  | 'colorize'
  | 'upscale';

export interface TextTemplate {
  id: string;
  name: string;
  isCustom?: boolean;
  previewText: string;
  style: Omit<TextLayer, 'id' | 'name' | 'type' | 'visible' | 'locked' | 'opacity' | 'blendMode' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'groupId'>;
}

export interface SamplePhoto {
  id: string;
  name: string;
  src: string;
  category: string;
  cameraMeta: string;
  defaultFaceLandmarks?: FaceLandmarks;
}

export interface HistogramData {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
}

export interface BeforeAfterState {
  enabled: boolean;
  mode: 'split' | 'side-by-side';
  position: number; // 0..100
}

export interface AiHistoryStepMetadata {
  source: 'andy-ai-plan';
  planId: string;
  requestId: string;
  stepId: string;
  stepIndex: number;
  operationName: string;
  tool: string;
  providerId?: string;
  modelId?: string;
}

export interface EditorSnapshot {
  templateId: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  layerGroups?: LayerGroup[];
  guides?: CanvasGuide[];
  aiStepMeta?: AiHistoryStepMetadata;
}

export interface RecentProject {
  id: string;
  name: string;
  updatedAt: number;
  thumbnail: string;
  photoId: string;
  photoName: string;
  photoSrc: string;
  cameraMeta: string;
  templateId: string;
  templateRatioLabel: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  landmarks: FaceLandmarks;
  background: BackgroundSettings;
  layers: EditorLayer[];
  layerGroups?: LayerGroup[];
  guides?: CanvasGuide[];
}

export interface EditorPreferences {
  autoSaveRecent: boolean;
  snapToCenter: boolean;
  defaultExportFormat: 'png' | 'jpeg';
}
