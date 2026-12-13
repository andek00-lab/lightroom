# LUMINA-ANDY-04 — Creative Studio & Open Creative Planning (Miniatura YouTube, Plakaty, Reklamy)

> **Status wdrożenia:** Zaimplementowane i wykonywalne w `PlanExecutor` + `creativeBrowserAdapter.ts` (wszystkie 6 narzędzi Creative Studio aktywne w `src/shared/creativeAgentContract.ts` oraz `src/shared/photographyToolRegistry.ts`).
>
> Narzędzia `templates_and_presets`, `birefnet_segmentation`, `background_replace`, `crop_and_framing`, `apply_adjustments` oraz `text_overlay` są oznaczone jako `availableInCreativeAgentV3: true` (`implementedInBlueprintOnly: false`) i działają w pojedynczym cyklu `CreativePlanService` (1 wywołanie AI dla chmurowych planerów otwartych `chatgpt` / `gemini` lub deterministyczny kompozytor offline + Qwen dla `andy-local`).

---

## 1. Cel i zakres otwartego planera

Otwarty planer kreatywny (`buildCloudPlannerSystemInstruction`, `parseStrictPlannerResponse`, `CreativePlanService`) obsługuje nie tylko przykładowe podpowiedzi UI, ale dowolne polecenia użytkownika (np. *„Zrób z tego miniaturę na YouTube”*, *„Zrób elegancki plakat”*, *„Przygotuj grafikę reklamową z ciemnym tłem”*, *„Zrób zdjęcie profilowe na jasnym tle”*) — komponując kolejność kroków spośród dostępnych narzędzi w **1 wywołaniu modelu**.

Polecenie referencyjne: *„Zrób z tego miniaturę na YouTube”*

| Parametr | Wartość docelowa |
|---|---|
| Identyfikator szablonu (`templateId`) | `yt-thumb` (dedykowany wariant 16:9 obok `youtube-16-9`) |
| Rozdzielczość płótna | `1280 × 720 px` (`16:9`) |
| Strefa bezpieczna (`safeZone`) | `youtube` |
| Margines zewnętrzny (`safeMarginPct`) | `8%` z każdej strony |
| Kolizja z nakładką YouTube | Prawy dolny róg (`~20% × 18%` / min. `18% × 14%` kadru) automatycznie omijany w `applyWorkingTextOverlay` |
| Zmyślone napisy | Gdy użytkownik nie poda tematu filmu lub poprosi o wersję bez napisów, `text_overlay` nie dodaje fikcyjnego tytułu |
| Odwracalność i edytowalność | Wszystkie warstwy (maska, tło, warstwa foto z `cropBox`, `TextLayer`) w pełni edytowalne po zatwierdzeniu + **1 wspólny krok Undo** |

---

## 2. Wykonywalne schematy narzędzi (`src/shared/creativeAgentContract.ts`)

1. **`templates_and_presets` (`TemplatesAndPresetsArgsSchema`)**:
   - `templateId`: `'original' | 'yt-thumb' | 'youtube-16-9' | 'reels-9-16' | 'fb-ads-link' | 'fb-ads-square' | 'fb-ig-portrait'`
   - `width` (`320..7680`), `height` (`180..4320`), `safeZone?` (`'youtube' | 'reels' | 'fb-ads'`), `presetId?`, `reason?`
   - W `creativeBrowserAdapter.ts`: przelicza wymiary warstw fotograficznych i skaluje istniejące warstwy tekstowe/nakładki, opcjonalnie nakładając preset Lightroom.
2. **`birefnet_segmentation` (`BiRefNetStepArgsSchema`)**:
   - Niedestrukcyjna segmentacja postaci ONNX WebGPU/WASM z ponownym użyciem istniejącej maski (`reuseExistingMask: true`).
3. **`background_replace` (`BackgroundReplaceStepArgsSchema`)**:
   - Jednolite tło, gradient liniowy/radialny lub przezroczystość + obrys postaci i cień kontaktowy.
4. **`crop_and_framing` (`CropAndFramingArgsSchema`)**:
   - `targetRole`, `targetAspect` (`'original' | '16:9' | '9:16' | '1:1' | '4:5' | '1.91:1'`), `subjectAnchor` (`'left' | 'center' | 'right'`), `preserveFaceHeadroom`, `layerScale` (`0.4..1.8`), `cropBox` (`x+w <= 1`, `y+h <= 1`), `rotationDegrees` (`-45..45`).
   - W `creativeBrowserAdapter.ts`: ustawia pozycję postaci (lewo/środek/prawo), wylicza headroom z `FaceLandmarks` i zapisuje niedestrukcyjny `cropBox`.
5. **`apply_adjustments` (`CreativeApplyAdjustmentsArgsSchema`)**:
   - Niedestrukcyjne korekcje Lightroom (`mode: 'set' | 'delta'`).
6. **`text_overlay` (`TextOverlayArgsSchema`)**:
   - Tworzy w pełni edytowalną warstwę `TextLayer` (`fontFamily`, `fontSize`, `fontWeight`, `uppercase`, `align`, obrys, cień, opcjonalny pill `bgEnabled`, `xNormalized`, `yNormalized`, `maxWidthNormalized`, `safeMarginPct`) z twardą ochroną strefy bezpiecznej i automatycznym odsunięciem od prawego dolnego rogu na miniaturach YouTube.

---

## 3. Granice bezpieczeństwa i uczciwość narzędzi

- Wywołanie narzędzia spoza `CREATIVE_EXECUTOR_TOOL_NAMES` (np. `photo_restoration`, `gemini_generative_ai` lub wideo) jest bezwzględnie odrzucane przez `parseStrictPlannerResponse` oraz `validateCreativePlan`.
- W instrukcjach systemowych planerów AI wprost wymuszono ustawienie `needs_clarification: true` i uczciwe poinformowanie użytkownika po polsku, gdy polecenie wymaga funkcji nieobsługiwanej (np. montaż wideo, generatywny inpainting).
- Cała analiza kompozycji (YuNet / wymiary płótna) i segmentacja (BiRefNet ONNX) przebiegają lokalnie na urządzeniu użytkownika; przesłanie podglądu obrazu do chmury wymaga jawnej zgody użytkownika (`CLOUD_IMAGE_CONSENT_REQUIRED`).

