# LUMINA-ANDY-01 — Kontrakt API (REST v1 & wewnętrzne trasy `/api/andy/*`)

## 1. Zewnętrzny kontrakt Andy AI Engine 0.7.0 (`contract_version: "1.0.0"`)

- **Adres bazowy domyślny**: `http://127.0.0.1:8765` (wymuszony loopback, ochrona SSRF)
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
| `POST /api/v1/routing/resolve` | Weryfikacja gotowości konkretnego modelu (`qwen3.5-9b-heretic`) | Wymaga `routing:resolve` |
| `POST /api/v1/jobs` | Wysłanie zadania asynchronicznego (przepływ produkcyjny) | Wymaga `jobs:submit` |
| `GET /api/v1/jobs/{job_id}` | Odpytywanie stanu (`queued`, `running`, `completed`, `cancelled`, `failed`, `expired`) | Wymaga `jobs:read`, tylko własne `job_id` |
| `GET /api/v1/jobs/{job_id}/result` | Pobranie wyniku zakończonego zadania | Wymaga `jobs:read` |
| `POST /api/v1/jobs/{job_id}/cancel` | Realne anulowanie zadania po stronie Engine | Wymaga `jobs:cancel`, tylko własne `job_id` |
| `POST /api/v1/inference` | Test diagnostyczny synchroniczny (bez zmian na zdjęciu) | Wymaga `inference:execute` |

---

## 2. Koperta żądania (`AndyEngineInferenceRequestEnvelope`)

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
    "app_context": {
      "project_id": "proj-...",
      "project_name": "Portret",
      "active_photo_name": "Portret.jpg",
      "current_adjustments": { "exposure": 0, "shadows": 0, "vignette": 0, "...": 0, "blackAndWhite": false },
      "adjustment_bounds": { "exposure": { "min": -5, "max": 5, "step": 0.05, "label": "Ekspozycja (EV)" }, "...": {} },
      "history": { "can_undo": false, "can_redo": false, "history_index": 0, "history_length": 1 },
      "semantic_instructions": {
        "language": "pl",
        "modes": {
          "set": "Ustawienie bezwzględne konkretnej wartości docelowej.",
          "delta": "Zmiana względna dodawana do bieżącej wartości parametru."
        },
        "vignette_direction": {
          "negative": "Wartość ujemna (-100..-1) przyciemnia narożniki i brzegi kadru (klasyczna ciemna winieta).",
          "positive": "Wartość dodatnia (1..100) rozjaśnia narożniki i brzegi kadru.",
          "verified_in": "src/engine/imageProcessing.ts:904-913"
        },
        "prohibited_in_v1": ["reset"],
        "rules": [
          "Nie mieszaj undo/redo z apply_adjustments w jednej odpowiedzi...",
          "Jeśli polecenie jest niejednoznaczne lub brakuje wartości dla trybu set, ustaw needs_clarification=true...",
          "Zawsze zwracaj executed=false."
        ]
      }
    },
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
- `executed !== false` -> błąd kontraktu (`INVALID_OUTPUT_SCHEMA`, HTTP 502).
- `contract_version !== "1.0.0"` lub niezgodne `request_id` / `capability_id` -> błąd kontraktu.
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
