# LUMINA-IMAGE-AI-01 — Plan benchmarku sprzętowego Windows 11 (RTX PRO 500 Blackwell 6 GB VRAM)

Data planu: 2026-12-14  
Skrypt wykonawczy: `scripts/benchmark-local-image-ai.ps1`  
Katalog wyników: `D:\AndyAI\Benchmarks\`

---

## 1. Cel i zasady bezpieczeństwa benchmarku

Benchmark służy do **rzeczywistego pomiaru** zachowania lokalnych modeli generowania i edycji obrazów na laptopie użytkownika (**Windows 11, Intel Core Ultra 5, 32 GB RAM, NVIDIA RTX PRO 500 Blackwell 6113 MiB VRAM, PyTorch 2.11.0+cu128**) przed wyborem docelowego stosu do implementacji.

### Zasady nadrzędne
1. **Brak automatycznego pobierania wielogigabajtowych modeli**: skrypt wymusza `local_files_only=True` oraz tryb offline (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`). Jeśli wagi modelu nie znajdują się w skonfigurowanej ścieżce lokalnej, model otrzymuje czytelny status `SKIPPED (MODEL_NOT_FOUND)` bez próby ściągania z internetu.
2. **Izolacja procesowa**: każdy test `(model, scenariusz, rozdzielczość)` wykonuje się w osobnym procesie potomnym Pythona, co gwarantuje pewne zwolnienie pamięci GPU między próbami i umożliwia dokładny pomiar wycieku VRAM.
3. **Brak ingerencji w konfigurację produkcyjną**: skrypt nie modyfikuje `clients.toml`, RBAC Engine ani istniejących wag w `D:\AndyAI\Models\Ollama` i `D:\AndyAI\Models\HuggingFace\siglip2-base-patch16-224`.
4. **Ciągły pomiar VRAM poza PyTorchem**: równolegle do wykonania inferencji próbkowana jest rzeczywista pamięć GPU (`nvidia-smi --query-gpu=memory.used,memory.free,memory.total`) co `200 ms`, aby uchwycić krótkotrwałe skoki alokacji (VAE decode, enkoder tekstu, przeniesienia CPU offload).

---

## 2. Scenariusze testowe (7/7)

| ID | Scenariusz | Typ zadania | Kluczowe metryki jakościowe i techniczne |
|---|---|---|---|
| `01_t2i_generate` | Wygenerowanie nowego obrazu | Text-to-Image | Czas ładowania + inferencji, szczyt RAM/VRAM, ostrość i zgodność z opisem |
| `02_add_hat` | Dodanie kapelusza do zdjęcia portretowego | Inpainting z maską | Naturalne dopasowanie do głowy/oświetlenia, brak deformacji twarzy |
| `03_remove_object` | Usunięcie obiektu | Mask Inpainting / LaMa ROI | Czystość rekonstrukcji tła, brak artefaktów „duchów” i rozmycia |
| `04_change_clothing` | Zmiana ubrania | Inpainting / Edycja z maską | Zachowanie sylwetki, fałd materiału i brak zmiany twarzy/dłoni |
| `05_generative_bg` | Generatywna zmiana tła | Edycja z maską tła / I2I | Spójność oświetlenia postaci z nowym tłem, jakość krawędzi włosów |
| `06_preserve_identity` | Zachowanie tożsamości osoby | Edycja / Generacja ze zdjęciem ref. | Podobieństwo rysów twarzy do zdjęcia referencyjnego |
| `07_strict_masked_edit` | Edycja wyłącznie zaznaczonego fragmentu | Maska + ochrona pikseli | Automatyczny pomiar **dryfu pikseli poza maską** (`MAE` i `max_diff` dla surowego wyjścia modelu oraz po deterministycznym zablokowaniu pikseli `0.00`) |

---

## 3. Kandydaci i progi rozdzielczości w teście

Każdy obecny lokalnie model testowany jest w progresji rozdzielczości (z bezpiecznym zatrzymaniem po napotkaniu OOM):
- **Poziom 1**: `512 × 512` (szybka walidacja bazowa i stabilność na 6 GB VRAM)
- **Poziom 2**: `768 × 768` (docelowa rozdzielczość robocza dla 6 GB VRAM)
- **Poziom 3**: `1024 × 1024` (test górnej granicy praktycznej rozdzielczości i czasu PCIe offload)

Konfigurowalna mapa modeli lokalnych (`D:\AndyAI\Models\ImageGen\`):
- `flux2-klein-4b` (`D:\AndyAI\Models\ImageGen\FLUX.2-klein-4B` lub wariant skwantyzowany GGUF/NF4)
- `qwen-image-edit` (`D:\AndyAI\Models\ImageGen\Qwen-Image-Edit`)
- `sdxl-inpaint` (`D:\AndyAI\Models\ImageGen\sdxl-inpainting`)
- `sd15-inpaint` (`D:\AndyAI\Models\ImageGen\sd15-inpainting`)
- `lama` (`D:\AndyAI\Models\ImageGen\lama` lub wagi `big-lama`)
- `sam2` (`D:\AndyAI\Models\ImageGen\sam2.1-hiera-tiny`)
- `realesrgan` (`D:\AndyAI\Models\ImageGen\RealESRGAN_x4plus`)

*(Dla konfiguracji z **ComfyUI** można dodatkowo przekazać `-ComfyUiUrl "http://127.0.0.1:8188"` w celu weryfikacji obecności i komunikacji API bez uruchamiania ciężkich pobrań).*

---

## 4. Mierzone metryki

Dla każdego uruchomienia zapisywany jest pełny rekord w `D:\AndyAI\Benchmarks\image-ai-benchmark-<timestamp>.json` oraz czytelne podsumowanie w `.md`:
1. `load_ms`, `infer_ms`, `unload_ms`, `total_ms`
2. `ram_baseline_mb`, `ram_peak_mb` (maksymalny RSS procesu roboczego + stan RAM systemu)
3. `vram_baseline_mb`, `vram_peak_mb`, `vram_after_unload_mb`, `vram_leak_mb`
4. `status`: `PASS` | `OOM` | `ERROR` | `SKIPPED`
5. `max_practical_resolution`: najwyższa rozdzielczość zakończona `PASS` bez OOM
6. `outside_mask_raw_max_diff`, `outside_mask_locked_max_diff` (w Scenariuszu 7)
7. `output_image_path` (zapisany obraz w `D:\AndyAI\Benchmarks\outputs\<run_id>\` do oceny wizualnej użytkownika w skali 1–5).

---

## 5. Przykładowe uruchomienie na laptopie Windows 11

### Krok 1 — Audyt środowiska, gotowości VRAM i inwentaryzacja lokalnych modeli (tryb bezpieczny, bez inferencji):
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\benchmark-local-image-ai.ps1 -PreflightOnly
```

### Krok 2 — Pełny benchmark na obecnych lokalnie modelach (opcjonalnie z własnym zdjęciem portretowym):
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\benchmark-local-image-ai.ps1 `
  -PortraitPath "D:\AndyAI\Benchmarks\samples\portrait.png" `
  -ReferencePortraitPath "D:\AndyAI\Benchmarks\samples\reference.png" `
  -Resolutions @(512, 768, 1024)
```

### Krok 3 — Test konkretnego modelu (np. wyłącznie `flux2-klein-4b` i `lama`):
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\benchmark-local-image-ai.ps1 `
  -Models @("flux2-klein-4b", "lama") `
  -Resolutions @(512, 768)
```
