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

Pole `payload.app_context` jest obowiązkowo przekazywane jako **zserializowany ciąg znaków JSON (`string`)** zgodny z `OllamaAdapter`, i nie zawiera nazw projektów, identyfikatorów projektów ani nazw plików zdjęć.

```json
{
  "contract_version": "1.0.0",
  "request_id": "andy-<uuid>",
  "client_app": "lumina",
  "capability_id": "text.interpret_command",
  "requested_model_id": "qwen3.5-9b-heretic",
  "timeout_seconds": 45,
  "payload": {
    "command": "Rozjaśnij cienie i lekko ociepl zdjęcie",
    "app_context": "{\"current_adjustments\":{\"exposure\":0,\"shadows\":0,\"vignette\":0,\"blackAndWhite\":false},\"adjustment_bounds\":{\"exposure\":{\"min\":-5,\"max\":5,\"step\":0.05,\"label\":\"Ekspozycja (EV)\"}},\"history\":{\"can_undo\":false,\"can_redo\":false,\"history_index\":0,\"history_length\":1},\"semantic_instructions\":{\"language\":\"pl\",\"vignette_direction\":{\"negative\":\"Wartość ujemna (-100..-1) przyciemnia narożniki i brzegi kadru.\",\"positive\":\"Wartość dodatnia (1..100) rozjaśnia narożniki i brzegi kadru.\",\"verified_in\":\"src/engine/imageProcessing.ts:904-913\"},\"prohibited_in_v1\":[\"reset\"]}}",
    "available_actions": [
      { "name": "apply_adjustments", "parameters": { "...": "bez pola reset" } },
      { "name": "undo", "parameters": { "type": "object", "additionalProperties": false, "properties": {} } },
      { "name": "redo", "parameters": { "type": "object", "additionalProperties": false, "properties": {} } }
    ],
    "think": false
  }
}
```

---

## 3. Schemat odpowiedzi modelu (`AndyInterpretOutputSchema`)

Model może zwrócić wyłącznie zwalidowany JSON zgodny z:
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
- `executed !== false` -> błąd kontraktu (`INVALID_OUTPUT_SCHEMA`, HTTP 502).
- `contract_version !== "1.0.0"` lub niezgodne `request_id` / `job_id` / `capability_id` / `model_id` -> błąd kontraktu (HTTP 502).
- Nieznana akcja w `proposed_actions` lub obecność `reset` -> odrzucone przez `AndyProposedActionSchema`.
- Wartości `NaN`, `Infinity`, poza zakresem `ADJUSTMENT_BOUNDS`, lub niepoprawny typ -> odrzucone.
- Mieszanie `undo`/`redo` z `apply_adjustments` lub sprzeczne tryby/kierunki na tym samym parametrze -> zamieniane na bezpieczne `clarification` bez mutacji zdjęcia.

---

## 4. Wewnętrzne trasy UI serwera Luminy (`/api/andy/*`)

Wszystkie trasy wymagają `mcpHub.uiAuthMiddlewares` (`127.0.0.1`, Same-Origin, `X-Lumina-UI: 1`, `Authorization: Bearer <uiToken>`). Brak generycznego proxy HTTP.

- `GET /api/andy/status` — zwraca `AndyStatusResponse` (nigdy nie zwraca tokenu Bearer).
- `POST /api/andy/config` — aktualizuje `engineUrl`, `modelId`, `token` lub `clearToken`; szyfruje token przez `safeStorage`, gdy jest dostępne.
- `POST /api/andy/jobs` — wysyła zadanie do `/api/v1/jobs` i rejestruje `jobId` w `ownedJobs`.
- `GET /api/andy/jobs/:jobId` — sprawdza `ownedJobs`, odpytuje Engine i przy `completed` pobiera i waliduje `/result`.
- `POST /api/andy/jobs/:jobId/cancel` — sprawdza `ownedJobs` (403 `JOB_NOT_OWNED` dla cudzych zadań) i wywołuje `/api/v1/jobs/{id}/cancel`.
- `POST /api/andy/test-sync` — wywołuje diagnostycznie `/api/v1/inference` bez modyfikacji stanu edytora.
