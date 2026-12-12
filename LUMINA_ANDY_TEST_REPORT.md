# LUMINA-ANDY-01 / LUMINA-ANDY-02 — Raport weryfikacji i testów

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0, bez lokalnych źródeł Engine oraz bez Ollama).

## 1. Podsumowanie statusów — rozdzielenie testów mockowych od Windows/GPU

| Obszar | Środowisko | Status | Szczegóły |
|---|---|---|---|
| Korekta kontraktów REST (`JobDescriptorResponse`, `JobResultResponse`, `InferenceExecuteResponse`, `TIMED_OUT`) | Linux / kod | **IMPLEMENTED** | `server/andyEngineClient.ts` oraz `src/shared/andyEngineContract.ts` walidują pełną strukturę `JobResultResponse.result` i potwierdzają `inferenceConfirmed=true` dopiero po sukcesie. |
| Separacja `metrics`, diagnostyka pre-Zod oraz adaptacyjny polling / obsługa HTTP 429 (FIX-03 + FIX-04) | Linux / kod | **IMPLEMENTED** | `separateAndyOutputAndMetrics()`, RAM-only diagnostyka pre-Zod z sanityzacją, polling 1500/2000/3500/5000 ms, bufor statusu 20 s, single-flight oraz rozróżnianie HTTP 429 zachowane w pełni. |
| **LUMINA-ANDY-02**: Autonomia fotograficzna (`autonomous_photography_assistant`), `decision_policy`, `intensity_scale` oraz 6 przykładów Qwen | Linux / kod | **IMPLEMENTED** | `src/shared/andyEngineContract.ts`, `server/andyEngineRoutes.ts` i `src/components/AndyAssistantPanel.tsx` przekazują spójną politykę: polecenia opisowe nie żądają liczb i dobierają bezpieczne korekty `delta`. |
| **LUMINA-ANDY-02**: `PhotographyContext` (64-kubełkowy histogram + kompozycja + detekcja twarzy bez PII/obrazów) | Linux / kod | **IMPLEMENTED** | `buildPhotographyContext()` i `src/App.tsx` wyliczają statystyki tonalne i barwne z bieżącego płótna (`analysis_scope: "histogram_and_metadata_only"`, `image_attached: false`). |
| **LUMINA-ANDY-02**: `PhotographyToolRegistry` (21 narzędzi Luminy z ścisłą bramką v1) | Linux / kod | **IMPLEMENTED** | `src/shared/photographyToolRegistry.ts`: pełny rejestr narzędzi (BiRefNet, GrabCut, NAFNet, maski, retusz, Studio Relight, tła, warstwy, napisy, kadrowanie, szablony, renowacja, Gemini, eksport); wykonywalne w v1 wyłącznie `apply_adjustments`, `undo`, `redo`. |
| **LUMINA-ANDY-02**: Skrypty audytu wizualnego i akceptacji Qwen (`audit-andy-vision.ps1`, `test-andy-acceptance-qwen.ps1`) + dokumentacja (`LUMINA_ANDY_VISION_AUDIT.md`, `LUMINA_ANDY_ARCHITECTURE_ROADMAP.md`) | Linux / PowerShell + Docs | **IMPLEMENTED** | Ściśle READ-ONLY audyt `vision.describe` bez zmian RBAC/Engine/Ollama/Kadra oraz skrypt 12+2 poleceń dla żywego Qwen. |
| Kontrola typów TypeScript (`npm run lint`) | Linux | **PASS** | Brak błędów kompilacji i typów TS. |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | Linux | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | Linux | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw testów Andy Bridge (`npm run test:andy`) | **Linux + Mock Engine (Pydantic)** | **MOCK PASS** | 20 regresji + 12 FIX-08 + 9 FIX-02 + 9 FIX-03 + 9 FIX-04 + 16 scenariuszy **LUMINA-ANDY-02** (rejestr narzędzi, 64-bin `PhotographyContext`, 12/12 poleceń autonomicznych z `evaluateAndySemanticQuality()`, 3 testy negatywne). |
| GitHub Actions Windows (`windows-installer.yml`) | GitHub CI (`windows-latest`) | **NOT TESTED — PENDING PUSH** | Wymaga wypchnięcia zmian do GitHub i uruchomienia workflow. |
| Żywy Qwen (`qwen3.5-9b-heretic`) dla 12 poleceń autonomicznych (`scripts/test-andy-acceptance-qwen.ps1`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | Test mockowy **nie zastępuje** rzeczywistego testu jakości odpowiedzi Qwen na Windows 11 / RTX PRO 500. |
| Niezależny audyt `vision.describe` (`scripts/audit-andy-vision.ps1`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | W Etapie 1 utrzymany bezpieczny tryb przejściowy `histogram_and_metadata_only` (`image_attached: false`). |

---

## 2. Co dokładnie zostało przetestowane lokalnie (wyłącznie Mock Engine)

1. **`npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS`**:
   - Zweryfikowano wszystkie wcześniejsze scenariusze regresji (20/20), FIX-08 (12/12), FIX-02 (9/9), FIX-03 (9/9) oraz FIX-04 (9/9).
   - Zweryfikowano dodatkowo **LUMINA-ANDY-02**:
     - kompletność `PHOTOGRAPHY_TOOL_REGISTRY` (21 narzędzi) oraz bramkę `getAndyV1ExecutableToolNames() === ["apply_adjustments", "undo", "redo"]`;
     - wyliczanie `PhotographyContext` na syntetycznych 64-kubełkowych histogramach (`underexposed`, `overexposed`, `cool_cast`, `warm_cast`, clipping cieni i świateł) oraz wieloosobowej detekcji twarzy `FaceLandmarks` bez nazw plików, ścieżek i bajtów obrazu;
     - przepływ end-to-end 12 kryterialnych poleceń fotograficznych z oceną semantyczną `evaluateAndySemanticQuality()` oraz 1 atomowym krokiem Undo po zatwierdzeniu;
     - odrzucenie poleceń spoza v1 (*„Zamień tło na niebieskie”*), sprzecznych (*„Rozjaśnij i przyciemnij zdjęcie jednocześnie”*) oraz wykrywanie fałszywych deklaracji analizy wizualnej przy `image_attached=false`.
2. **`npm run test:mcp` i `node scripts/verify-packaged-mcp.mjs` — `PASS` (10/10)** oraz **`npm run build:desktop` — `PASS`**.

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

- Rzeczywistej jakości interpretacji 12 poleceń fotograficznych przez żywy model `qwen3.5-9b-heretic` w Ollama na laptopie Windows 11 (`scripts/test-andy-acceptance-qwen.ps1`).
- Obsługi, jakości opisów, czasu inferencji i zużycia VRAM dla `vision.describe` w żywym Andy AI Engine 0.7.0 (`scripts/audit-andy-vision.ps1`).
- Współpracy z `kadra` (`siglip2-base-patch16-224` / `vision.classify`) na 6 GB VRAM RTX PRO 500 Blackwell oraz szyfrowania DPAPI `safeStorage` w `PhotoClip Pro.exe`.
