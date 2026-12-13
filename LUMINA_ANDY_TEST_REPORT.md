# LUMINA-ANDY-01 / 02 / 03 / 03-FIX-01 — Raport weryfikacji i testów

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, React 19 headless DOM shim, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0, bez Ollama oraz bez żywego WebGPU BiRefNet w przeglądarce Electron).

## 1. Podsumowanie statusów — rozdzielenie testów mockowych, integracji React i Windows/GPU

| Obszar | Środowisko | Status | Szczegóły |
|---|---|---|---|
| **LUMINA-ANDY-03-FIX-01**: Zamrożony `postPreviewSnapshot` i maszyna stanów transakcji (`IDLE→EXECUTING→PREVIEW_READY→COMMITTING→COMMITTED`) | Linux / kod | **IMPLEMENTED** | `src/shared/creativeAgentContract.ts` + `src/engine/planExecutor.ts` + `src/engine/creativeBrowserAdapter.ts`: głębokie zamrożenie `postPreviewSnapshot` przed udostępnieniem podglądu, terminalny status `COMMITTED` blokujący jakikolwiek rollback, idempotentne podwójne zatwierdzenie i ochrona międzyprojektowa. |
| **LUMINA-ANDY-03-FIX-01**: Kontroler transakcji React (`useCreativeTransactionController.ts`) i naprawa `src/App.tsx` | Linux / kod | **IMPLEMENTED** | Wyeliminowano fałszywy `STALE_STATE` rollback podczas `handleCommitCreativePreview`, rozdzielono aktywną sesję podglądu od ostatniego raportu UI (`andyLastCreativeReport`), zablokowano autozapis niezakończonego podglądu roboczego, zsynchronizowano `runtimeSnapshotRef` przy `Undo`/`Redo`/przełączaniu projektu i dodano diagnostykę RAM transakcji w `AndyAssistantPanel.tsx`. |
| **LUMINA-ANDY-03 / 02 / FIX-02..04**: Silniki REST, walidacja Zod, Task Router, DAG, `PhotographyToolRegistry`, `PhotographyContext` | Linux / kod | **IMPLEMENTED** | Zachowane bez zmian w logice Qwen, promptach, Task Routerze, BiRefNet ani doborze korekcji. |
| Kontrola typów TypeScript (`npm run lint`) | Linux | **PASS** | Brak błędów kompilacji i typów TS (`tsc --noEmit`). |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | Linux | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | Linux | **PASS** | Wszystkie 10/10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw testów Andy Bridge (`npm run test:andy`) | **Linux + Mock Engine (Pydantic)** | **MOCK PASS** | 20 regresji + 12 FIX-08 + 9 FIX-02 + 9 FIX-03 + 9 FIX-04 + 16 scenariuszy **LUMINA-ANDY-02** zaliczone. |
| Zestaw testów Creative Agent (`npm run test:creative`) | **Linux + Headless Harness** | **HEADLESS/MOCK PASS** | 9/9 zestawów: Task Router, DAG, scenariusze 1–11 Zadania 7 oraz test **FIX-01** (zamrożony `postPreviewSnapshot`, terminalny `COMMITTED`, idempotencja, diagnostyka RAM). |
| Integracyjne testy React (`npm run test:creative:react`) | **Linux + React 19 (`createRoot` + `act`)** | **REACT INTEGRATION PASS** | 12/12 scenariuszy na prawdziwym `useCreativeTransactionController`, `createBrowserCreativeToolAdapter`, `CreativePlanExecutor`, `LuminaCommandEngine`, efektach `useEffect` i autozapisie (w tym brak cofania po zatwierdzeniu, brak fałszywego `STALE_STATE`, `Undo`/`Redo`, podwójne kliknięcie, zmiana panelu/projektu, brak autozapisu stanu roboczego i ponowne otwarcie projektu). |
| GitHub Actions Windows (`windows-installer.yml`) | GitHub CI (`windows-latest`) | **NOT TESTED — PENDING PUSH** | Wymaga wypchnięcia zmian do GitHub i uruchomienia workflow budującego `PhotoClip Pro Setup *.exe`. |
| Zatwierdzenie rezultatu (`Zastosuj`), pojedyncze `Undo`/`Redo`, stabilność i wydajność w `PhotoClip Pro.exe` | **Laptop Windows 11 / GPU** | **NOT TESTED** | Wymaga potwierdzenia przez użytkownika na docelowym laptopie Windows 11 z żywym BiRefNet WebGPU i Qwen (`qwen3.5-9b-heretic`). Status **USER ACCEPTANCE PASS** pozostaje zablokowany do czasu testu użytkownika. |
| Żywy Qwen (`scripts/test-andy-acceptance-qwen.ps1`) i audyt `vision.describe` (`scripts/audit-andy-vision.ps1`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | Test mockowy/headless nie zastępuje testu żywego modelu i GPU. |

---

## 2. Zdiagnozowana przyczyna regresji po zatwierdzeniu („obraz wrócił do pozycji z początku”)

1. **Wyścig `useEffect` `STALE_STATE` podczas `handleCommitCreativePreview`**: zatwierdzenie planu aktualizowało `stateRevisionRef` oraz `historyIdxRef` w chwili, gdy `andyPhaseRef` nadal wskazywało `'awaiting-approval'`, a `andyExpectedStateRef` nadal trzymało sprzed-commitowe `{ stateRevision, historyIndex }`. Efekt `STALE_STATE` natychmiast wywoływał `discardPreview(...)` i przywracał `prePreviewSnapshot`.
2. **Brak rozróżnienia aktywnej sesji od zakończonego raportu**: po zatwierdzeniu `andyCreativePreviewRef.current` nadal przechowywało zakończoną sesję, przez co zamknięcie panelu Andy AI, anulowanie lub rozpoczęcie kolejnego polecenia mogło wywołać `discardPreview`.
3. **Brak zamrożonego `postPreviewSnapshot` oraz niespójność `runtimeSnapshotRef` przy `Undo`/`Redo`/autozapisie**: commit odczytywał bieżący stan runtime i re-klonował obiekt (powodując podwójne podbicie `stateRevisionRef`), a `handleUndo`/`handleRedo` nie aktualizowały synchronicznie `runtimeSnapshotRef`.

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

- Rzeczywistej pracy `PhotoClip Pro.exe` na Windows 11 (zatwierdzenia planu z żywym **BiRefNet WebGPU** i żywym **Qwen** na RTX PRO 500 Blackwell, wizualnej weryfikacji maski, tła oraz `Undo`/`Redo` w oknie Electron).
- Budowania instalatora Windows w GitHub Actions (`PENDING PUSH`).
- Audytu `vision.describe`, 12 poleceń Qwen na żywym Engine (`test-andy-acceptance-qwen.ps1`) oraz szyfrowania DPAPI `safeStorage`.
