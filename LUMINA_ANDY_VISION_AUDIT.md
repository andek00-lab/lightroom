# LUMINA-ANDY-02 — Audyt możliwości wizualnych (`vision.describe`) i polityki trybu przejściowego

Data utworzenia: 2026-12-12  
Tryb audytu: **READ-ONLY** (bez zmian RBAC, bez zmian w Andy AI Engine, bez zmian w Ollama, bez instalacji modeli i bez zmian w `kadra`).

---

## 1. Status w obecnym środowisku (kontener Linux)

| Wymiar oceny | Status | Szczegóły |
|---|---|---|
| `text_support` (`text.interpret_command` na `qwen3.5-9b-heretic`) | **NOT TESTED** w kontenerze Linux *(zweryfikowane wcześniej na laptopie w LUMINA-ANDY-01 jako działające po REST, w LUMINA-ANDY-02 wymaga testu `test-andy-acceptance-qwen.ps1`)* | Brak lokalnego GPU, Ollama i procesu Andy AI Engine w kontenerze. |
| `vision_support` (`vision.describe`) | **NOT TESTED** | Nie można zakładać obsługi `vision.describe` wyłącznie na podstawie obecności wpisu w `GET /api/v1/capabilities`. |
| `photo_analysis_quality` | **NOT TESTED** | Wymaga uruchomienia z rzeczywistym, pomniejszonym zdjęciem testowym (`-TestImagePath`). |
| `inference_time_ms` | **NOT TESTED** | Benchmark referencyjny z `LUMINA-AI-AUDIT-01` dla obrazu 768 px wynosił ok. `20.44 s`; aktualny czas dla `vision.describe` przez Engine nie został zmierzony. |
| `vram_usage` | **NOT TESTED** | Docelowa karta NVIDIA RTX PRO 500 Blackwell posiada 6 GB VRAM (współpraca z `kadra` / SigLIP 2). |
| `ollama_cooperation` | **NOT TESTED** | Wymaga sprawdzenia `/api/tags`, `/api/ps` oraz testu pod Ollama `127.0.0.1:11434`. |

---

## 2. Procedura niezależnego audytu na laptopie Windows 11

Przygotowano dedykowany, ściśle **READ-ONLY** skrypt PowerShell: `scripts/audit-andy-vision.ps1`.

### Uruchomienie na Windows 11
1. Sprawdzenie podstawowe (bez wysyłania obrazu, wyłącznie routing `vision.describe`, baseline tekstowy, Ollama `/api/tags` + `/api/ps`, VRAM `nvidia-smi`):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\audit-andy-vision.ps1
   ```
2. Pełny audyt z pomniejszonym zdjęciem testowym (np. 768 px, <= 4 MB):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\audit-andy-vision.ps1 -TestImagePath "C:\Sciezka\do\test_768px.jpg" -ProbeOllamaDirectVision
   ```

Skrypt:
- wymusza adresy loopback (`127.0.0.1` / `localhost`), `-MaximumRedirection 0` oraz ukryte podanie tokenu Bearer klienta `lumina`;
- nie modyfikuje `clients.toml`, uprawnień RBAC, limitów 60/60s ani konfiguracji Ollama;
- oddzielnie sprawdza listę `/api/v1/capabilities`, wynik `/api/v1/routing/resolve` dla `vision.describe` (`allow_fallback = false`) oraz faktyczne wykonanie zadania `vision.describe`;
- raportuje osobno: `text_support`, `vision_support`, `photo_analysis_quality`, `inference_time_ms`, `vram_usage` i `ollama_cooperation`.

---

## 3. Polityka etapu 1 (bezpieczny tryb przejściowy)

Dopóki `vision.describe` nie uzyska na laptopie Windows 11 potwierdzonego statusu `vision_support = PASS` **oraz** `photo_analysis_quality = PASS`:
1. `PhotographyContext` przekazuje do Engine wyłącznie:
   - `analysis_scope: "histogram_and_metadata_only"`,
   - `image_attached: false`,
   - dokładne statystyki 64-kubełkowego histogramu (średnia jasność, % clippingu cieni i świateł, udział tonów ciemnych/średnich/jasnych, ocenę tonalną oraz podpowiedź równowagi ciepło/chłodno),
   - metadane kompozycji (wymiary, orientacja, szablon, warstwy, maski, światła studyjne) i detekcji twarzy (bez danych osobowych, nazw plików i bajtów obrazu).
2. Reguła `vision_honesty_rule` w `app_context.semantic_instructions` zabrania modelowi deklarowania, że „widział obiekty na zdjęciu”. Funkcja `evaluateAndySemanticQuality()` wykrywa i odrzuca takie nadmiarowe deklaracje.
3. W UI (`AndyAssistantPanel`) znajduje się jednoznaczna informacja, że Andy analizuje histogram oraz parametry zdjęcia i **nie wysyła obrazu**.
