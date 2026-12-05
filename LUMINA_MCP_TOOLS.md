# LUMINA_MCP_TOOLS — Specyfikacja narzędzi MCP (Etap 2)

W bieżącej wersji **Lumina AI Bridge (MCP)** udostępnia dokładnie **8 narzędzi**. Wszystkie korzystają ze ścisłej walidacji parametrów wejściowych (nieznane pola są odrzucane błędem `VALIDATION_ERROR`).

| # | Nazwa narzędzia | Charakter | Wymagania bezpieczeństwa |
|---|---|---|---|
| 1 | `get_capabilities` | Odczyt | Włączone MCP w Ustawieniach |
| 2 | `get_active_project` | Odczyt | Włączone MCP + zatwierdzony projekt |
| 3 | `get_image_preview` | Odczyt obrazu | Włączone MCP + zatwierdzony projekt + zgoda na podgląd |
| 4 | `get_editor_settings` | Odczyt | Włączone MCP + zatwierdzony projekt |
| 5 | `get_histogram` | Odczyt | Włączone MCP + zatwierdzony projekt |
| 6 | `apply_adjustments` | Mutacja (1 krok Undo) | Włączone MCP + zatwierdzony projekt + potwierdzenie zapisu (jeśli włączone) |
| 7 | `undo` | Mutacja historii | Włączone MCP + zatwierdzony projekt + potwierdzenie zapisu (jeśli włączone) |
| 8 | `redo` | Mutacja historii | Włączone MCP + zatwierdzony projekt + potwierdzenie zapisu (jeśli włączone) |

---

## 1. `get_capabilities`
Zwraca listę obsługiwanych narzędzi, aktywne transporty, politykę bezpieczeństwa oraz zakresy liczbowe parametrów korekcji.

- **Wejście**: `{}` (brak parametrów)
- **Wyjście**:
```json
{
  "appName": "PhotoClip Pro (Lumina Studio)",
  "protocol": "mcp",
  "bridgeVersion": "1.0.0",
  "tools": [
    "get_capabilities",
    "get_active_project",
    "get_image_preview",
    "get_editor_settings",
    "get_histogram",
    "apply_adjustments",
    "undo",
    "redo"
  ],
  "transports": ["stdio"],
  "security": {
    "enabledByDefault": false,
    "loopbackOnly": true,
    "sourceFilesProtected": true,
    "singleUndoStepPerTransaction": true,
    "projectApproved": true,
    "imagePreviewConsented": false,
    "requireWriteApproval": true
  },
  "adjustmentBounds": { "...": "..." }
}
```

---

## 2. `get_active_project`
Zwraca rzeczywisty stan projektu otwartego w oknie edytora.

- **Wejście**: `{}`
- **Wyjście**:
  - `projectId`, `projectName`
  - `activePhotoId`, `activePhotoName`
  - `templateId`, `canvasWidth`, `canvasHeight`
  - `layerCount`, `layers[]` (`id`, `name`, `type`, `visible`, `locked`)
  - `history`: `{ canUndo, canRedo, historyLength, historyIndex }`
  - `sourceFilesProtected`: `true`

---

## 3. `get_image_preview`
Renderuje pomniejszoną kopię aktualnego płótna z edytora i zwraca ją jako blok `image` (base64) + metadane wymiarów.

- **Wejście** (wszystkie opcjonalne):
  - `maxDimension`: liczba całkowita `128..1600` (domyślnie `768`)
  - `format`: `"jpeg" | "png"` (domyślnie `"jpeg"`)
  - `quality`: liczba `0.3..1` (domyślnie `0.84`, używana dla JPEG)
- **Ochrona**: jeśli w Ustawieniach nie włączono przesyłania podglądu, edytor wyświetla użytkownikowi prośbę o zgodę. Odmowa zwraca kod `PREVIEW_CONSENT_REQUIRED`.

---

## 4. `get_editor_settings`
Zwraca bieżące wartości suwaków wywoływania zdjęcia i trybów edytora.

- **Wejście**: `{}`
- **Wyjście**:
  - `templateId`, `backgroundMode`, `retouchEnabled`
  - `adjustments`: bieżące wartości parametrów (`temperature`, `tint`, `exposure`, `contrast`, `highlights`, `shadows`, `whites`, `blacks`, `texture`, `clarity`, `dehaze`, `vibrance`, `saturation`, `desaturation`, `blackAndWhite`, `sharpening`, `noiseReduction`, `vignette`, `grain`)
  - `studioLightsCount`, `adjustmentMasksCount`

---

## 5. `get_histogram`
Zwraca 64-kubelkowy histogram RGB oraz luminancji obliczony bezpośrednio z bieżącego renderu płótna.

- **Wejście**: `{}`
- **Wyjście**:
  - `width`, `height`, `bins` (`64`)
  - `avgBrightnessPct`, `shadowClippingPct`, `highlightClippingPct`
  - `histogram`: `{ r[], g[], b[], luma[] }`

---

## 6. `apply_adjustments`
Atomowo zmienia jeden lub wiele parametrów korekcji w aktywnym projekcie i zapisuje **dokładnie 1 krok Undo**.

- **Wejście** (co najmniej jeden parametr korekcji lub `reset: true`):
  - `temperature`: `-100..100`
  - `tint`: `-100..100`
  - `exposure`: `-3..3` (EV)
  - `contrast`: `-100..100`
  - `highlights`: `-100..100`
  - `shadows`: `-100..100`
  - `whites`: `-100..100`
  - `blacks`: `-100..100`
  - `texture`: `-100..100`
  - `clarity`: `-100..100`
  - `dehaze`: `-100..100`
  - `vibrance`: `-100..100`
  - `saturation`: `-100..100`
  - `desaturation`: `0..100`
  - `blackAndWhite`: `boolean`
  - `sharpening`: `0..100`
  - `noiseReduction`: `0..100`
  - `vignette`: `-100..100`
  - `grain`: `0..100`
  - `reset`: `boolean` (opcjonalny reset do wartości bazowych przed nałożeniem zmian)
  - `mode`: `"set" | "delta"` (domyślnie `"set"`; `"delta"` dodaje wartości relatywnie do bieżących z przycięciem do dozwolonego zakresu)
  - `reason`: krótki opis powodu zmiany widoczny w oknie zatwierdzenia (max 240 znaków)
- **Wyjście**:
  - `appliedKeys`, `mode`, `undoStepCreated: true`
  - `adjustments` (stan po zmianie)
  - `history` (`canUndo`, `canRedo`, `historyLength`, `historyIndex`)

---

## 7. `undo`
Cofa ostatni krok w historii Undo/Redo aktywnego projektu.

- **Wejście**: `{}`
- **Błędy**: `NO_UNDO_AVAILABLE`, jeśli historia znajduje się na stanie początkowym; `USER_REJECTED`, jeśli użytkownik odrzuci potwierdzenie.

---

## 8. `redo`
Ponawia ostatnio cofnięty krok w historii Undo/Redo aktywnego projektu.

- **Wejście**: `{}`
- **Błędy**: `NO_REDO_AVAILABLE`, jeśli brak kroków do ponowienia; `USER_REJECTED`, jeśli użytkownik odrzuci potwierdzenie.

---

## Kody błędów

| Kod | Znaczenie |
|---|---|
| `MCP_DISABLED` | Przełącznik „Lumina AI Bridge (MCP)” w Ustawieniach jest wyłączony. |
| `PROJECT_NOT_APPROVED` | Aktywny projekt nie uzyskał zgody na dostęp MCP. |
| `PREVIEW_CONSENT_REQUIRED` | Brak zgody użytkownika na wysyłanie podglądu obrazu. |
| `USER_REJECTED` | Użytkownik kliknął „Odrzuć” w oknie potwierdzenia operacji. |
| `VALIDATION_ERROR` | Parametry spoza zakresu, nieznane pole lub puste wywołanie `apply_adjustments`. |
| `NO_ACTIVE_PROJECT` | Brak aktywnego projektu / płótna do operacji. |
| `NO_UNDO_AVAILABLE` / `NO_REDO_AVAILABLE` | Brak kroków w stosie historii. |
| `CANCELLED` | Klient przerwał żądanie lub upłynął limit czasu oczekiwania na decyzję (90 s). |
| `BRIDGE_UNAVAILABLE` | Aplikacja PhotoClip Pro nie jest uruchomiona albo okno edytora rozłączyło się z lokalnym bridge. |
