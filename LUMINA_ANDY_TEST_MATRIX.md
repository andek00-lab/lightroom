# LUMINA-ANDY-01 / 02 / 03 / 03-FIX-01 — Macierz scenariuszy testowych

Legenda statusów:
- **IMPLEMENTED** — zaimplementowane w kodzie i zweryfikowane statycznie.
- **MOCK PASS** — sprawdzone automatycznie w `npm run test:andy` na prawdziwym serwerze Luminy + prawdziwym `LuminaCommandEngine` oraz lokalnym serwerze **Mock Andy AI Engine** (z walidacją Pydantic).
- **HEADLESS/MOCK PASS** — sprawdzone automatycznie w `npm run test:creative` w bezgłowym środowisku Node.js na prawdziwych modułach `TaskRouter`, `CreativePlanExecutor`, `LuminaCommandEngine` i zamockowanym adapterze BiRefNet/płótna.
- **REACT INTEGRATION PASS** — sprawdzone automatycznie w `npm run test:creative:react` na prawdziwych hookach React 19 (`createRoot` + `act` + `useCreativeTransactionController` + `createBrowserCreativeToolAdapter` + `CreativePlanExecutor` + `LuminaCommandEngine` + autozapis).
- **CI PASS** — wykonywane automatycznie w GitHub Actions (`.github/workflows/windows-installer.yml`).
- **WINDOWS/GPU PASS** — zweryfikowane na docelowym laptopie Windows 11 z żywym Andy AI Engine 0.7.0, Ollama i modelem `qwen3.5-9b-heretic`.
- **USER ACCEPTANCE PASS** — potwierdzone ręcznie przez użytkownika w `PhotoClip Pro.exe`.
- **NOT TESTED** — jeszcze niewykonane w danym środowisku.

| # | Scenariusz | Status w tym środowisku (Linux + Mock) | Test docelowy na Windows 11 / GPU |
|---|---|---|---|
| 1 | Autoryzacja klienta `lumina` Bearer + `/api/v1/info`, `/capabilities`, ścisłe `/routing/resolve` (`RESOLVED_EXECUTABLE`, rozróżnienie `model_load_state=unloaded` vs `inferenceConfirmed`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (`verify-andy-laptop.ps1`) |
| 2 | Poprawna struktura żądania REST v1 (`contract_version`, `request_id`, `client_app=lumina`, `app_context` jako JSON string bez `project_id`/`project_name`/`active_photo_name`, `think: false`, brak `reset`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 3 | Interpretacja polskiego polecenia fotograficznego przez `POST /api/v1/jobs` (`result_available=true`, `result.success=true`) + diagnostyczny `POST /api/v1/inference` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (żywy Qwen) |
| 4 | Walidacja schematu `output` oraz odrzucenie niepoprawnego JSON i `executed: true` (HTTP 502) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 5 | Odrzucenie nieznanego narzędzia, `reset` oraz nieuprawnionych akcji | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 6 | Odrzucenie błędnych wartości (`NaN`, `Infinity`, poza zakresem), mieszania `undo`+korekcji i sprzecznych trybów | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 7 | Rozróżnienie `set` vs `delta` oraz ujemna ciemna winieta (`vignette = -25`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 8 | Odrzucenie propozycji przez użytkownika (`Odrzuć` -> `USER_REJECTED`, zero mutacji, wpis w audycie) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 9 | Zatwierdzenie propozycji zmieniającej 2 parametry (`shadows` + `temperature`) -> 1 atomowy krok Undo | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 10 | Wykonanie `undo` i `redo` przez `LuminaCommandEngine` bez tworzenia nadmiarowych snapshotów | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 11 | Realne anulowanie zadania (`POST /api/v1/jobs/{id}/cancel`) i blokada anulowania cudzego zadania `kadra` (403 `JOB_NOT_OWNED`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 12 | Ignorowanie spóźnionej odpowiedzi po anulowaniu zadania przez użytkownika | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 13 | Zmiana projektu w trakcie inferencji -> stan `STALE_STATE` bez mutacji | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 14 | Zmiana parametrów zdjęcia w trakcie oczekiwania na akceptację -> stan `STALE_STATE`, brak nadpisania ręcznej korekty | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 15 | Ochrona przed duplikatem `request_id` (`DUPLICATE_REQUEST`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 16 | Niedostępny Andy AI Engine -> błąd `503 ENGINE_UNREACHABLE`, brak fallbacku do Gemini | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 17 | Brak wycieku tokenu Bearer w `/api/andy/status`, `/api/andy/config`, błędach, audycie i pliku na dysku (`safeStorage`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (DPAPI w Electron EXE) |
| 18 | Praca Andy AI przy wyłączonym MCP (`enabled=false`) oraz ignorowanie `skipApproval: true` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| 19 | Istniejący Lumina AI Bridge (MCP, 8 narzędzi) całkowicie nienaruszony | **MOCK PASS** + `npm run test:mcp` PASS | **NOT TESTED** (`verify-packaged-mcp.mjs --packaged`) |
| 20 | Ręczna edycja UI działa normalnie przy wyłączonym lub odłączonym Andy AI Engine | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N1 | `payload.app_context` wysłane jako obiekt -> HTTP 422 z Mock Engine (weryfikacja regresji FIX-02) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N2 | `client_app` wysłane w `/api/v1/routing/resolve` -> HTTP 422 z Mock Engine (weryfikacja FIX-03) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N3 | Brak `decision_status` w `RoutingResolveResponse` -> brak gotowości modelu (`routingReady=false`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N4 | `inference_ready = false` w `RoutingResolveResponse` -> brak gotowości modelu | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N5 | Niezgodny `selected_model_id` w `RoutingResolveResponse` -> brak gotowości modelu | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N6 | `fallback_used = true` w `RoutingResolveResponse` -> brak gotowości modelu | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N7 | `result.success = false` dla zadania `completed` -> błąd inferencji (`ENGINE_INFERENCE_FAILED`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N8 | `result_available = false` przy `status = completed` -> brak przedwczesnego pobrania `/result` i brak `completed` w UI | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N9 | Niepoprawny wpis RBAC `[clients.lumina]` zamiast `[[clients]]` wykryty i odrzucony | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N10 | Jawne pole `token` lub `raw_token` w `clients.toml` wykryte i odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N11 | Brak naruszenia sekcji `kadra` przy walidacji schematu TOML `[[clients]]` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| N12 | Przekierowanie HTTP 302 do zewnętrznego hosta odrzucone przez `AndyEngineClient` (`REDIRECT_BLOCKED`) oraz usunięty bypass nieloopbackowy | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-1 | Prawidłowy zagnieżdżony wynik `JobResultResponse { contract_version, job, result_available: true, result }` (`JobDescriptorResponse` bez `result_available`) -> `PASS` i ustawienie `inferenceConfirmed=true` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-2 | Płaski wynik zamiast `JobResultResponse` w `/result` -> `FAIL` (502 `INVALID_JOB_RESULT_CONTRACT`), `inferenceConfirmed=false` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-3 | `JobResultResponse.result_available = false` -> brak wykonania (`expired`, `RESULT_UNAVAILABLE`), `inferenceConfirmed=false` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-4 | `JobResultResponse.result = null` przy `result_available = true` -> brak wykonania (502 `EMPTY_JOB_RESULT`), `inferenceConfirmed=false` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-5 | `result.success = false` w zagnieżdżonym `InferenceExecuteResponse` -> `FAIL` (502 `ENGINE_INFERENCE_FAILED`), `inferenceConfirmed=false` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-6 | Niezgodny `request_id` w zagnieżdżonym `result` -> `FAIL` (502 `REQUEST_ID_MISMATCH`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-7 | Niezgodny `job_id` w zagnieżdżonym `result` -> `FAIL` (502 `JOB_ID_MISMATCH`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-8 | Niezgodny `model_id` lub `capability_id` w zagnieżdżonym `result` -> `FAIL` (502 `MODEL_ID_MISMATCH` / `CAPABILITY_MISMATCH`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F2-9 | Status `TIMED_OUT` z `GET /api/v1/jobs/{job_id}` -> obsłużony jako `timed_out` (`JOB_TIMED_OUT`) bez próby pobrania `/result` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-1 | Poprawna odpowiedź z metadanymi `output.metrics` -> `PASS`, separacja `metrics` bez `.passthrough()` i bez `z.any()` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-2 | Nieznana nazwa narzędzia (`name: "set_exposure"`) -> odrzucone (`502 INVALID_OUTPUT_SCHEMA`), pełna lista `zodErrors` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-3 | Brak pola `name` w `proposed_actions[0]` -> odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-4 | Pole `action` zamiast `name` w `proposed_actions[0]` -> odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-5 | Brak obiektu `arguments` w `proposed_actions[0]` -> odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-6 | Nieznany parametr korekcji (`unknown_slider`) -> odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-7 | Wartość poza zakresem (`exposure: 99`) -> odrzucone | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-8 | Diagnostyka pre-Zod: domyślnie wyłączona (`false`), włączona tylko w RAM (brak zapisu na dysk), raport z 12 polami i wszystkimi `zodErrors` bez tokenów, nagłówków, PII, nazw plików/ścieżek i obrazów | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F3-9 | Zero mutacji `lightroom`, historii Undo/Redo oraz `stateRevision` po odrzuceniu nieprawidłowej odpowiedzi | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-1 | Buforowanie statusu 20 s, deduplikacja single-flight (5 równoległych `?force=1` -> 1 sonda Engine) oraz przełącznik diagnostyki RAM (0 zapytań do Engine) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-2 | Unieważnienie cache przy zmianie URL/tokenu/modelu | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-3 | Pominięcie `/api/v1/info`, `/capabilities`, `/routing/resolve` podczas aktywnego zadania (`activeJob`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-4 | HTTP 429 dla `/api/v1/info` -> stan `rate-limited` z polskim komunikatem, oknem cooldown, `statusStale=true` oraz zachowaniem ostatniego potwierdzonego `modelReady=true` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-5 | Rozróżnianie HTTP 429 (`RATE_LIMITED`, `RATE_LIMIT_MAX_ACTIVE_JOBS`, `RATE_LIMIT_QUEUE_OVERLOADED`) z `Retry-After` oraz brak auto-retry `POST /api/v1/jobs` | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-6 | Budżet adaptacyjnego pollingu (1500/2000/3500/5000 ms): inferencja 10 s (<=8), 30 s (<=15), 45 s (<=18) oraz 3 kolejne polecenia w oknie 60 req/60s bez HTTP 429 | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (żywy Qwen 45 s) |
| F4-7 | HTTP 429 w trakcie pollingu (`Retry-After: 1`) -> bezpieczne wznowienie po oknie czasu bez duplikatu `POST /jobs`, z 1 krokiem Undo | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-8 | HTTP 429 podczas anulowania -> zachowanie `jobId` (`cancelPending=true`), ponowienie anulowania zwraca `confirmed=true` i `activeJob=null` (zero osieroconych zadań) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| F4-9 | Zachowanie pełnego raportu diagnostycznego FIX-03 po przejściu przez obsługę HTTP 429 (FIX-04) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** |
| A2-1 | `PhotographyToolRegistry`: pełna inwentaryzacja 21 modułów Luminy oraz ścisła bramka v1 (`getAndyV1ExecutableToolNames()` === `["apply_adjustments", "undo", "redo"]`) | **MOCK PASS** (`test-andy-bridge.ts`) | — (logika deterministyczna) |
| A2-2 | `buildPhotographyContext()`: wyliczenie 64-kubełkowego histogramu (`underexposed`, `overexposed`, `cool_cast`, `warm_cast`, clipping) + detekcja wielu twarzy przy `image_attached=false` i zerowym wycieku PII/nazw plików | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (żywe płótno Electron) |
| A2-3..14 | 12 kryterialnych poleceń autonomicznych (Zadanie 6): `Ociepl zdjęcie.`, `Lekko rozjaśnij zdjęcie.`, `Usuń głębokie cienie.`, `Zdjęcie jest za ciemne.`, `Kolory są zbyt intensywne.`, `Zrób zdjęcie trochę bardziej wyraziste.`, `Popraw zdjęcie.`, `Nadaj zdjęciu bardziej naturalne kolory.`, `Dodaj delikatną winietę.`, `Ustaw ekspozycję na -0,5 EV.`, `Cofnij ostatnią zmianę.`, `Ponów.` — weryfikacja semantyczna + 1 atomowy krok Undo | **MOCK PASS** (`test-andy-bridge.ts` z Mock Engine) | **NOT TESTED** (`scripts/test-andy-acceptance-qwen.ps1` z żywym Qwen) |
| A2-15 | Kontrola semantyczna poleceń spoza v1 (`Zamień tło na niebieskie.`) i sprzecznych (`Rozjaśnij i przyciemnij zdjęcie jednocześnie.`) -> bezpieczne `clarification`, brak mutacji | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (`test-andy-acceptance-qwen.ps1`) |
| A2-16 | Wykrycie fałszywej deklaracji analizy wizualnej (`image_attached=false`) przez `evaluateAndySemanticQuality()` oraz audyt `vision.describe` (`audit-andy-vision.ps1`) | **MOCK PASS** (`test-andy-bridge.ts`) | **NOT TESTED** (`scripts/audit-andy-vision.ps1`) |
| A3-0 | **LUMINA-ANDY-03**: Task Router (`deterministic` 0 wywołań Qwen, `automatic-photo` 1 wywołanie Qwen, `creative-plan`, `creative-studio-blueprint` 1280×720 dla YouTube) + bramka narzędzi v3 (`getCreativeAgentExecutableToolNames()`) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-DAG | Walidacja DAG planu przed wykonaniem: blokada `background_replace` bez istniejącej maski ani kroku `birefnet_segmentation` | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | — (logika deterministyczna) |
| A3-1 | Zadanie 7 #1: Pełny scenariusz *"Zamień tło na niebieskie i dopasuj oświetlenie postaci"* (segmentacja -> tło `#1D4ED8` -> oświetlenie postaci -> podgląd roboczy) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (żywy BiRefNet WebGPU + żywy Qwen na RTX PRO 500) |
| A3-2 | Zadanie 7 #2: Zamiana tła bez ponownej segmentacji BiRefNet (`status=skipped`, `birefnetMs=0`) gdy maska obiektu już istnieje | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (żywe płótno Electron) |
| A3-3 | Zadanie 7 #3: Anulowanie (`AbortSignal`) w trakcie segmentacji BiRefNet + czysty rollback stanu roboczego | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (żywy BiRefNet WebGPU) |
| A3-4 | Zadanie 7 #4: Błąd w kroku 2 (`background_replace`) automatycznie cofa zmiany z kroku 1 (rollback stanu roboczego) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** |
| A3-5 | Zadanie 7 #5: Odrzucenie podglądu roboczego (`discardPreview`) przywraca stan bez zmiany projektu i historii Undo | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-6 | Zadanie 7 #6: Zatwierdzenie planu (`commitPreview`) tworzy dokładnie **1 wspólny krok Undo** + blokada `DUPLICATE_REQUEST` przy powtórzeniu | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-7 | Zadanie 7 #7: Pojedyncze `Undo` cofa jednocześnie maskę, tło `#1D4ED8` oraz dopasowanie oświetlenia | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-8 | Zadanie 7 #8: Pojedyncze `Redo` przywraca cały zatwierdzony rezultat (maska + tło + oświetlenie) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-9 | Zadanie 7 #9: Oryginalne zdjęcie źródłowe (`activePhoto.src` / `imageSrc`) pozostaje nienaruszone | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** |
| A3-10 | Zadanie 7 #10 + `STALE_STATE`: Edycja ręczna i komendy deterministyczne działają offline bez Engine, a zmiana ręczna w trakcie podglądu wyzwala `STALE_STATE` | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| A3-11 | Zadanie 7 #11: Zbieranie kompletnej telemetrii (`contextBuildMs`, `qwenInferenceMs`, `planValidationMs`, `birefnetMs`, `previewRenderMs`, `totalMs`, `qwenCallCount`, `vramInfo`) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts`) | **NOT TESTED** (pomiar realnego czasu RTX PRO 500 + WebGPU) |
| A3-12 | **FIX-01**: Zamrożony `postPreviewSnapshot`, maszyna stanów (`IDLE→EXECUTING→PREVIEW_READY→COMMITTING→COMMITTED`), terminalna blokada rollbacku po `COMMITTED` oraz diagnostyka RAM (`CreativeTransactionDiagnostics`) | **HEADLESS/MOCK PASS** (`test-andy-creative-agent.ts` #9) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-1 | Scenariusz React #1: Wykonanie planu wieloetapowego -> `PREVIEW_READY` + zamrożenie `postPreviewSnapshot` bez zmiany historii Undo | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #1) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-2 | Scenariusz React #2: Zatwierdzenie rezultatu (`Zastosuj`) i brak powrotu obrazu do stanu początkowego po kolejnych rerenderach Reacta | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #2) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-3 | Scenariusz React #3: Brak automatycznego `STALE_STATE` rollback przy własnej zmianie `stateRevision` i `historyIndex` podczas commita | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #3) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-4 | Scenariusz React #4: Rozpoczęcie kolejnego polecenia Andy AI po zatwierdzeniu nie cofa wcześniej zatwierdzonych zmian | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #4) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-5 | Scenariusz React #5: Zamknięcie / przełączenie panelu Andy AI po zatwierdzeniu nie cofa zmian; raport pozostaje w osobnym stanie UI | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #5) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-6 | Scenariusz React #6: Pojedyncze `Undo` przywraca dokładny `prePreviewSnapshot` (bez maski, pierwotne tło i oświetlenie) | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #6) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-7 | Scenariusz React #7: Pojedyncze `Redo` przywraca dokładny `postPreviewSnapshot` (maska + tło `#1D4ED8` + oświetlenie) | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #7) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-8 | Scenariusz React #8: Ochrona przed podwójnym kliknięciem „Zastosuj” (równoległym i kolejnym) -> dokładnie 1 wspólny krok Undo | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #8) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-9 | Scenariusz React #9: Odrzucenie niezatwierdzonego podglądu przywraca `prePreviewSnapshot` bez zmiany historii Undo | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #9) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-10 | Scenariusz React #10: Przełączenie projektu podczas aktywnego podglądu (`PREVIEW_READY`) wyzwala `STALE_STATE` bez nadpisania nowego projektu starym snapshotem | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #10) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-11 | Scenariusz React #11: Brak autozapisu podglądu roboczego (`EXECUTING`/`PREVIEW_READY`); autozapis dopiero po `COMMITTED` | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #11) | **NOT TESTED** (`PhotoClip Pro.exe`) |
| F01-12 | Scenariusz React #12: Ponowne otwarcie zapisanego projektu wiernie przywraca maskę, tło i korekcje | **REACT INTEGRATION PASS** (`test-andy-creative-react.ts` #12) | **NOT TESTED** (`PhotoClip Pro.exe`) |
