# LUMINA-ANDY-01 — Raport weryfikacji i testów (FIX-02 + FIX-03 + FIX-04)

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0, bez lokalnych źródeł Engine oraz bez Ollama).

## 1. Podsumowanie statusów — rozdzielenie testów mockowych od Windows/GPU

| Obszar | Środowisko | Status | Szczegły |
|---|---|---|---|
| Korekta kontraktów REST (`JobDescriptorResponse`, `JobResultResponse`, `InferenceExecuteResponse`, `TIMED_OUT`) | Linux / kod | **IMPLEMENTED** | `server/andyEngineClient.ts` oraz `src/shared/andyEngineContract.ts` nie czytają już `result_available` z `JobDescriptorResponse`, walidują zagnieżdżone `JobResultResponse.result` (z `request_id`, `job_id`, `capability_id`, `model_id`), i ustawiają `inferenceConfirmed=true` dopiero po sukcesie. |
| Separacja `metrics`, doprecyzowanie `app_context` (Przykłady A/B/C) oraz diagnostyka pre-Zod (FIX-03) | Linux / kod | **IMPLEMENTED** | `separateAndyOutputAndMetrics()` oddziela `metrics` od ścisłego 5-polowego schematu bez `.passthrough()`/`z.any()`, zbiera wszystkie `zodErrors`, a opcjonalna sekcja „Diagnostyka Andy AI” (domyślnie OFF, wyłącznie RAM, sanityzacja sekretów/PII/ścieżek/obrazów) prezentuje i kopiuje pełny raport pre-Zod. |
| Adaptacyjny polling, cache statusu 20 s, obsługa HTTP 429 oraz potwierdzane anulowanie (FIX-04) | Linux / kod | **IMPLEMENTED** | `src/App.tsx`, `server/andyEngineClient.ts`, `server/andyEngineRoutes.ts` i `src/components/AndyAssistantPanel.tsx`: polling 1500/2000/3500/5000 ms, brak auto-retry `POST /jobs`, rozróżnianie 429 (`RATE_LIMITED`, `RATE_LIMIT_MAX_ACTIVE_JOBS`, `RATE_LIMIT_QUEUE_OVERLOADED`) z `Retry-After`, stan UI `rate-limited` z zachowaniem ostatniego potwierdzonego modelu, buforowanie statusu + single-flight, brak odpytywania `/info` w trakcie aktywnego zadania oraz zachowanie `jobId` do potwierdzonego anulowania. |
| Konfigurator RBAC Admin API i wyłączenie auto-edycji TOML (`scripts/configure-andy-rbac.ps1`) | Linux / PowerShell (review) | **IMPLEMENTED** | Odczyt `new_token` na `/rotate`, dokładna równość `permissions`, sprawdzenie `enabled=true` i `revoked=false`, ograniczenie Admin API do `127.0.0.1` + blokada przekierowań, wyłączona automatyczna modyfikacja `clients.toml` dla bezpieczeństwa `kadra`. |
| Skrypt weryfikacji laptopa + SigLIP 2 (`scripts/verify-andy-laptop.ps1`) | Linux / PowerShell (review) | **IMPLEMENTED** | Obsługa `JobResultResponse`, `TIMED_OUT`, anulowanie własnych aktywnych zadań Luminy i Kadry po timeout, brak podstawiania `model_id`/`device_used`, payload `siglip2-base-patch16-224` (`image_base64` albo `image_path` + `labels`). |
| Kontrola typów TypeScript (`npm run lint`) | Linux | **PASS** *(po finalnej weryfikacji)* | Brak błędów kompilacji i typów TS. |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | Linux | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | Linux | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw testów Andy Bridge (`npm run test:andy`) | **Linux + Mock Engine (Pydantic)** | **MOCK PASS** | 20 scenariuszy regresji + 12 testów FIX-08 + 9 testów FIX-02 + 9 testów FIX-03 + 9 testów FIX-04 przeszły na prawdziwym serwerze Luminy, prawdziwym `LuminaCommandEngine` oraz lokalnym serwerze **Mock Andy AI Engine**. |
| GitHub Actions Windows (`windows-installer.yml`) | GitHub CI (`windows-latest`) | **NOT TESTED — PENDING PUSH** | Wymaga wypchnięcia zmian do GitHub i uruchomienia workflow. |
| Żywy Andy AI Engine 0.7.0 + Ollama (`qwen3.5-9b-heretic`) + `kadra` (`siglip2-base-patch16-224` / `vision.classify`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | Wymaga testu na docelowym laptopie Windows 11 z żywym modelem Qwen (polecenia A/B/C + weryfikacja ewentualnych opcji generacji w `adapter.py`). |
| Instalator Windows `.exe`, szyfrowanie DPAPI `safeStorage` w Electron oraz UAT UI | **Laptop Windows 11** | **NOT TESTED** | Wymaga pobrania artefaktu z GitHub Actions i testu na Windows 11. |

---

## 2. Co dokładnie zostało przetestowane lokalnie (wyłącznie Mock Engine)

1. **`npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS`**:
   - Mock endpointu `GET /api/v1/jobs/{job_id}` zwraca `JobDescriptorResponse` **bez** pola `result_available` (w tym status `TIMED_OUT`).
   - Mock endpointu `GET /api/v1/jobs/{job_id}/result` zwraca strukturę `JobResultResponse { contract_version, job, result_available, result }`.
   - Zweryfikowano wszystkie scenariusze kontraktu FIX-02 (9/9), FIX-08 (12/12), regresji (20/20), FIX-03 (9/9) oraz FIX-04 (9/9):
     - separacja `output.metrics` od 5-polowego schematu operacji;
     - obecność `response_format` oraz przykładów A/B/C w `payload.app_context`;
     - odrzucanie nieznanej nazwy narzędzia, braku `name`, `action` zamiast `name`, braku `arguments`, nieznanych suwaków oraz wartości poza zakresem ze zwróceniem pełnej listy `zodErrors`;
     - diagnostyka pre-Zod domyślnie wyłączona (`false`), wyłącznie w pamięci RAM (brak zapisu na dysk), oczyszczona z tokenów, nagłówków, PII, nazw plików/ścieżek oraz obrazów `data:image/...`;
     - zero mutacji `lightroom`, historii Undo/Redo oraz `stateRevision` po odrzuceniu;
     - adaptacyjny polling (1500/2000/3500/5000 ms) mieszczący się w limicie 60 req/60s dla 10 s (<=8), 30 s (<=15), 45 s (<=18) i 3 kolejnych poleceń;
     - buforowanie statusu 20 s, single-flight (5 równoległych `?force=1` -> 1 sonda), pomijanie `/info`/`/capabilities`/`/routing/resolve` przy aktywnym zadaniu oraz brak zapytań do Engine przy przełączaniu diagnostyki RAM;
     - rozróżnianie HTTP 429 (`RATE_LIMITED`, `RATE_LIMIT_MAX_ACTIVE_JOBS`, `RATE_LIMIT_QUEUE_OVERLOADED`) z `Retry-After`, brak auto-retry `POST /jobs`, stan UI `rate-limited` z zachowaniem potwierdzonego modelu oraz zachowanie `jobId` do potwierdzonego anulowania (zero osieroconych zadań).
2. **`npm run test:mcp` i `node scripts/verify-packaged-mcp.mjs` — `PASS` (10/10)**:
   - Potwierdzono nienaruszony stan istniejącego mostu MCP (8 narzędzi, `stdio` i `Streamable HTTP`).

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

- Rzeczywistych źródeł Andy AI Engine (`D:\AndyAI\Engine\Andy-AI-Engine-source\AndyAIEngine`), w tym `adapters/ollama/adapter.py` (z tego powodu nie zgadywano niezweryfikowanych opcji generacji w `payload`, zachowano `think: false`), adaptera `specialist` (`vision.classify`) oraz `hash_client_token` (repozytorium prywatne niedostępne z kontenera).
- Żywego modelu `qwen3.5-9b-heretic` w Ollama (`127.0.0.1:11434`) — w tym rzeczywistej odpowiedzi modelu po rozszerzeniu `app_context` o Przykłady A/B/C — oraz `siglip2-base-patch16-224` (`vision.classify`) dla `kadra` na GPU RTX PRO 500 Blackwell (6 GB VRAM).
- Wykonania skryptów PowerShell (`configure-andy-rbac.ps1`, `verify-andy-laptop.ps1`) na Windows 11.
- Faktycznego szyfrowania Windows DPAPI (`Electron safeStorage`) w `PhotoClip Pro.exe` i kompilacji instalatorów na `windows-latest`.

