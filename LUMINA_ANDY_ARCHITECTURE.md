# LUMINA-ANDY-01 — Architektura integracji Lumina / PhotoClip Pro z Andy AI Engine 0.7.0

## 1. Przegląd i granice odpowiedzialności

Integracja łączy aplikację **Lumina / PhotoClip Pro** (`andek00-lab/lightroom`) z lokalnie działającym silnikiem **Andy AI Engine 0.7.0** (`http://127.0.0.1:8765`) jako niezależny klient RBAC **`lumina`** (obok istniejącego klienta `kadra`, bez jakiejkolwiek ingerencji w niego).

### Zasady architektoniczne
- **Brak duplikacji silników**: Lumina nie uruchamia własnego LLM, nie zarządza procesem Andy AI Engine ani Ollama (`127.0.0.1:11434`), nie ładuje ani nie zwalnia modeli w Engine.
- **Brak alternatywnej ścieżki edycji**: model Qwen wyłącznie interpretuje polskie polecenia (`executed: false`), a każda zatwierdzona korekcja przechodzi przez istniejący `LuminaCommandEngine`.
- **Niezależność od MCP**: panel **Andy AI** (`src/components/AndyAssistantPanel.tsx`) oraz jego przepływ działają w pełni niezależnie od przełącznika **Lumina AI Bridge (MCP)**.
- **Zero fallbacku do płatnego API**: w razie niedostępności Andy AI Engine zwracany jest jawny błąd `ENGINE_UNAVAILABLE` (HTTP 503); brak automatycznego przełączania na Gemini lub chmurę.
- **Zero obrazów i PII w Etapie 1**: do Engine przesyłane są wyłącznie polskie polecenie tekstowe i zminimalizowany kontekst liczbowy (`current_adjustments`, `adjustment_bounds`, stan Undo/Redo, instrukcje semantyczne) serializowany jako JSON string w `payload.app_context`. Nazwy i identyfikatory projektów, nazwy plików, ścieżki źródłowe, obrazy oraz dane osobowe nie opuszczają Luminy.

---

## 2. Przepływ danych (End-to-End)

1. **Użytkownik** otwiera zakładkę **Andy AI** w `TopBar` -> `LeftSidebar` renderuje `AndyAssistantPanel`.
2. **Klient przeglądarkowy** (`src/engine/andyAssistantClient.ts`) pobiera `uiToken` wyłącznie do pamięci JS (przez IPC Electron `getUiToken()` lub `GET /api/mcp/ui/session`) i wywołuje dedykowane endpointy lokalnego serwera Luminy (`/api/andy/*`) z nagłówkiem `X-Lumina-UI: 1` i `Authorization: Bearer <uiToken>`.
3. **Warstwa serwerowa Luminy** (`server/andyEngineRoutes.ts` + `server/andyEngineClient.ts`) uwierzytelnia UI przez `mcpHub.uiAuthMiddlewares` (loopback + Same-Origin + token UI), dołącza token Bearer klienta `lumina` wyłącznie po stronie Node.js i komunikuje się wyłącznie z adresem pętli zwrotnej (`http://127.0.0.1:8765`, z blokadą przekierowań HTTP `redirect: "error"`).
4. **Sprawdzenie gotowości** (`GET /api/andy/status`): weryfikuje kolejno `/health`, `/ready`, `/api/v1/info`, `/api/v1/capabilities` oraz `POST /api/v1/routing/resolve` (`contract_version`, `capability_id: "text.interpret_command"`, `requested_model_id`, `correlation_id`, `allow_fallback: false` — bez `client_app`). Ocenia rzeczywiste pola odpowiedzi `RoutingResolveResponse` (`decision_status === "RESOLVED_EXECUTABLE"`, `inference_ready === true`, `selected_model_id`, `fallback_used === false`, brak `error_code`) i wyraźnie rozróżnia gotowość routingu (w tym `model_load_state = "unloaded"` dla modeli ładowanych na żądanie) od potwierdzonej żywej inferencji (`inferenceConfirmed`).
5. **Główny przepływ asynchroniczny**:
   - `App.tsx` zapisuje `expectedState = { projectId, stateRevision, historyIndex }`.
   - `POST /api/andy/jobs` -> `POST /api/v1/jobs` w Andy AI Engine (`payload.app_context` jako JSON string, `think: false`).
   - Odpytywanie `GET /api/andy/jobs/:jobId` -> `GET /api/v1/jobs/{job_id}` (`JobDescriptorResponse` bez `result_available`, z obsługą statusów m.in. `TIMED_OUT`), a po `completed` pobranie `GET /api/v1/jobs/{job_id}/result` (`JobResultResponse { contract_version, job, result_available, result }`), walidacja `result_available === true`, `result !== null`, zgodności `request_id`, `job_id`, `capability_id` i `model_id` oraz ustawienie `inferenceConfirmed = true` dopiero po sukcesie.
   - `Anuluj` lub zmiana zakładki/projektu wywołuje `POST /api/andy/jobs/:jobId/cancel` -> `POST /api/v1/jobs/{job_id}/cancel` (wyłącznie dla zadań utworzonych przez `lumina`).
6. **Walidacja i kompilacja propozycji** (`compileAndyProposal` w `src/shared/andyEngineContract.ts`):
   - Ścisła walidacja schematem Zod (`AndyInterpretOutputSchema`: `executed: false`, brak `reset`, skończone liczby w granicach `ADJUSTMENT_BOUNDS`).
   - Rozróżnienie `set` vs `delta`, spójna kompilacja wielu zgodnych `apply_adjustments` do jednej atomowej operacji (1 krok Undo) lub prośba o doprecyzowanie (`needs_clarification`).
7. **Zatwierdzenie i wykonanie** (`LuminaCommandEngine` w `src/engine/commandEngine.ts`):
   - `source: 'andy'` zawsze wymusza ręczną akceptację (`Zastosuj` / `Odrzuć` w panelu Andy AI; `skipApproval` jest ignorowane).
   - Ochrona `STALE_STATE` sprawdzana zarówno reaktywnie w `App.tsx`, jak i dwukrotnie w `LuminaCommandEngine` (przed i natychmiast po `requestUserApproval`).
   - Ochrona `DUPLICATE_REQUEST` na poziomie `request_id`.
   - Wpis w rejestrze operacji AI (`McpAuditEntry` z `source: 'andy'`).

---

## 3. Bezpieczeństwo i przechowywanie sekretów

| Element | Implementacja | Gwarancja |
|---|---|---|
| Token Bearer `lumina` | `electron/main.mjs` (`safeStorage`) + `server/andyEngineClient.ts` | Szyfrowany DPAPI na Windows (`userData/andy-engine-auth.json`), opcjonalnie `ANDY_ENGINE_TOKEN` lub pamięć procesu (`memory-only`). Nigdy plaintext na dysku ani w `localStorage`. |
| Brak proxy ogólnego i bypassów | `server/andyEngineRoutes.ts` + `server/andyEngineClient.ts` | Tylko 6 wyspecjalizowanych endpointów `/api/andy/*` z walidacją Zod, twardą blokadą adresów nieloopbackowych (usunięty bypass środowiskowy, blokada userinfo/query/hash/dowolnej ścieżki bazowej) oraz `redirect: "error"`. |
| Redakcja sekretów | `redactSecrets()` w `server/andyEngineClient.ts` | Błędy, logi, `/api/andy/status` i `/api/andy/config` nigdy nie zwracają tokenu Bearer. |
| Własność zadań Engine | `ownedJobs` w `AndyEngineClient` | `lumina` może odpytywać i anulować wyłącznie własne `job_id` (403 `JOB_NOT_OWNED` dla cudzych zadań, np. `kadra`). |

---

## 4. Zweryfikowana semantyka winiety w silniku renderującym

Sprawdzono bezpośrednio w `src/engine/imageProcessing.ts` (linie 904–913):
- `vAmount = Math.pow(distNorm, 1.35) * vig * 0.9` oraz `mult = Math.max(0.15, 1 + vAmount)`
- **Ujemna wartość `vignette` (`-100..-1`)** przyciemnia narożniki i brzegi kadru (klasyczna ciemna winieta fotograficzna).
- **Dodatnia wartość `vignette` (`+1..+100`)** rozjaśnia narożniki i brzegi kadru.
Ta zasada jest zakodowana w `buildAndyInterpretAppContext()` (`semantic_instructions.vignette_direction`).
