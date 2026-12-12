# LUMINA-ANDY-03 — Creative Studio Blueprint: Miniatura YouTube (1280×720)

> **Status wdrożenia:** Blueprint architektoniczny + ścisłe schematy Zod w `src/shared/creativeAgentContract.ts` oraz `src/shared/photographyToolRegistry.ts`.
>
> Narzędzia `templates_and_presets`, `crop_and_framing`, `text_overlay` są **świadomie oznaczone jako `availableInCreativeAgentV3: false` i `implementedInBlueprintOnly: true`**. Task Router kieruje polecenie *„Zrób miniaturkę YouTube z mojego zdjęcia”* na ścieżkę `creative-studio-blueprint`, prezentując gotowy projekt i brakujące moduły wykonawcze — **bez udawania wykonania niezaimplementowanych kroków**.

---

## 1. Cel i format docelowy

Polecenie referencyjne: *„Zrób miniaturkę YouTube z mojego zdjęcia”*

| Parametr | Wartość docelowa |
|---|---|
| Identyfikator szablonu (`templateId`) | `yt-thumb` (dedykowany wariant 16:9 obok `youtube-16-9`) |
| Rozdzielczość płótna | `1280 × 720 px` (`16:9`) |
| Strefa bezpieczna (`safeZone`) | `youtube` |
| Margines zewnętrzny (`safeMarginPct`) | `8%` z każdej strony |
| Kolizja z nakładką YouTube | Prawy dolny róg (`~18% × 14%` kadru) chroniony przed ważnym tekstem i twarzą (znaczek czasu filmu) |
| Odwracalność po wdrożeniu | Wszystkie warstwy (maska, tło, warstwa foto, `TextLayer`) w pełni edytowalne po zakończeniu + **1 wspólny krok Undo** |

---

## 2. Schematy narzędzi (zdefiniowane w `src/shared/creativeAgentContract.ts`)

1. **`templates_and_presets` (`TemplatesAndPresetsArgsSchema`)**:
   - `templateId`: `'yt-thumb' | 'youtube-16-9' | 'reels-9-16' | 'fb-ads-link' | 'fb-ads-square' | 'fb-ig-portrait'`
   - `width`: `int (320..7680)` -> `1280`
   - `height`: `int (180..4320)` -> `720`
   - `safeZone`: `'youtube' | 'reels' | 'fb-ads'`
   - `presetId`: opcjonalny identyfikator presetu `LightroomSettings`

2. **`crop_and_framing` (`CropAndFramingArgsSchema`)**:
   - `targetRole`: `'main' | 'subject-cutout' | 'active'`
   - `targetAspect`: `'16:9' | '9:16' | '1:1' | '4:5' | '1.91:1'`
   - `subjectAnchor`: `'left' | 'center' | 'right'` (automatycznie dobierane z `FaceLandmarks.faceCenterX`)
   - `preserveFaceHeadroom`: `boolean`
   - `cropBox`: `{ x: 0..1, y: 0..1, w: 0.05..1, h: 0.05..1 }` z walidacją `x + w <= 1` i `y + h <= 1`
   - `rotationDegrees`: `-45..45`

3. **`text_overlay` (`TextOverlayArgsSchema`)**:
   - `text`: `1..120` znaków (rekomendacja miniatury YouTube: maks. 3–4 krótkie słowa wielkimi literami)
   - `fontFamily`, `fontSize (16..260)`, `fontWeight (300..900)`, `uppercase`, `align`
   - `color`, `strokeColor`, `strokeWidth`, `shadowColor`, `shadowBlur`, opcjonalne tło typu pill (`bgEnabled`, `bgColor`)
   - `xNormalized`, `yNormalized`, `safeMarginPct (4..18)` — gwarantujące utrzymanie napisu po przeciwnej stronie kadru względem twarzy/postaci oraz poza prawym dolnym rogiem.

---

## 3. Sekwencja kroków (DAG) kompozycji miniatury

1. **`yt-step-1-template` (`templates_and_presets`)** — ustawia płótno `1280 × 720` (`yt-thumb`, `safeZone: 'youtube'`). *(Planowane wdrożenie w PlanExecutor)*
2. **`yt-step-2-segment` (`birefnet_segmentation`)** — izoluje postać za pomocą BiRefNet ONNX lub wykorzystuje istniejącą maskę (`reuseExistingMask: true`). *(Zaimplementowane w `PlanExecutor`)*
3. **`yt-step-3-background` (`background_replace`)** — ustawia kontrastowe tło gradientowe oraz biały obrys / cień separujący postać. *(Zaimplementowane w `PlanExecutor`)*
4. **`yt-step-4-framing` (`crop_and_framing`)** — przesuwa postać na lewą lub prawą stronę kadru (analiza pozycji twarzy YuNet, zachowanie przestrzeni nad głową). *(Planowane wdrożenie w PlanExecutor)*
5. **`yt-step-5-develop` (`apply_adjustments`)** — podbija klarowność, kontrast i jaskrawość pod czytelność miniatury mobilnej. *(Zaimplementowane w `PlanExecutor`)*
6. **`yt-step-6-text` (`text_overlay`)** — tworzy edytowalną warstwę `TextLayer` po wolnej stronie kadru z wysokim kontrastem (`#FACC15` + czarny obrys + cień) w obrębie bezpiecznych marginesów. *(Planowane wdrożenie w PlanExecutor)*

---

## 4. Kontrakt edytowalności i prywatności

- Po zatwierdzeniu podglądu użytkownik otrzymuje zwykły, w pełni edytowalny projekt wielowarstwowy (`PhotoLayer` z maską alfa + `BackgroundSettings` + `TextLayer` + `LightroomSettings`).
- Całość zatwierdzana jest jednym wspólnym krokiem Undo (`commitWorkingPreviewAsSingleUndo`), a odrzucenie przywraca identyczny `prePreviewSnapshot` bez modyfikacji pliku źródłowego.
- Cała analiza kompozycji (YuNet / wymiary płótna) i segmentacja (BiRefNet ONNX) przebiegają lokalnie na urządzeniu użytkownika.
