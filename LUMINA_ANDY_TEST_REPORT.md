# LUMINA-ANDY-01 / 02 / 03 — Raport weryfikacji i testów

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0, bez lokalnych źródeł Engine, bez Ollama oraz bez żywego WebGPU BiRefNet w przeglądarce Electron).

## 1. Podsumowanie statusów — rozdzielenie testów mockowych od Windows/GPU

| Obszar | Środowisko | Status | Szczegóły |
|---|---|---|---|
| Korekta kontraktów REST (`JobDescriptorResponse`, `JobResultResponse`, `InferenceExecuteResponse`, `TIMED_OUT`) | Linux / kod | **IMPLEMENTED** | `server/andyEngineClient.ts` oraz `src/shared/andyEngineContract.ts` walidują pełną strukturę `JobResultResponse.result` i potwierdzają `inferenceConfirmed=true` dopiero po sukcesie. |
| Separacja `metrics`, diagnostyka pre-Zod oraz adaptacyjny polling / obsługa HTTP 429 (FIX-03 + FIX-04) | Linux / kod | **IMPLEMENTED** | `separateAndyOutputAndMetrics()`, RAM-only diagnostyka pre-Zod z sanityzacją, polling 1500/2000/3500/5000 ms, bufor statusu 20 s, single-flight oraz rozróżnianie HTTP 429 zachowane w pełni. |
| **LUMINA-ANDY-02**: Autonomia fotograficzna (`autonomous_photography_assistant`), `decision_policy`, `intensity_scale` oraz 6 przykładów Qwen | Linux / kod | **IMPLEMENTED** | `src/shared/andyEngineContract.ts`, `server/andyEngineRoutes.ts` i `src/components/AndyAssistantPanel.tsx` przekazują spójną politykę: polecenia opisowe nie żądają liczb i dobierają bezpieczne korekty `delta`. |
| **LUMINA-ANDY-02**: `PhotographyContext` (64-kubełkowy histogram + kompozycja + detekcja twarzy bez PII/obrazów) | Linux / kod | **IMPLEMENTED** | `buildPhotographyContext()` i `src/App.tsx` wyliczają statystyki tonalne i barwne z bieżącego płótna (`analysis_scope: "histogram_and_metadata_only"`, `image_attached: false`). |
| **LUMINA-ANDY-02 / 03**: `PhotographyToolRegistry` (21 narzędzi Luminy z flagami `availableInCreativeAgentV3` / `implementedInBlueprintOnly`) | Linux / kod | **IMPLEMENTED** | `src/shared/photographyToolRegistry.ts`: w Creative Agent v3 wykonywalne są `apply_adjustments`, `undo`, `redo`, `birefnet_segmentation`, `background_replace`; narzędzia `templates_and_presets`, `crop_and_framing`, `text_overlay` mają ścisłe schematy Zod w specyfikacji blueprintu YouTube (`implementedInBlueprintOnly: true`). |
| **LUMINA-ANDY-03**: Task Router, Plan Executor i adapter BiRefNet/Lightroom (`creativeAgentContract.ts`, `planExecutor.ts`, `creativeBrowserAdapter.ts`) | Linux / kod | **IMPLEMENTED** | Rozróżnianie tras `deterministic` (0 Qwen), `automatic-photo` (1 Qwen), `creative-plan` i `creative-studio-blueprint`; walidacja DAG, `AbortSignal`, `STALE_STATE`, `DUPLICATE_REQUEST`, automatyczny rollback, pominięcie `birefnet_segmentation` przy istniejącej masce oraz 1 wspólny krok Undo przy zatwierdzeniu. |
| **LUMINA-ANDY-03**: Przepływ podglądu rezultatu (Przed/Po + telemetria) i specyfikacja Creative Studio (`LUMINA_ANDY_CREATIVE_STUDIO_SPEC.md`) | Linux / kod + Docs | **IMPLEMENTED** | `src/components/AndyAssistantPanel.tsx` i `src/App.tsx` realizują cykl `plan-ready` -> `executing-plan` (bez dotykania oryginału i historii) -> `awaiting-approval` (Przed/Po + telemetria) -> `Zastosuj` (+1 Undo) / `Odrzuć` / `Anuluj`, a dla miniatury YouTube 1280×720 renderują czytelny blueprint bez wywołania Qwen. |
| Kontrola typów TypeScript (`npm run lint`) | Linux | **PASS** | Brak błędów kompilacji i typów TS (`tsc --noEmit`). |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | Linux | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | Linux | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw testów Andy Bridge (`npm run test:andy`) | **Linux + Mock Engine (Pydantic)** | **MOCK PASS** | 20 regresji + 12 FIX-08 + 9 FIX-02 + 9 FIX-03 + 9 FIX-04 + 16 scenariuszy **LUMINA-ANDY-02** (rejestr narzędzi, 64-bin `PhotographyContext`, 12/12 poleceń autonomicznych z `evaluateAndySemanticQuality()`, 3 testy negatywne). |
| Zestaw testów Creative Agent (`npm run test:creative`) | **Linux + Headless Harness** | **HEADLESS/MOCK PASS** | Wszystkie 8 zestawów testowych obejmujących Task Router, walidację DAG, scenariusze 1–11 z Zadania 7 (m.in. zamiana tła na `#1D4ED8`, pominięcie BiRefNet przy masce, `AbortSignal`, rollback po błędzie kroku 2, 1 wspólny krok Undo/Redo, nienaruszony oryginał, `STALE_STATE`, `DUPLICATE_REQUEST`, tryb offline oraz kompletną telemetrię). |
| GitHub Actions Windows (`windows-installer.yml`) | GitHub CI (`windows-latest`) | **NOT TESTED — PENDING PUSH** | Wymaga wypchnięcia zmian do GitHub i uruchomienia workflow. |
| Scenariusz *"Zamień tło na niebieskie i dopasuj oświetlenie postaci"* w `PhotoClip Pro.exe` z żywym BiRefNet WebGPU i żywym Qwen | **Laptop Windows 11 / GPU** | **NOT TESTED** | Test bezgłowy z zamockowanym adapterem BiRefNet **nie potwierdza** szybkości WebGPU, jakości krawędzi maski ani rzeczywistego planowania żywego Qwen na RTX PRO 500. |
| Żywy Qwen (`qwen3.5-9b-heretic`) dla 12 poleceń autonomicznych (`scripts/test-andy-acceptance-qwen.ps1`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | Test mockowy **nie zastępuje** rzeczywistego testu jakości odpowiedzi Qwen na Windows 11 / RTX PRO 500. |
| Niezależny audyt `vision.describe` (`scripts/audit-andy-vision.ps1`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | W Etapie 1 utrzymany bezpieczny tryb przejściowy `histogram_and_metadata_only` (`image_attached: false`). |

---

## 2. Co dokładnie zostało przetestowane lokalnie (Headless / Mock Engine)

1. **`npm run test:creative` (`scripts/test-andy-creative-agent.ts`) — `HEADLESS/MOCK PASS` (8/8 zestawów)**:
   - Task Router (`routePhotographyTask`) oraz ścisła lista narzędzi v3 (`getCreativeAgentExecutableToolNames()`) i flagi `availableInCreativeAgentV3` / `implementedInBlueprintOnly` dla `templates_and_presets`, `crop_and_framing`, `text_overlay`.
   - Walidacja planu DAG przed uruchomieniem (odrzucenie `background_replace` bez istniejącej maski ani kroku `birefnet_segmentation`).
   - Wszystkie 11 scenariuszy Zadania 7: pełna zamiana tła na niebieskie + dopasowanie oświetlenia postaci, automatyczne pominięcie BiRefNet przy istniejącej masce (`birefnetMs=0`), anulowanie (`AbortSignal`) w trakcie segmentacji z rollbackiem, rollback po błędzie kroku 2, odrzucenie podglądu bez modyfikacji historii Undo, zatwierdzenie jako **1 wspólny krok Undo**, pojedyncze Undo/Redo całego planu, nienaruszony oryginał, blokada `DUPLICATE_REQUEST`, praca offline + ochrona `STALE_STATE` oraz kompletna telemetria wykonania.
2. **`npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS`**:
   - Zweryfikowano wszystkie wcześniejsze scenariusze regresji (20/20), FIX-08 (12/12), FIX-02 (9/9), FIX-03 (9/9), FIX-04 (9/9) oraz 16 scenariuszy **LUMINA-ANDY-02**.
3. **`npm run test:mcp` i `node scripts/verify-packaged-mcp.mjs` — `PASS` (10/10)** oraz **`npm run build:desktop` — `PASS`**.

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

- Rzeczywistej segmentacji **BiRefNet WebGPU** na zdjęciach portretowych w `PhotoClip Pro.exe` na laptopie Windows 11 (RTX PRO 500 Blackwell) oraz realnego czasu i użycia VRAM dla sekwencji *"Zamień tło na niebieskie i dopasuj oświetlenie postaci"*.
- Rzeczywistej jakości interpretacji 12 poleceń fotograficznych przez żywy model `qwen3.5-9b-heretic` w Ollama na laptopie Windows 11 (`scripts/test-andy-acceptance-qwen.ps1`).
- Obsługi, jakości opisów, czasu inferencji i zużycia VRAM dla `vision.describe` w żywym Andy AI Engine 0.7.0 (`scripts/audit-andy-vision.ps1`).
- Współpracy z `kadra` (`siglip2-base-patch16-224` / `vision.classify`) na 6 GB VRAM RTX PRO 500 Blackwell oraz szyfrowania DPAPI `safeStorage` w `PhotoClip Pro.exe`.
