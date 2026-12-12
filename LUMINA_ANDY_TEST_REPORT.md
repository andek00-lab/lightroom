# LUMINA-ANDY-01-FIX-02 — Raport weryfikacji i testów

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0, bez lokalnych źródeł Engine oraz bez Ollama).

## 1. Podsumowanie statusów — rozdzielenie testów mockowych od Windows/GPU

| Obszar | Środowisko | Status | Szczegóły |
|---|---|---|---|
| Korekta kontraktów REST (`JobDescriptorResponse`, `JobResultResponse`, `InferenceExecuteResponse`, `TIMED_OUT`) | Linux / kod | **IMPLEMENTED** | `server/andyEngineClient.ts` oraz `src/shared/andyEngineContract.ts` nie czytają już `result_available` z `JobDescriptorResponse`, walidują zagnieżdżone `JobResultResponse.result` (z `request_id`, `job_id`, `capability_id`, `model_id`), i ustawiają `inferenceConfirmed=true` dopiero po sukcesie. |
| Konfigurator RBAC Admin API i wyłączenie auto-edycji TOML (`scripts/configure-andy-rbac.ps1`) | Linux / PowerShell (review) | **IMPLEMENTED** | Odczyt `new_token` na `/rotate`, dokładna równość `permissions`, sprawdzenie `enabled=true` i `revoked=false`, ograniczenie Admin API do `127.0.0.1` + blokada przekierowań, wyłączona automatyczna modyfikacja `clients.toml` dla bezpieczeństwa `kadra`. |
| Skrypt weryfikacji laptopa + SigLIP 2 (`scripts/verify-andy-laptop.ps1`) | Linux / PowerShell (review) | **IMPLEMENTED** | Obsługa `JobResultResponse`, `TIMED_OUT`, anulowanie własnych aktywnych zadań Luminy i Kadry po timeout, brak podstawiania `model_id`/`device_used`, payload `siglip2-base-patch16-224` (`image_base64` albo `image_path` + `labels`). |
| Kontrola typów TypeScript (`npm run lint`) | Linux | **PASS** *(po finalnej weryfikacji)* | Brak błędów kompilacji i typów TS. |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | Linux | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | Linux | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw testów Andy Bridge (`npm run test:andy`) | **Linux + Mock Engine (Pydantic)** | **MOCK PASS** | 20 scenariuszy regresji + 12 testów FIX-08 + 9 testów kontraktu `JobDescriptorResponse`/`JobResultResponse`/`TIMED_OUT` przeszły na prawdziwym serwerze Luminy, prawdziwym `LuminaCommandEngine` oraz lokalnym serwerze **Mock Andy AI Engine**. |
| GitHub Actions Windows (`windows-installer.yml`) | GitHub CI (`windows-latest`) | **NOT TESTED — PENDING PUSH** | Wymaga wypchnięcia zmian do GitHub i uruchomienia workflow. |
| Żywy Andy AI Engine 0.7.0 + Ollama (`qwen3.5-9b-heretic`) + `kadra` (`siglip2-base-patch16-224` / `vision.classify`) | **Laptop Windows 11 / GPU** | **NOT TESTED** | Wymaga uruchomienia `configure-andy-rbac.ps1` i `verify-andy-laptop.ps1` (z tokenem Kadry i `-TestImagePath`) na docelowym laptopie. |
| Instalator Windows `.exe`, szyfrowanie DPAPI `safeStorage` w Electron oraz UAT UI | **Laptop Windows 11** | **NOT TESTED** | Wymaga pobrania artefaktu z GitHub Actions i testu na Windows 11. |

---

## 2. Co dokładnie zostało przetestowane lokalnie (wyłącznie Mock Engine)

1. **`npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS`**:
   - Mock endpointu `GET /api/v1/jobs/{job_id}` zwraca `JobDescriptorResponse` **bez** pola `result_available` (w tym status `TIMED_OUT`).
   - Mock endpointu `GET /api/v1/jobs/{job_id}/result` zwraca strukturę `JobResultResponse { contract_version, job, result_available, result }`.
   - Zweryfikowano wszystkie scenariusze kontraktu: prawidłowy zagnieżdżony wynik (`PASS` + przełączenie `inferenceConfirmed: false -> true`), płaski wynik (`502 INVALID_JOB_RESULT_CONTRACT`), `result_available=false` (`RESULT_UNAVAILABLE`), `result=null` (`502 EMPTY_JOB_RESULT`), `result.success=false` (`502 ENGINE_INFERENCE_FAILED`), niezgodne `request_id`/`job_id`/`model_id`/`capability_id`, status `TIMED_OUT`, 12 testów negatywnych FIX-08 oraz 20 scenariuszy regresji.
2. **`npm run test:mcp` i `node scripts/verify-packaged-mcp.mjs` — `PASS` (10/10)**:
   - Potwierdzono nienaruszony stan istniejącego mostu MCP (8 narzędzi, `stdio` i `Streamable HTTP`).

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

- Rzeczywistych źródeł Andy AI Engine (`D:\AndyAI\Engine\Andy-AI-Engine-source\AndyAIEngine`), w tym dokładnej implementacji adaptera `specialist` (`vision.classify`) oraz funkcji `hash_client_token` (repozytorium prywatne niedostępne z kontenera).
- Żywego modelu `qwen3.5-9b-heretic` w Ollama (`127.0.0.1:11434`) oraz `siglip2-base-patch16-224` (`vision.classify`) dla `kadra` na GPU RTX PRO 500 Blackwell (6 GB VRAM).
- Wykonania skryptów PowerShell (`configure-andy-rbac.ps1`, `verify-andy-laptop.ps1`) na Windows 11.
- Faktycznego szyfrowania Windows DPAPI (`Electron safeStorage`) w `PhotoClip Pro.exe` i kompilacji instalatorów na `windows-latest`.
