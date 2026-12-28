# LUMINA-ANDY-01 — Kontrakt API (REST v1 & wewnętrzne trasy `/api/andy/*`)

## 1. Zewnętrzny kontrakt Andy AI Engine 0.7.0 (`contract_version: "1.0.0"`)

- **Adres bazowy domyślny**: `http://127.0.0.1:8765` (wyłącznie loopback bez ścieżki bazowej, query, hasha ani poświadczeń w URL; `redirect: "error"`)
- **Klient RBAC**: `lumina`
- **Nagłówki dla `/api/v1/*`**:
  - `Authorization: Bearer <token_lumina>` (dodawany wyłącznie po stronie Node.js)
  - `X-Client-App: lumina`
  - `Content-Type: application/json` (dla żądań POST)
- **Capability ID**: `text.interpret_command`
- **Domyślny model**: `qwen3.5-9b-heretic`

### Wykorzystywane endpointy Andy AI Engine
| Metoda i ścieżka | Cel | Uwagi |
|---|---|---|
| `GET /health` | Sprawdzenie żywotności procesu Engine | Bez tokenu |
| `GET /ready` | Sprawdzenie gotowości serwisu | Bez tokenu |
| `GET /api/v1/info` | Wersja Engine i potwierdzenie ważności tokenu | Wymaga `models:read` / Bearer |
| `GET /api/v1/capabilities` | Weryfikacja dostępności `text.interpret_command` | Wymaga `capabilities:read` |
| `POST /api/v1/routing/resolve` | Weryfikacja gotowości konkretnego modelu (`qwen3.5-9b-heretic`) | Wymaga `routing:resolve`; ciało: `{ contract_version, capability_id, requested_model_id, correlation_id, allow_fallback: false }` (bez `client_app`); gotowe tylko dla `decision_status="RESOLVED_EXECUTABLE"`, `inference_ready=true`, `selected_model_id===requested_model_id`, `fallback_used=false`, brak `error_code` |
| `POST /api/v1/jobs` | Wysłanie zadania asynchronicznego (przepływ produkcyjny) | Wymaga `jobs:submit` |
| `GET /api/v1/jobs/{job_id}` | Odpytywanie stanu `JobDescriptorResponse` (`queued`, `running`, `completed`, `cancelled`, `failed`, `expired`, `TIMED_OUT`) | Wymaga `jobs:read`, tylko własne `job_id`; **nie zawiera** `result_available` |
| `GET /api/v1/jobs/{job_id}/result` | Pobranie `JobResultResponse` (`{ contract_version, job, result_available, result }`) | Wymaga `jobs:read`; wymaga `result_available === true`, `result !== null` (`InferenceExecuteResponse`) oraz zgodności `success`, `request_id`, `job_id`, `capability_id`, `model_id` |
| `POST /api/v1/jobs/{job_id}/cancel` | Realne anulowanie zadania po stronie Engine | Wymaga `jobs:cancel`, tylko własne `job_id` |
| `POST /api/v1/inference` | Test diagnostyczny synchroniczny (bez zmian na zdjęciu) | Wymaga `inference:execute`; zwraca bezpośrednio `InferenceExecuteResponse` |

---

## 2. Koperta żądania (`AndyEngineInferenceRequestEnvelope`)

Pole `payload.app_context` jest obowiązkowo przekazywane jako **zserializowany ciąg znaków JSON (`string`)** zgodny z `OllamaAdapter`, i nie zawiera nazw projektów, identyfikatorów projektów, nazw plików zdjęć ani bajtów obrazu.

```json
{
  "contract_version": "1.0.0",
  "request_id": "andy-<uuid>",
  "client_app": "lumina",
  "capability_id": "text.interpret_command",
  "requested_model_id": "qwen3.5-9b-heretic",
  "timeout_seconds": 180,
  "queue_timeout_seconds": 210,
  "payload": {
    "command": "Ociepl zdjęcie",
    "app_context": "{\"current_adjustments\":{\"exposure\":0,\"shadows\":0,\"vignette\":0,\"blackAndWhite\":false},\"photography_context\":{\"analysis_scope\":\"histogram_and_metadata_only\",\"image_attached\":false,\"histogram_summary\":{\"available\":true,\"avg_brightness_pct\":33.2,\"shadow_clipping_pct\":4.1,\"highlight_clipping_pct\":0.0,\"dark_pixels_pct\":61.5,\"midtone_pixels_pct\":31.0,\"bright_pixels_pct\":7.5,\"tonal_balance\":\"underexposed\",\"color_balance_hint\":\"cool_cast\"},\"composition\":{\"width\":1600,\"height\":1066,\"orientation\":\"landscape\",\"template_id\":\"original\",\"has_background_cutout\":false,\"layer_count\":1,\"studio_lights_count\":0,\"adjustment_masks_count\":0},\"face_detection\":{\"detected\":false,\"face_count\":0,\"primary_face_coverage_pct\":null,\"retouch_enabled\":false}},\"adjustment_bounds\":{\"exposure\":{\"min\":-5,\"max\":5,\"step\":0.05,\"label\":\"Ekspozycja (EV)\"}},\"history\":{\"can_undo\":false,\"can_redo\":false,\"history_index\":0,\"history_length\":1},\"semantic_instructions\":{\"language\":\"pl\",\"assistant_role\":\"autonomous_photography_assistant\",\"v1_executable_tools\":[\"apply_adjustments\",\"undo\",\"redo\"]}}",
    "available_actions": [
      { "name": "apply_adjustments", "parameters": { "...": "bez pola reset" } },
      { "name": "undo", "parameters": { "type": "object", "additionalProperties": false, "properties": {} } },
      { "name": "redo", "parameters": { "type": "object", "additionalProperties": false, "properties": {} } }
    ],
    "think": false
  }
}
```

> **Parametry generacji (Zadanie 4 / FIX-03)**: `payload.think: false` jest zachowane. Dodatkowe pola generacji (np. `temperature`, `max_tokens`/`num_predict`) **nie zostały dodane w ciemno**, ponieważ źródła `AndyAIEngine/src/andy_engine/adapters/ollama/adapter.py` znajdują się w prywatnym repozytorium niedostępnym z kontenera, a przekazanie niezweryfikowanego pola do modelu Pydantic z `extra="forbid"` mogłoby wywołać błąd `422 extra_forbidden`.

### Rozszerzenie `app_context` dla trybu autonomicznego asystenta (`LUMINA-ANDY-02`)
- `photography_context` (`analysis_scope: "histogram_and_metadata_only"`, `image_attached: false`):
  - `histogram_summary`: średnia jasność `%`, clipping cieni/świateł `%`, rozkład tonów ciemnych/średnich/jasnych `%`, klasyfikacja `tonal_balance` (`underexposed` | `balanced` | `overexposed` | `high_contrast` | `low_contrast` | `unknown`) oraz `color_balance_hint` (`neutral` | `warm_cast` | `cool_cast` | `unknown`) wyliczane bezpośrednio z 64-kubełkowego histogramu (`computeHistogram()`).
  - `composition`: wymiary płótna, orientacja (`portrait` | `landscape` | `square`), `template_id`, `has_background_cutout`, `layer_count`, `studio_lights_count`, `adjustment_masks_count`.
  - `face_detection`: `detected`, `face_count`, `primary_face_coverage_pct`, `retouch_enabled`.
- `semantic_instructions`:
  - `assistant_role: "autonomous_photography_assistant"`, `v1_executable_tools: ["apply_adjustments", "undo", "redo"]`.
  - `decision_policy`: zakaz pytania o liczby przy poleceniach opisowych (`qualitative_commands`), dokładność przy poleceniach liczbowych (`numeric_commands`), obsługa `undo`/`redo`, `needs_clarification=true` wyłącznie przy sprzeczności lub wyjściu poza v1 oraz `vision_honesty_rule` przy `image_attached=false`.
  - `intensity_scale`: wytyczne dla określeń `subtle` (*lekko/delikatnie*), `moderate` (*standard*) oraz `strong` (*mocniej/wyraźnie*).
  - `response_format` + `examples` (6 przykładów autonomicznych: *„Ociepl zdjęcie.”*, *„Usuń głębokie cienie.”*, *„Kolory są zbyt intensywne.”*, *„Dodaj delikatną winietę.”*, *„Ustaw ekspozycję na -0,5 EV.”*, *„Cofnij ostatnią zmianę.”*).

---

## 3. Schemat odpowiedzi modelu (`AndyInterpretOutputSchema`) i separacja `metrics`

Adapter `ollama/adapter.py` po stronie Engine może dołączać do `output` obiekt metadanych technicznych `metrics` (np. `prompt_eval_count`, `eval_count`, `total_duration_ns`, `load_duration_ns`, `eval_duration_ns`). Lumina oddziela te metadane funkcją `separateAndyOutputAndMetrics()` **bez użycia `.passthrough()` ani `z.any()`**:
- `metrics` trafia wyłącznie do jawnie typowanego pola `metrics?: AndyEngineOutputMetrics | null` (diagnostyka).
- Propozycja operacji walidowana jest ścisłym schematem `AndyInterpretOutputSchema` (wyłącznie 5 pól):
```json
{
  "intent": "string (1..500)",
  "needs_clarification": false,
  "clarification_question": null,
  "proposed_actions": [
    {
      "name": "apply_adjustments",
      "arguments": {
        "mode": "delta",
        "shadows": 25,
        "temperature": 8,
        "reason": "Rozjaśnij cienie i lekko ociepl"
      }
    }
  ],
  "executed": false
}
```

### Twarde reguły odrzucania po stronie Luminy
- Brak zewnętrznego kontraktu `JobResultResponse` (np. płaska odpowiedź w `/result`) lub `result === null` przy `result_available === true` -> HTTP 502 (`INVALID_JOB_RESULT_CONTRACT` / `EMPTY_JOB_RESULT`).
- `result_available !== true` w `JobResultResponse` -> brak wykonania (`status: "expired"`, `RESULT_UNAVAILABLE`), `inferenceConfirmed` pozostaje `false`.
- `executed !== false` -> błąd kontraktu (`INVALID_OUTPUT_SCHEMA`, HTTP 502) wraz z **pełną listą wszystkich błędów Zod (`zodErrors`)**.
- `contract_version !== "1.0.0"` lub niezgodne `request_id` / `job_id` / `capability_id` / `model_id` -> błąd kontraktu (HTTP 502).
- Nieznana akcja w `proposed_actions`, brak `name`/`arguments`, alias `action`, obecność `reset` lub nieznany parametr suwaka -> odrzucone przez `AndyProposedActionSchema`.
- Wartości `NaN`, `Infinity`, poza zakresem `ADJUSTMENT_BOUNDS`, lub niepoprawny typ -> odrzucone.
- Mieszanie `undo`/`redo` z `apply_adjustments` lub sprzeczne tryby/kierunki na tym samym parametrze -> zamieniane na bezpieczne `clarification` bez mutacji zdjęcia.

---

## 4. Wewnętrzne trasy UI serwera Luminy (`/api/andy/*`)

Wszystkie trasy wymagają `mcpHub.uiAuthMiddlewares` (`127.0.0.1`, Same-Origin, `X-Lumina-UI: 1`, `Authorization: Bearer <uiToken>`). Brak generycznego proxy HTTP.

- `GET /api/andy/status` (oraz `?force=1`) — zwraca `AndyStatusResponse` z 20-sekundowym buforem cache i deduplikacją single-flight (nigdy nie zwraca tokenu Bearer). Podczas aktywnego zadania (`queued`/`running`/`cancel-pending`) pomija odpytywanie `/info`, `/capabilities` i `/routing/resolve`. W odpowiedzi uwzględnia m.in. `diagnosticsEnabled`, `rateLimited`, `rateLimitKind`, `retryAfterSeconds`, `rateLimitedUntil`, `statusStale`, `lastConfirmedAt` oraz `activeJob`.
- `POST /api/andy/config` — aktualizuje `engineUrl`, `modelId`, `token`, `clearToken` lub `diagnosticsEnabled`; szyfruje token przez `safeStorage`, gdy jest dostępne. Zmiana wyłącznie `diagnosticsEnabled` działa w pamięci RAM i zwraca lokalną migawkę statusu **bez żadnego zapytania do Engine**. Zmiana `engineUrl`, `modelId` lub tokenu unieważnia cache statusu.
- `GET /api/andy/diagnostic` — zwraca ostatni raport diagnostyczny z pamięci RAM (`{ ok: true, report }`) wyłącznie wtedy, gdy `diagnosticsEnabled === true`. Raport obejmuje `request_id`, `job_id`, `capability_id`, `model_id`, `device_used`, `duration_ms`, `payload.command`, `payload.app_context`, `payload.available_actions`, surowe `output` przed walidacją Zod, `metrics` oraz wszystkie `zodErrors`. Tokeny Bearer, nagłówki autoryzacji, dane osobowe, nazwy plików/ścieżki oraz dane obrazów (`data:image/...`) są wycinane przed zwróceniem raportu.
- `POST /api/andy/jobs` — wysyła zadanie do `/api/v1/jobs` (`timeout_seconds: 180`, `queue_timeout_seconds: 210`) i rejestruje `jobId` w `ownedJobs`. Identyczne zgłoszenia w trakcie wysyłania i aktywne zadania współdzielą jeden identyfikator w procesie Luminy. Po zakończeniu można ponownie wykonać polecenie. Nigdy nie wykonuje automatycznego ponowienia (`auto-retry`) przy HTTP 429 ani po niepewnej odpowiedzi, aby nie wywołać podwójnej inferencji ani podwójnej mutacji.
- `GET /api/andy/jobs/:jobId` — sprawdza `ownedJobs`, stosuje deduplikację równoległych zapytań o to samo `jobId`, odpytuje Engine i przy `completed` pobiera i waliduje `/result`. HTTP 429 przy pobieraniu wyniku zachowuje aktywny identyfikator. Klient oddziela zweryfikowane `device_telemetry` i `metrics` od operacji. Pole `parameters` zastępuje `arguments` wyłącznie przy braku tego drugiego pola. Obowiązuje ten sam ścisły schemat operacji.
- `POST /api/andy/jobs/:jobId/cancel` — sprawdza `ownedJobs` (403 `JOB_NOT_OWNED` dla cudzych zadań) i wywołuje `/api/v1/jobs/{id}/cancel` (single-flight). Potwierdzenie wymaga statusu CANCELLED. Po odpowiedzi RUNNING klient sprawdza stan w Engine. Przy HTTP 429 lub błędzie sieci zachowuje `jobId` jako `cancel-pending` (`confirmed: false`), bez fałszywego ogłoszenia anulowania.
- `POST /api/andy/test-sync` — wywołuje diagnostycznie `/api/v1/inference` bez modyfikacji stanu edytora.

---

## 5. Limity RBAC (60/60s, `max_active_jobs=1`), adaptacyjny polling i HTTP 429 (FIX-04)

- **Adaptacyjny harmonogram odpytywania (`src/App.tsx`)**:
  - Pierwsze zapytanie o status zadania: **1500 ms** po utworzeniu zadania.
  - Kolejne zapytania (do 15 s): **2000 ms**.
  - Zadania dłuższe (15–30 s): **3500 ms**; powyżej 30 s: **5000 ms** (deadline po stronie UI: 450 s, `timeout_seconds: 180`, `queue_timeout_seconds: 210`).
  - Brak równoległych odpytań o to samo `job_id`; aktywne `AbortController` natychmiast przerywa odczekiwanie po kliknięciu **Anuluj**.
  - Szacowany koszt zapytań do Engine: ~8 (10 s), ~15 (30 s), ~18 (45 s) — poniżej limitu `60 / 60s` nawet dla 3 kolejnych poleceń.
- **Rozróżnianie HTTP 429 (`RATE_LIMITED`, `RATE_LIMIT_MAX_ACTIVE_JOBS`, `RATE_LIMIT_QUEUE_OVERLOADED`)**:
  - Klient odczytuje nagłówek HTTP `Retry-After` (lub pole `retry_after_seconds`/`retry_after` w JSON) i przekazuje go w odpowiedzi `/api/andy/*` (zarówno w nagłówku `Retry-After`, jak i w obiekcie błędu).
  - Status `rate-limited` w UI zachowuje ostatni potwierdzony stan modelu (`routingReady`, `modelReady`, `resolvedModelId`, `lastConfirmedAt`) ze znacznikiem nieaktualności (`statusStale=true`) oraz wyświetla komunikat: *„Przekroczono limit zapytań do Andy AI Engine. Ponowne sprawdzenie będzie możliwe po odnowieniu limitu.”* — HTTP 429 nigdy nie oznacza, że model przestał być gotowy.


