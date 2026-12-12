# LUMINA-ANDY-02 — Docelowa architektura planera wieloetapowego (Zadanie 7)

Data aktualizacji: 2026-12-12  
Status: **Projekt architektury docelowej (Etap 2 / Etap 3)** — w Etapie 1 (`LUMINA-ANDY-02 v1`) wykonywane są wyłącznie atomowe akcje `apply_adjustments`, `undo` oraz `redo` po jawnym zatwierdzeniu użytkownika.

---

## 1. Przepływ docelowego planera wieloetapowego

```
Polecenie użytkownika (cel fotograficzny / kompozycyjny)
   │
   ▼
[1. Context Builder] ──► PhotographyContext (histogram, warstwy, maski, twarze, szablon)
   │                       + opcjonalnie podgląd obrazu (tylko po zgodzie i potwierdzonym vision.describe)
   ▼
[2. Andy Planner (Qwen / Andy AI Engine)]
   │  Generuje plan wieloetapowy wyłącznie z narzędzi zarejestrowanych w PhotographyToolRegistry
   ▼
[3. PlanValidator & Dependency Checker]
   │  Waliduje schemat każdego kroku (Zod), preconditions (np. landmarks.detected, cutoutSrc),
   │  zakresy parametrów, bezpieczeństwo ścieżek oraz dostępność modeli ONNX/WASM
   ▼
[4. PlanPreview UI (Podgląd planu przed wykonaniem)]
   │  Pokazuje czytelną listę kroków PL, szacowany czas, wymagania sprzętowe
   │  oraz przyciski: [Zatwierdź plan] / [Odrzuć] / [Anuluj]
   ▼ (wyłącznie po świadomym kliknięciu użytkownika)
[5. CommandEngine Transaction Runner]
   │  - Guard STALE_STATE + DUPLICATE_REQUEST na każdym kroku
   │  - Możliwość przerwania (AbortSignal) między krokami ciężkimi (BiRefNet / NAFNet / AI Denoise)
   │  - Grupuje wszystkie kroki w JEDEN zgrupowany krok Undo (Grouped Undo Snapshot)
   ▼
[6. AuditLog & Last-Action Delta Memory]
      Umożliwia polecenia następcze typu „Zrób to trochę subtelniej”
```

### Zasady bezpieczeństwa planera
1. **Brak ukrytej ekspozycji niegotowych narzędzi**: `PHOTOGRAPHY_TOOL_REGISTRY` w `src/shared/photographyToolRegistry.ts` rozróżnia etap narzędzia (`v1-active`, `v2-local-tools`, `v3-multi-step-planner`, `manual-or-external-only`). Planer nie może wywołać narzędzia oznaczonego jako `manual-or-external-only` bez wyraźnej akcji użytkownika w dedykowanym panelu.
2. **Zgrupowany krok Undo (`grouped-undo-step`)**: Wykonanie 4-krokowego planu (np. wycięcie tła + zmiana tła + korekcja światła + napis) musi zapisać jeden spójny snapshot wyjściowy albo umożliwić jedno kliknięcie `Cofnij`, przywracające stan sprzed całego planu.
3. **Ochrona oryginałów i brak cichego fallbacku do Gemini**: Narzędzia lokalne (`BiRefNet`, `NAFNet`, `FaceMesh`, `StudioRelight`, `AdjustmentMasks`) nigdy nie przekierowują automatycznie do chmurowego `gemini_generative_ai`.

---

## 2. Mapowanie 6 celów z Zadania 7 na `PhotographyToolRegistry`

| Cel użytkownika | Sekwencja kroków w `PhotographyToolRegistry` | Warunki wstępne i uwagi bezpieczeństwa |
|---|---|---|
| **1. „Zamień tło na niebieskie”** | 1. `birefnet_segmentation` (`refineEdge: true`)<br>2. `background_replace` (`mode: "solid"`, `solidColor` w odcieniu niebieskiego + subtelny `subjectShadowBlur`)<br>3. *(opcjonalnie)* `apply_adjustments` (lekkie dopasowanie kontrastu/temperatury postaci) | Jeśli `has_background_cutout === true`, krok 1 jest pomijany. Wymaga modelu ONNX BiRefNet i zgrupowanego kroku Undo. |
| **2. „Zrób miniaturkę na YouTube z moim zdjęciem”** | 1. `templates_and_presets` (`templateId: "yt-thumb"`, format 16:9)<br>2. `birefnet_segmentation` (wyodrębnienie osoby)<br>3. `background_replace` (kontrastowe tło / gradient)<br>4. `crop_and_framing` (kadrowanie z uwzględnieniem strefy YuNet i marginesu na napis)<br>5. `studio_relight` (światło konturowe `rim` / `backlight`) + `apply_adjustments` (wyrazistość, lekki kontrast)<br>6. `text_overlay` (krótki nagłówek w bezpiecznej strefie, nigdy na twarzy) | Wymaga od użytkownika krótkiego tekstu tytułu (lub propozycji do zatwierdzenia), nie zasłania obszaru twarzy z `landmarks`. |
| **3. „Przygotuj profesjonalny portret”** | 1. `crop_and_framing` (inteligentne kadrowanie wokół twarzy YuNet)<br>2. `ai_denoise` (jeśli wysokie ISO / szum)<br>3. `face_retouch` (subtelne: `darkCircles`, `evenTone`, `eyeBrighten`, umiarkowane `smooth` z zachowaniem tekstury skóry)<br>4. `adjustment_masks` (`auto-face`: delikatne doświetlenie; `auto-background`: lekkie przyciemnienie/miękkość)<br>5. `studio_relight` (miękkie światło główne + kontur)<br>6. `apply_adjustments` + `tone_curve_and_hsl` (naturalne tony skóry) | Wymaga `face_detection.detected === true` dla kroków portretowych; przy braku twarzy planer pomija `face_retouch` i informuje o tym w podglądzie planu. |
| **4. „Odnów stare zdjęcie”** | 1. `nafnet_restoration` (redukcja szumu i artefaktów kompresji/ziarna skanu)<br>2. `photo_restoration` (`sharpen`, a jeśli użytkownik oznaczył uszkodzenia/wskazówki: `scratch` / `colorize`)<br>3. `apply_adjustments` / `tone_curve_and_hsl` (odbudowa czarnego punktu i kontrastu bez wypalania świateł)<br>4. *(opcjonalnie na koniec)* `photo_restoration` (`upscale`) | Usunięcie rys (`scratch`) oraz koloryzacja (`colorize`) z podpowiedziami wymagają masek/pinów użytkownika — planer pyta o oznaczenie lub uruchamia tylko kroki automatyczne (`nafnet_restoration` + `apply_adjustments`). |
| **5. „Przygotuj grafikę na Instagram”** | 1. `templates_and_presets` (`ig-post` 4:5 lub `ig-story` 9:16)<br>2. `crop_and_framing` (dopasowanie kadru do proporcji bez ucięcia twarzy)<br>3. `layers_and_alpha_masks` (układ warstw / ramki)<br>4. `apply_adjustments` (spójny profil kolorystyczny i kontrast)<br>5. `text_overlay` (opcjonalny podpis z poszanowaniem stref bezpiecznych UI) | Planer weryfikuje `composition.orientation` i pyta o wybór wariantu (`Post 4:5` vs `Relacja 9:16`), jeśli cel nie precyzuje formatu. |
| **6. „Zrób to trochę subtelniej”** | 1. `history` (odczyt ostatniego kroku `apply_adjustments` lub `face_retouch` z historii i jego wektora zmian `after - before`)<br>2. Wyliczenie korekcji powrotnej w proporcji np. `0.5x` ostatniej zmiany (z zaokrągleniem do `step`)<br>3. Wykonanie jako **1 nowy atomowy krok** `apply_adjustments` (`mode: "set"`) po akceptacji użytkownika | Nie nadpisuje historii — zachowuje pełną możliwość cofnięcia zarówno nowej wersji subtelniejszej, jak i poprzedniej mocniejszej. |

---

## 3. Kolejność bezpiecznego wdrażania kolejnych etapów
1. **Etap 2 (`v2-local-tools`)**: Dodanie `tone_curve_and_hsl`, `adjustment_masks`, `studio_relight`, `crop_and_framing` i `face_retouch` do deterministycznego `LuminaCommandEngine` (każde z walidacją Zod i 1 krokiem Undo), a następnie włączenie ich w trybie podglądu planu (`PlanPreview`).
2. **Etap 3 (`v3-multi-step-planner`)**: Dodanie transakcyjnego `GroupedUndo` oraz wsparcia ciężkich workerów (`birefnet_segmentation`, `nafnet_restoration`, `background_replace`, `templates_and_presets`, `text_overlay`).
3. **Warunek włączenia analizy obrazu (`vision.describe`)**: Dopiero po potwierdzonym `PASS` audytu `scripts/audit-andy-vision.ps1` na docelowym laptopie Windows 11 + RTX PRO 500 i wyłącznie za świadomą zgodą użytkownika dla bieżącej sesji.
