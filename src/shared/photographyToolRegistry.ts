import { z } from 'zod';
import {
  ADJUSTMENT_BOUNDS,
  ApplyAdjustmentsInputSchema,
  EmptyInputSchema,
  GetImagePreviewInputSchema,
} from './mcpContract';
import {
  BackgroundReplaceStepArgsSchema,
  BiRefNetStepArgsSchema,
  CropAndFramingArgsSchema,
  TemplatesAndPresetsArgsSchema,
  TextOverlayArgsSchema,
} from './creativeAgentContract';

export type PhotographyToolCategory =
  | 'develop-tone'
  | 'develop-color'
  | 'develop-detail'
  | 'masks'
  | 'retouch'
  | 'segmentation-birefnet'
  | 'segmentation-grabcut'
  | 'restoration-nafnet'
  | 'background'
  | 'layers'
  | 'text'
  | 'crop-transform'
  | 'templates-presets'
  | 'studio-relight'
  | 'restoration'
  | 'cloud-ai-gemini'
  | 'export-batch'
  | 'history'
  | 'inspection';

export type ToolPreviewSupport =
  | 'live-canvas'
  | 'before-after-modal'
  | 'async-render'
  | 'export-dialog'
  | 'none';

export type ToolReversibility =
  | 'single-undo-step'
  | 'grouped-undo-step'
  | 'non-destructive-toggle'
  | 'history-navigation'
  | 'side-effect-external'
  | 'read-only';

export type ToolHardwareRequirement =
  | 'cpu-fast'
  | 'cpu-opencv-wasm'
  | 'webgpu-or-wasm-onnx'
  | 'cloud-api-key';

export type ToolPlannedStage =
  | 'v1-active'
  | 'v2-local-tools'
  | 'v3-multi-step-planner'
  | 'manual-or-external-only';

export interface PhotographyToolSpec {
  name: string;
  category: PhotographyToolCategory;
  purpose: string;
  availableInAndyV1: boolean;
  availableInCreativeAgentV3: boolean;
  implementedInBlueprintOnly?: boolean;
  plannedStage: ToolPlannedStage;
  argumentsSchemaSummary: Record<string, string>;
  argumentsSchema?: z.ZodType<unknown>;
  preconditions: string[];
  inputRequirements: string[];
  previewSupport: ToolPreviewSupport;
  cancellable: boolean;
  reversibility: ToolReversibility;
  hardwareRequirements: ToolHardwareRequirement;
  sourceModule: string;
}

/**
 * Inwentaryzacja rzeczywistych funkcji aplikacji PhotoClip Pro / Lumina Studio.
 * - Etap v1 (LUMINA-ANDY-02): `apply_adjustments`, `undo`, `redo`.
 * - Etap v3/v4 Creative Studio (PlanExecutor): `templates_and_presets`, `birefnet_segmentation`, `background_replace`, `crop_and_framing`, `apply_adjustments`, `text_overlay`, `undo`, `redo`.
 */
export const PHOTOGRAPHY_TOOL_REGISTRY: readonly PhotographyToolSpec[] = [
  {
    name: 'apply_adjustments',
    category: 'develop-tone',
    purpose:
      'Korekcja globalnych parametrów tonalnych (ekspozycja, kontrast, światła, cienie, biele, czernie), kolorystycznych (temperatura, tinta, jaskrawość, nasycenie, desaturacja, tryb czarno-biały) oraz detalu i efektów (tekstura, przejrzystość, usunięcie zamglenia, wyostrzenie, odszumianie, winieta, ziarno).',
    availableInAndyV1: true,
    availableInCreativeAgentV3: true,
    plannedStage: 'v1-active',
    argumentsSchemaSummary: {
      mode: 'enum: "set" | "delta"',
      exposure: `number (${ADJUSTMENT_BOUNDS.exposure.min}..${ADJUSTMENT_BOUNDS.exposure.max})`,
      temperature: `number (${ADJUSTMENT_BOUNDS.temperature.min}..${ADJUSTMENT_BOUNDS.temperature.max})`,
      shadows: `number (${ADJUSTMENT_BOUNDS.shadows.min}..${ADJUSTMENT_BOUNDS.shadows.max})`,
      highlights: `number (${ADJUSTMENT_BOUNDS.highlights.min}..${ADJUSTMENT_BOUNDS.highlights.max})`,
      contrast: `number (${ADJUSTMENT_BOUNDS.contrast.min}..${ADJUSTMENT_BOUNDS.contrast.max})`,
      vibrance: `number (${ADJUSTMENT_BOUNDS.vibrance.min}..${ADJUSTMENT_BOUNDS.vibrance.max})`,
      saturation: `number (${ADJUSTMENT_BOUNDS.saturation.min}..${ADJUSTMENT_BOUNDS.saturation.max})`,
      clarity: `number (${ADJUSTMENT_BOUNDS.clarity.min}..${ADJUSTMENT_BOUNDS.clarity.max})`,
      vignette: `number (${ADJUSTMENT_BOUNDS.vignette.min}..${ADJUSTMENT_BOUNDS.vignette.max}; ujemna przyciemnia rogi)`,
      blackAndWhite: 'boolean (opcjonalny)',
      reason: 'string (opcjonalne krótkie uzasadnienie PL)',
    },
    argumentsSchema: ApplyAdjustmentsInputSchema,
    preconditions: [
      'Aktywny projekt i wczytane zdjęcie w edytorze.',
      'Świeży stan projektu (STALE_STATE guard) i unikalne requestId (DUPLICATE_REQUEST).',
      'Jawne zatwierdzenie propozycji przez użytkownika (brak skipApproval dla Andy AI).',
    ],
    inputRequirements: [
      'Co najmniej jeden parametr korekcji (pole reset zablokowane dla Andy AI v1).',
    ],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/imageProcessing.ts',
  },
  {
    name: 'undo',
    category: 'history',
    purpose: 'Cofnięcie ostatniej operacji zapisanej na stosie historii edytora.',
    availableInAndyV1: true,
    availableInCreativeAgentV3: true,
    plannedStage: 'v1-active',
    argumentsSchemaSummary: {},
    argumentsSchema: EmptyInputSchema,
    preconditions: ['history.canUndo === true', 'Zatwierdzenie użytkownika'],
    inputRequirements: ['Brak argumentów (pusty obiekt {}).'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'history-navigation',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/commandEngine.ts',
  },
  {
    name: 'redo',
    category: 'history',
    purpose: 'Ponowienie ostatnio cofniętej operacji ze stosu historii edytora.',
    availableInAndyV1: true,
    availableInCreativeAgentV3: true,
    plannedStage: 'v1-active',
    argumentsSchemaSummary: {},
    argumentsSchema: EmptyInputSchema,
    preconditions: ['history.canRedo === true', 'Zatwierdzenie użytkownika'],
    inputRequirements: ['Brak argumentów (pusty obiekt {}).'],
    previewSupport: 'live-canvas',
    reversibility: 'history-navigation',
    cancellable: true,
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/commandEngine.ts',
  },
  {
    name: 'get_histogram',
    category: 'inspection',
    purpose: 'Odczyt histogramu RGB + Luma, średniej jasności oraz clippingu świateł i cieni (read-only).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v1-active',
    argumentsSchemaSummary: {},
    argumentsSchema: EmptyInputSchema,
    preconditions: ['Aktywny projekt'],
    inputRequirements: ['Wyrenderowane płótno lub bieżący bufor histogramu.'],
    previewSupport: 'none',
    cancellable: false,
    reversibility: 'read-only',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/imageProcessing.ts',
  },
  {
    name: 'get_image_preview',
    category: 'inspection',
    purpose: 'Pobranie pomniejszonego podglądu płótna (JPEG/PNG base64) wyłącznie po świadomej zgodzie użytkownika.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      maxDimension: 'int (128..1600)',
      format: 'enum: "jpeg" | "png"',
      quality: 'number (0.3..1)',
    },
    argumentsSchema: GetImagePreviewInputSchema,
    preconditions: [
      'Jawna zgoda użytkownika na przesłanie podglądu obrazu.',
      'Potwierdzona obsługa multimodalna (vision.describe) w Engine.',
    ],
    inputRequirements: ['Niepusty renderedCanvas w edytorze.'],
    previewSupport: 'none',
    cancellable: true,
    reversibility: 'read-only',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/commandEngine.ts',
  },
  {
    name: 'tone_curve_and_hsl',
    category: 'develop-color',
    purpose:
      'Precyzyjna korekcja krzywej tonalnej (RGB oraz kanały R/G/B) i miksera kolorów HSL (odcień, nasycenie, luminancja dla 6 pasm barw).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      curveRgb: 'array<{ x: 0..1, y: 0..1 }>',
      hsl: 'record<red|orange|yellow|green|blue|purple, { hue, saturation, luminance }>',
    },
    preconditions: ['Aktywne zdjęcie', 'Zatwierdzenie planu przez użytkownika'],
    inputRequirements: ['Punkty krzywej monotoniczne w osi X lub kanały HSL w [-100..100].'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/components/ToneCurveEditor.tsx',
  },
  {
    name: 'ai_denoise',
    category: 'develop-detail',
    purpose: 'Redukcja szumu wysokiego ISO z użyciem trybu standardowego lub lokalnego AI Denoise.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      mode: 'enum: "standard" | "ai"',
      amount: 'number (0..100)',
    },
    preconditions: ['Aktywne zdjęcie', 'Dostępny bufor podglądu / cache odszumiania'],
    inputRequirements: ['Obraz źródłowy warstwy głównej.'],
    previewSupport: 'async-render',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'webgpu-or-wasm-onnx',
    sourceModule: 'src/engine/denoiseEngine.ts',
  },
  {
    name: 'adjustment_masks',
    category: 'masks',
    purpose:
      'Lokalne maski korekcyjne (niezależne od masek przezroczystości): auto-niebo, auto-obiekt, auto-twarz, auto-tło, gradient liniowy, radialny i pędzel korekcyjny.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      source: 'enum: "auto-sky" | "auto-subject" | "auto-face" | "auto-background" | "linear" | "radial" | "brush"',
      opacity: 'number (0..100)',
      feather: 'number (0..100)',
      adjustments: 'AdjustmentMaskValues (exposure, contrast, temperature, tint, saturation, vibrance, hueShift, sharpness, clarity)',
    },
    preconditions: [
      'Aktywne zdjęcie',
      'Dla auto-face: wykryte punkty twarzy; dla auto-subject/sky/bg: segmentacja lub mapa głębi/maska',
    ],
    inputRequirements: ['Typ maski oraz docelowe parametry korekcji lokalnej.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'non-destructive-toggle',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/adjustmentMasks.ts',
  },
  {
    name: 'face_retouch',
    category: 'retouch',
    purpose:
      'Retusz portretowy oparty o gęstą siatkę twarzy i maski skóry/ust/oczu/włosów (wygładzanie, redukcja cieni pod oczami, matowienie, niedoskonałości, oczy, zęby, połysk włosów, delikatny makijaż) dla jednej lub wielu osób.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      targetFaceId: 'string ("all" | faceId)',
      smooth: '0..100',
      darkCircles: '0..100',
      evenTone: '0..100',
      eyeBrighten: '0..100',
      teethWhiten: '0..100',
      hairShine: '0..100',
    },
    preconditions: ['landmarks.detected === true (YuNet + FaceMesh)'],
    inputRequirements: ['Wykryte FaceMeshPerson[] na aktywnym zdjęciu.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/faceMeshEngine.ts / src/engine/yunetFaceDetection.ts',
  },
  {
    name: 'birefnet_segmentation',
    category: 'segmentation-birefnet',
    purpose:
      'Lokalna segmentacja obiektu pierwszoplanowego i wycięcie tła z użyciem modelu ONNX BiRefNet (WebGPU/WASM) oraz rafinacją maski.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: true,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      targetRole: 'enum: "main" | "subject-cutout" | "active"',
      guidedMatting: 'boolean',
      smooth: '0..10',
      feather: '0..20',
      defringe: '0..100',
      expand: '-10..10',
      reuseExistingMask: 'boolean',
    },
    argumentsSchema: BiRefNetStepArgsSchema,
    preconditions: ['Załadowany lokalny model ONNX BiRefNet', 'Aktywna warstwa foto'],
    inputRequirements: ['Obraz wejściowy RGBA oraz ewentualne pociągnięcia korekcyjne.'],
    previewSupport: 'before-after-modal',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'webgpu-or-wasm-onnx',
    sourceModule: 'src/engine/birefnetRemoval.ts / src/engine/birefnet.worker.ts',
  },
  {
    name: 'grabcut_segmentation',
    category: 'segmentation-grabcut',
    purpose:
      'Interaktywne wycinanie obiektu lub tła algorytmem OpenCV GrabCut na podstawie zaznaczenia i wskazówek pędzla (FG/BG).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'manual-or-external-only',
    argumentsSchemaSummary: {
      roi: '{ x, y, width, height }',
      iterations: 'int (1..10)',
    },
    preconditions: ['Zainicjowany OpenCV.js WASM', 'Interaktywne wskazówki FG/BG użytkownika'],
    inputRequirements: ['Warstwa główna oraz pociągnięcia seed użytkownika.'],
    previewSupport: 'before-after-modal',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-opencv-wasm',
    sourceModule: 'src/engine/grabCutRemoval.ts',
  },
  {
    name: 'nafnet_restoration',
    category: 'restoration-nafnet',
    purpose:
      'Lokalne odszumianie i wyostrzanie rozmytych lub archiwalnych zdjęć siecią neuronową NAFNet w Web Workerze.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      tileSize: 'number',
      blendStrength: '0..100',
    },
    preconditions: ['Dostępny lokalny model ONNX NAFNet'],
    inputRequirements: ['Obraz źródłowy na warstwie foto.'],
    previewSupport: 'async-render',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'webgpu-or-wasm-onnx',
    sourceModule: 'src/engine/nafnet.worker.ts',
  },
  {
    name: 'background_replace',
    category: 'background',
    purpose:
      'Zmiana tła za wyodrębnioną postacią/obiektem na jednolity kolor, gradient liniowy/radialny lub przezroczystość wraz z obrysem i cieniem obiektu.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: true,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      mode: 'enum: "solid" | "gradient" | "transparent"',
      solidColor: 'hex #RRGGBB',
      gradientStops: 'string[]',
      subjectOutlineWidth: '0..24',
      subjectShadowBlur: '0..60',
    },
    argumentsSchema: BackgroundReplaceStepArgsSchema,
    preconditions: ['Istniejąca maska wycięcia obiektu (cutoutSrc lub maskSrc) albo uprzednie uruchomienie BiRefNet/GrabCut'],
    inputRequirements: ['Parametry docelowego tła oraz opcjonalnego cienia/obrysu.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/backgroundRemoval.ts / src/engine/canvasRenderer.ts',
  },
  {
    name: 'layers_and_alpha_masks',
    category: 'layers',
    purpose:
      'Zarządzanie warstwami fotograficznymi, obiektami i grupami (kolejność, krycie, tryby mieszania, pozycja, skala, maski przezroczystości pędzla).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      layerId: 'string',
      opacity: '0..100',
      blendMode: 'enum: source-over|multiply|screen|overlay|soft-light',
      x: 'number',
      y: 'number',
    },
    preconditions: ['Aktywny projekt i co najmniej jedna warstwa'],
    inputRequirements: ['Identyfikator warstwy lub parametry nowej warstwy.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/layerMask.ts / src/engine/canvasRenderer.ts',
  },
  {
    name: 'text_overlay',
    category: 'text',
    purpose:
      'Dodawanie i stylowanie warstw napisów (nagłówki na YouTube/Instagram, czcionki Brand Kit, gradient, obrys, cień, tło typu pill).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: true,
    implementedInBlueprintOnly: false,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      text: 'string (1..140)',
      fontFamily: 'string (domyślnie Montserrat)',
      fontSize: 'number (16..260)',
      fontWeight: 'int (300..900)',
      uppercase: 'boolean',
      color: 'hex #RRGGBB',
      align: 'left | center | right',
      strokeWidth: 'number (0..24)',
      strokeColor: 'hex #RRGGBB',
      bgEnabled: 'boolean',
      bgColor: 'hex #RRGGBB',
      xNormalized: 'number (0.05..0.95)',
      yNormalized: 'number (0.05..0.95)',
      maxWidthNormalized: 'number (0.2..0.9)',
      safeMarginPct: 'number (4..18)',
    },
    argumentsSchema: TextOverlayArgsSchema,
    preconditions: ['Aktywny projekt'],
    inputRequirements: ['Treść napisu oraz pozycja w obrębie bezpiecznych stref kadru.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/components/InteractiveCanvas.tsx / src/data/presets.ts',
  },
  {
    name: 'crop_and_framing',
    category: 'crop-transform',
    purpose:
      'Kadrowanie obrazu i inteligentne kadrowanie portretowe wspomagane detekcją twarzy YuNet (cropBox, proporcje, skala, wyrównanie postaci left/center/right, headroom).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: true,
    implementedInBlueprintOnly: false,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      targetRole: 'enum: "main" | "subject-cutout" | "active"',
      targetAspect: 'enum: "original" | "16:9" | "9:16" | "1:1" | "4:5" | "1.91:1"',
      subjectAnchor: 'enum: "left" | "center" | "right"',
      preserveFaceHeadroom: 'boolean',
      layerScale: 'number (0.4..1.8)',
      cropBox: '{ x: 0..1, y: 0..1, w: 0.05..1, h: 0.05..1 }',
      rotationDegrees: '-45..45',
    },
    argumentsSchema: CropAndFramingArgsSchema,
    preconditions: ['Aktywna warstwa foto'],
    inputRequirements: ['Współrzędne kadru lub docelowy format kompozycji.'],
    previewSupport: 'before-after-modal',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/components/YuNetCropModal.tsx',
  },
  {
    name: 'templates_and_presets',
    category: 'templates-presets',
    purpose:
      'Zastosowanie gotowych formatów kompozycji (miniatura YouTube 1280×720 yt-thumb, YouTube 16:9, Reels 9:16, Facebook Ads ze strefami bezpieczeństwa) oraz presetów wywoływania.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: true,
    implementedInBlueprintOnly: false,
    plannedStage: 'v3-multi-step-planner',
    argumentsSchemaSummary: {
      templateId: 'enum: "original" | "yt-thumb" | "youtube-16-9" | "reels-9-16" | "fb-ads-link" | "fb-ads-square" | "fb-ig-portrait"',
      width: 'int (320..7680)',
      height: 'int (180..4320)',
      safeZone: 'youtube | reels | fb-ads',
      presetId: 'opcjonalny identyfikator presetu LIGHTROOM_PRESETS',
    },
    argumentsSchema: TemplatesAndPresetsArgsSchema,
    preconditions: ['Aktywny projekt'],
    inputRequirements: ['Identyfikator szablonu płótna lub presetu korekcji.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/data/presets.ts',
  },
  {
    name: 'studio_relight',
    category: 'studio-relight',
    purpose:
      'Wirtualne oświetlenie studyjne 3D (do 3 nieniszczących świateł: punktowe spot, kierunkowe, konturowe rim i światło z tyłu backlight).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'v2-local-tools',
    argumentsSchemaSummary: {
      lights: 'array<=3 of { type: spot|directional|rim|backlight, x, y, intensity, temperature, size, softness }',
    },
    preconditions: ['Aktywne zdjęcie (opcjonalnie landmarks twarzy i maska postaci dla backlight)'],
    inputRequirements: ['Konfiguracja do 3 świateł studyjnych.'],
    previewSupport: 'live-canvas',
    cancellable: true,
    reversibility: 'non-destructive-toggle',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/engine/studioRelight.ts / src/components/StudioRelightSection.tsx',
  },
  {
    name: 'photo_restoration',
    category: 'restoration',
    purpose:
      'Moduł renowacji zdjęć archiwalnych: usuwanie rys i obiektów, poprawa ostrości, koloryzacja ze wskazówkami barwnymi oraz powiększanie rozdzielczości (upscale).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'manual-or-external-only',
    argumentsSchemaSummary: {
      mode: 'enum: "scratch" | "object-remove" | "sharpen" | "colorize" | "upscale"',
      colorHints: 'ColorHintPin[]',
    },
    preconditions: ['Aktywne zdjęcie', 'Maska uszkodzeń/obiektu lub punkty koloru użytkownika'],
    inputRequirements: ['Tryb renowacji oraz maska/piny wskazane na zdjęciu.'],
    previewSupport: 'before-after-modal',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cpu-opencv-wasm',
    sourceModule: 'src/engine/restorationEngine.ts / src/components/RestorationPanel.tsx',
  },
  {
    name: 'gemini_generative_ai',
    category: 'cloud-ai-gemini',
    purpose:
      'Chmurowe funkcje generatywne Gemini (tworzenie/edycja obrazów w module Kreator AI) — zachowane jako oddzielny, opcjonalny moduł wymagający własnego klucza API i inicjatywy użytkownika.',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'manual-or-external-only',
    argumentsSchemaSummary: {
      prompt: 'string',
      mode: 'generate | edit',
    },
    preconditions: [
      'Wyraźna akcja użytkownika w panelu Kreator AI',
      'Skonfigurowany klucz API Gemini',
      'NIGDY nie wywoływane jako fallback przez lokalnego asystenta Andy AI',
    ],
    inputRequirements: ['Prompt użytkownika oraz połączenie z internetem.'],
    previewSupport: 'async-render',
    cancellable: true,
    reversibility: 'single-undo-step',
    hardwareRequirements: 'cloud-api-key',
    sourceModule: 'src/components/CreateAiPanel.tsx',
  },
  {
    name: 'export_and_batch',
    category: 'export-batch',
    purpose:
      'Eksport gotowej pracy do pliku PNG/JPEG oraz obróbka seryjna grupy zdjęć (synchronizacja ustawień, presety, zmiana rozmiaru i paczka ZIP).',
    availableInAndyV1: false,
    availableInCreativeAgentV3: false,
    plannedStage: 'manual-or-external-only',
    argumentsSchemaSummary: {
      format: 'enum: "png" | "jpeg" | "zip"',
      quality: '0.1..1',
      maxDimension: 'optional number',
    },
    preconditions: ['Aktywny projekt / lista zdjęć w Filmstrip', 'Świadoma decyzja eksportu użytkownika'],
    inputRequirements: ['Format wyjściowy, jakość oraz docelowa nazwa pliku (bez nadpisywania oryginałów).'],
    previewSupport: 'export-dialog',
    cancellable: true,
    reversibility: 'side-effect-external',
    hardwareRequirements: 'cpu-fast',
    sourceModule: 'src/components/ExportModal.tsx / src/engine/batchProcessor.ts',
  },
] as const;

export function getAndyV1ExecutableToolNames(): string[] {
  return PHOTOGRAPHY_TOOL_REGISTRY.filter((t) => t.availableInAndyV1).map((t) => t.name);
}

export function getCreativeAgentExecutableToolNames(): string[] {
  return PHOTOGRAPHY_TOOL_REGISTRY.filter((t) => t.availableInCreativeAgentV3).map(
    (t) => t.name
  );
}

export function getPhotographyToolSpec(name: string): PhotographyToolSpec | undefined {
  return PHOTOGRAPHY_TOOL_REGISTRY.find((t) => t.name === name);
}

export function buildCreativeToolCatalogSummary(): {
  executable_tools: Array<{
    name: string;
    purpose: string;
    arguments: Record<string, string>;
    preconditions: string[];
  }>;
  unavailable_tools: Array<{
    name: string;
    reason: string;
  }>;
} {
  const executable_tools = PHOTOGRAPHY_TOOL_REGISTRY.filter(
    (t) => t.availableInCreativeAgentV3 && t.name !== 'undo' && t.name !== 'redo'
  ).map((t) => ({
    name: t.name,
    purpose: t.purpose,
    arguments: t.argumentsSchemaSummary,
    preconditions: t.preconditions,
  }));

  const unavailable_tools = PHOTOGRAPHY_TOOL_REGISTRY.filter(
    (t) => !t.availableInCreativeAgentV3 && !t.availableInAndyV1 && t.category !== 'inspection'
  ).map((t) => ({
    name: t.name,
    reason: `Narzędzie "${t.name}" nie jest podpięte do PlanExecutor (${t.plannedStage}) — nie umieszczaj go w creative_plan.steps.`,
  }));

  return { executable_tools, unavailable_tools };
}
