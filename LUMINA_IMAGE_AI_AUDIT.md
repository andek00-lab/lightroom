# LUMINA-IMAGE-AI-01 — Audyt technologiczny lokalnych modeli i silników generowania oraz edycji obrazów

Data audytu: 2026-12-14  
Status etapu: **Audyt i projekt architektury (bez pobierania wag modeli i bez implementacji docelowego generatora)**

---

## 1. Profil sprzętowy środowiska docelowego i budżet pamięci

| Parametr | Wartość referencyjna | Konsekwencja dla generatywnego AI |
|---|---|---|
| System operacyjny | Windows 11 x64 | WDDM rezerwuje zwykle ~350–750 MiB VRAM na pulpit, Electron/Chromium oraz DWM |
| CPU | Intel Core Ultra 5 (14 wątków logicznych) | Wystarczający do orkiestracji, dekompresji GGUF i CPU offload po PCIe |
| RAM systemowy | 32 GB DDR5 | Kluczowy zasób: umożliwia **CPU offload** wag 4-bit/8-bit (10–18 GB) bez zapełnienia pamięci fizycznej |
| GPU | NVIDIA RTX PRO 500 Blackwell Laptop GPU (`sm_120`) | Nowa architektura Blackwell wymaga **PyTorch >= 2.7/2.11 + `cu128`/`cu130`** (obecne w środowisku: `PyTorch 2.11.0+cu128`, sterownik `597.13`, CUDA `13.2`) |
| VRAM fizyczny | **6113 MiB (~6,0 GB)** | **Twardy limit**: przy rezerwie WDDM + buforze bezpieczeństwa Engine (`1024 MiB`) realny budżet roboczy dla jednego potoku wynosi **~4,0–5,0 GiB VRAM** |
| Istniejące modele Engine | Ollama (`qwen3.5-9b-heretic`), `SigLIP 2` (`~1574 MiB`), BiRefNet WebGPU | **Krytyczne ograniczenie**: model generatywny **nie może** współdzielić 6 GB VRAM jednocześnie z Qwen3.5-9B lub SigLIP 2 — wymagane jest sekwencyjne wyładowywanie i blokada GPU |

> **Zasada rzetelności metodologicznej:** Wszystkie poniższe wartości czasu wykonania i zużycia pamięci dla modeli jeszcze nieuruchomionych na docelowym laptopie stanowią **szacunki literaturowe oraz wymagania dokumentacyjne (UNVERIFIED ON TARGET HARDWARE)**. Nie są to wyniki rzeczywistych benchmarków. Rzeczywiste pomiary na RTX PRO 500 Blackwell zostaną zebrane dopiero skryptem z `LUMINA_IMAGE_AI_BENCHMARK_PLAN.md`.

---

## 2. Zbiorcza tabela porównawcza kandydatów (limit ~6 GB VRAM + 32 GB RAM)

| Model / Silnik | Licencja | Wymagania VRAM (FP16 / Skwantyzowany + Offload) | Wymagania RAM (przy offload) | Zgodność Blackwell (`cu128+`) | T2I | I2I | Inpainting / Maski | Ref. / Tożsamość | Ocena dopasowania do 6 GB VRAM |
|---|---|---|---|---|---|---|---|---|---|
| **FLUX.2 [klein] 4B** | **Apache 2.0** | ~13 GB (BF16) / **~3,5–5,5 GB (GGUF Q4_K_M / NF4 + CPU offload)** | ~10–16 GB | Tak (Diffusers / ComfyUI `cu128`) | Tak | Tak | Tak (maska + edycja naturalna) | Tak (1–8 obrazów ref., wysoka spójność) | **Kandydat nr 1 (Uniwersalny T2I + Edycja + Ref.)** |
| **Qwen-Image-Edit (20B)** | **Apache 2.0** | >40 GB (BF16), ~20–24 GB (FP8) / **~5–6 GB tylko przy bardzo agresywnym CPU offload (GGUF Q4 ~12–13 GB)** | ~18–26 GB | Tak (ComfyUI GGUF `cu128`) | Tak (wtórnie) | Tak | Edycja instrukcyjna (słabsza twarda ochrona poza maską bez kompozycji) | Tak (multi-ref, wysoka tożsamość i tekst) | **Ryzykowny na 6 GB** — bardzo wolny przez ciągły transfer PCIe z RAM; warto przetestować w benchmarku |
| **SDXL Inpainting (+ IP-Adapter / PuLID)** | **OpenRAIL++-M** (adaptery MIT) | ~8–12 GB (FP16) / **~4,5–5,8 GB (FP8/GGUF + sequential CPU offload)** | ~10–16 GB | Tak (`cu128`) | Tak (bazowy SDXL) | Tak | **Tak (natywne 9-kanałowe UNet z maską)** | Wymaga dodatkowych wag (`IP-Adapter`/`PuLID` -> ryzyko OOM na 6 GB) | **Kandydat zapasowy** do precyzyjnego inpaintingu z maską |
| **SD 1.5 Inpainting** | **OpenRAIL-M** | **~3,2–4,5 GB (FP16, natywnie bez offload przy 512–768 px)** | ~4–6 GB | Tak (`cu128` / `sd.cpp`) | Tak (niższa jakość tekstu/dłoni) | Tak | **Tak (natywnie 9 kanałów UNet)** | Wymaga ControlNet / IP-Adapter | **Najlżejszy wariant awaryjny** — szybki, ale wyraźnie starsza jakość od FLUX.2 |
| **LaMa (Large Mask Inpainting)** | **Apache 2.0** | **~1,5–4,5 GB** (zależnie od rozdzielczości wycinka ROI; możliwy też CPU/ONNX) | ~2–4 GB | Tak (PyTorch `cu128` / ONNX) | Nie | Nie | **Wyłącznie usuwanie obiektów/rys** | Brak (wypełnia tłem kontekstowym) | **Kandydat nr 1 dla usuwania obiektów** (szybki, zero halucynacji, idealny do Scenariusza 3) |
| **SAM 2 / SAM 2.1 (Tiny/Small)** | **Apache 2.0** | **~0,5–1,5 GB** (pojedynczy obraz 1024×1024) | ~1,5–3 GB | Tak (`cu128`) | Nie | Nie | Nie (narzędzie **inteligentnego zaznaczania maski**) | Nie | **Kandydat nr 1 do zaznaczania punkt/ramka w Image Studio** (obok BiRefNet Lite) |
| **Real-ESRGAN** | **BSD-3-Clause** | **~2,0–4,0 GB** z kafelkowaniem (`--tile 400`) | ~2–4 GB | Tak (`cu128` / Vulkan) | Nie | Nie (wyłącznie upscaling 2×/4×) | Nie | Zachowuje oryginał, wzmacnia detal | **Kandydat nr 1 do końcowego powiększania** po generacji w 512–768 px |
| **Z-Image-Turbo (6B)** *(dodatkowy)* | **Apache 2.0** | ~16 GB (BF16) / **~4,5–5,8 GB (GGUF Q4 + offload)** | ~10–14 GB | Tak (`ComfyUI` / `sd.cpp`) | **Tak (bardzo szybki T2I)** | Ograniczona (głównie z adapterami) | Ograniczony w bazie | Brak natywnej wieloreferencji | Alternatywa dla szybkiego T2I, słabsza do złożonej edycji portretowej |
| **OmniGen2 (7B)** *(dodatkowy)* | **Apache 2.0** | ~17 GB (BF16) / **<4–5 GB z `sequential_cpu_offload`** | ~14–20 GB | Tak (PyTorch `cu128`) | Tak | Tak | Instrukcyjna + referencyjna | Tak (multi-ref w kontekście) | Ciekawy model badawczy, lecz wyraźnie wolniejszy przy sequential offload niż Klein 4B (4 kroki) |
| **ComfyUI (silnik uruchomieniowy)** | **GPL-3.0** | Narzut własny ~0,3 GB + dynamiczne strumieniowanie (`--lowvram` / `--novram`) | Zależne od grafu | **Tak (PyTorch `cu128` `sm_120`)** | Zależne od workflow | Zależne od workflow | Zależne od workflow | Zależne od workflow | Silnik grafowy z najlepszym zarządzaniem niskim VRAM, ale wymaga izolacji procesowej/licencyjnej |
| **`stable-diffusion.cpp` (GGML)** *(dodatkowy)* | **MIT** | Minimalny narzut C++ (brak ciężkiego narzutu PyTorch) | Niski narzut | Wymaga kompilacji CUDA `sm_120` | Tak (SD1.5/SDXL/FLUX/Z-Image) | Tak | Tak | Ograniczone (ControlNet/LoRA, słabsza wieloreferencja FLUX.2) | Świetny lekki runtime dla GGUF, jeśli obsługuje docelowy graf danego modelu |

---

## 3. Szczegółowa analiza każdego rozwiązania

### 3.1. FLUX.2 [klein] 4B (`black-forest-labs/FLUX.2-klein-4B`)
- **Architektura i kwantyzacja**: 4-miliardowy destylowany *Rectified Flow Transformer* (4 kroki inferencji w wariancie destylowanym) ze wsparciem T2I, edycji wieloreferencyjnej (1–8 obrazów) oraz masek. Dostępne kwantyzacje społecznościowe **GGUF (`Q4_K_M`, `Q5_K_M`, `Q8_0`)**, **FP8** oraz dynamiczne **NF4** (`bitsandbytes`). Plik `Q4_K_M` samego transformera waży ok. 2,5–2,8 GB, ale należy pamiętać o enkoderze tekstu (rodzina Qwen3-4B) oraz VAE.
- **RAM i VRAM + CPU offload**: W pełnej precyzji BF16 wymaga ok. 13 GB VRAM (nie mieści się na RTX PRO 500 6 GB). Po zastosowaniu **kwantyzacji Q4_K_M/NF4 oraz CPU offload** (`enable_model_cpu_offload()` / `enable_sequential_cpu_offload()` w Diffusers lub `--lowvram` z node'em GGUF w ComfyUI) szacunkowy szczyt VRAM spada w okolice **3,5–5,5 GB**, mieszcząc się w 32 GB RAM.
- **Zgodność Blackwell**: Obsługiwany przez PyTorch `2.11.0+cu128` (`sm_120`). Przy `Q4` na Blackwellu należy zweryfikować w benchmarku, czy `bfloat16` aktywacje nie powodują przepełnienia podczas próbkowania przy `1024×1024` (bezpieczniejszy punkt startowy to `768×768` / `512×512` + ewentualny Real-ESRGAN).
- **Licencja**: **Apache 2.0** (w pełni komercyjna, w odróżnieniu od większego modelu FLUX.2 9B/Dev).
- **Możliwości edycyjne**: Obsługuje **T2I**, **I2I**, **Inpainting z maską**, **obrazy referencyjne** oraz **zachowanie tożsamości postaci** w ramach jednego spójnego modelu.
- **Przewidywana wydajność *(szacunek literaturowy)***: Dzięki 4 krokom próbkowania wariant destylowany może być wielokrotnie szybszy niż 20–30-krokowe SDXL lub 20B Qwen-Image-Edit, nawet uwzględniając narzut CPU offload po PCIe (orientacyjnie kilka–kilkanaście sekund przy 512–768 px; dokładny pomiar w benchmarku Windows).

### 3.2. Qwen-Image-Edit (np. `Qwen-Image-Edit-2509` / `2511`)
- **Architektura i kwantyzacja**: 20-miliardowy *Multimodal Diffusion Transformer* połączony z enkoderem wizyjno-językowym Qwen-VL. Dostępne wagi FP8 (~20–24 GB) oraz **GGUF Q4_K_M / Q4_0 (~11,9–13,2 GB samych wag)** + przyspieszone LoRA (np. Lightning/4–8 kroków).
- **RAM i VRAM + CPU offload**: Waga 4-bitowa (12–13 GB) przekracza pojemność 6 GB VRAM ponad dwukrotnie. Uruchomienie wymaga agresywnego strumieniowania bloków z 32 GB RAM przez magistralę PCIe (`--novram` / `sequential_cpu_offload`) i pochłania szacunkowo 18–26 GB RAM.
- **Zgodność Blackwell**: Działa na PyTorch `cu128` / ComfyUI GGUF, jednak ciągły swap między RAM i VRAM stanowi wąskie gardło.
- **Licencja**: **Apache 2.0** (w pełni komercyjna).
- **Możliwości edycyjne**: Wybitna jakość semantycznej edycji naturalnym językiem (zmiana ubrań, przenoszenie obiektów, edycja tekstu, wysoka spójność tożsamości z wielu obrazów referencyjnych). **Ograniczenie krytyczne**: nie jest to klasyczny model 9-kanałowy z twardą maską pikselową — do ścisłej ochrony pikseli poza maską w Luminie niezbędne byłoby deterministyczne domieszanie po inferencji (`orig * (1 - softMask) + edited * softMask`), a ponadto edycje pełnokadrowe mogą subtelnie przesuwać piksele.
- **Przewidywana wydajność *(szacunek literaturowy)***: Na 6 GB VRAM istnieje wysokie ryzyko czasów rzędu **kilkudziesięciu sekund do >2 minut** na jedno wywołanie przez transfer PCIe 12–13 GB wag w każdym kroku. Wymaga twardej weryfikacji w benchmarku przed jakąkolwiek decyzją wdrożeniową.

### 3.3. Stable Diffusion 1.5 Inpainting oraz SDXL Inpainting
- **Architektura i kwantyzacja**: Klasyczne UNet-y inpaintingowe z dodatkowymi kanałami dla zamaskowanego obrazu i maski binarnej (SD 1.5 ~0,86B param.; SDXL ~2,6B param. + dual CLIP). Dostępne w FP16, FP8 oraz GGUF.
- **RAM i VRAM + CPU offload**:
  - **SD 1.5 Inpainting**: mieści się **natywnie w ~3,5–4,5 GB VRAM** w `FP16` przy `512×512`–`768×768` bez offloadu.
  - **SDXL Inpainting**: w `FP16` wymaga ~8–12 GB VRAM; na 6 GB VRAM wymaga `enable_model_cpu_offload()` lub kwantyzacji FP8/GGUF oraz niższej rozdzielczości (`768×768` lub wycinek ROI w wysokiej rozdzielczości).
- **Licencja**: **CreativeML Open RAIL++-M** (SDXL) / **CreativeML Open RAIL-M** (SD 1.5) — dopuszcza użycie komercyjne z zastrzeżeniami etycznymi.
- **Możliwości edycyjne**: Znakomita natywna obsługa masek i precyzyjnego lokalnego wrysowywania (np. dodanie kapelusza w wycinku ROI). **Słabość**: brak natywnej obsługi zdjęć referencyjnych i zachowania tożsamości bez dokładania adapterów (**IP-Adapter** / **PuLID**, ~1–2,5 GB dodatkowego VRAM), które na karcie 6 GB łatwo doprowadzają do OOM.

### 3.4. LaMa (Large Mask Inpainting)
- **Charakterystyka**: Wyspecjalizowana sieć z konwolucjami Fouriera (FFC) wyłącznie do **usuwania obiektów, napisów, skaz i wypełniania ubytków** tłem kontekstowym.
- **RAM i VRAM**: Ok. **1,5–4,5 GB VRAM** przy pracy na kadrze lub wycinku ROI ~1024 px (może spaść jeszcze niżej na wycinku wokół maski lub działać awaryjnie na CPU/ONNX). Przy pełnych kadrach >2K pobór pamięci gwałtownie rośnie — w Luminie należy zawsze stosować *ROI crop + padding* wokół zaznaczonej maski.
- **Licencja**: **Apache 2.0**.
- **Ograniczenia**: Brak promptów tekstowych (nie doda kapelusza ani nie zmieni ubrania) — wyłącznie czyste usuwanie i rekonstrukcja tła. Właśnie dlatego jest idealnym uzupełnieniem obok modelu dyfuzyjnego.

### 3.5. SAM 2 / SAM 2.1 (Segment Anything Model 2)
- **Charakterystyka**: Model segmentacji interaktywnej (punkty *dodaj/odejmij*, ramka zaznaczenia). Nie generuje i nie edytuje pikseli.
- **RAM i VRAM**: Wariant `sam2.1-hiera-tiny` lub `small` zużywa szacunkowo **~0,5–1,5 GB VRAM** dla pojedynczego zdjęcia (`1024×1024`). Licencja **Apache 2.0**.
- **Rola w Luminie**: Idealny do narzędzia „Inteligentne zaznaczanie obiektów” w *Lumina Image Studio* (np. kliknięcie na sam kapelusz, kurtkę lub obiekt na stole), uzupełniając już działający w Luminie **BiRefNet Lite ONNX** (który służy do automatycznego wycinania głównego obiektu/postaci).

### 3.6. Real-ESRGAN
- **Charakterystyka**: Sieć super-rozdzielczości 2× / 4× (m.in. `RealESRGAN_x4plus`, warianty fotograficzne). Licencja **BSD-3-Clause**.
- **RAM i VRAM**: Ok. **2–4 GB VRAM** z automatycznym kafelkowaniem (`tile=400`, `tile_pad=16`), co całkowicie eliminuje ryzyko OOM na 6 GB VRAM.
- **Rola w Luminie**: Gdy generator dyfuzyjny na 6 GB VRAM pracuje najszybciej i najstabilniej przy `768×768` lub `1024×1024` (lub w wycinku ROI), Real-ESRGAN pozwala odzyskać ostrość i detal końcowej warstwy przed przeniesieniem do projektu Luminy.

### 3.7. Rozwiązania dodatkowe dopasowane do 6 GB VRAM + 32 GB RAM
1. **Z-Image-Turbo (6B, Apache 2.0)** — bardzo szybki model S3-DiT dla T2I w wariantach 4-bit GGUF (~4,5–5,8 GB VRAM), jednak ustępuje **FLUX.2 Klein 4B** pod względem natywnej edycji wieloreferencyjnej i pracy z maskami.
2. **OmniGen2 (7B, Apache 2.0)** — ujednolicony model multimodalny T2I + edycja + referencje z wbudowanym `sequential_cpu_offload` schodzącym poniżej 3–4 GB VRAM kosztem czasu wykonania.
3. **`stable-diffusion.cpp` (MIT)** — natywna biblioteka C++/GGML w CUDA; brak narzutu Python/PyTorch (~0,8–1,2 GB oszczędności pamięci narzutowej), świetna opcja pod GGUF, jeśli docelowy model (np. FLUX.2 Klein 4B / SDXL / SD1.5) ma pełne wsparcie danej architektury w bieżącej wersji `sd.cpp`.

---

## 4. Rekomendacja wstępna do weryfikacji w benchmarku Windows

1. **Podstawowy model generatywno-edycyjny do przetestowania jako Priorytet 1**: **FLUX.2 [klein] 4B** (wariant skwantyzowany `Q4_K_M` / `NF4` z CPU offload do 32 GB RAM) — jedyny nowoczesny model **Apache 2.0** o rozmiarze 4B łączący T2I, edycję, maski, wiele zdjęć referencyjnych i dobrą spójność postaci w budżecie ~6 GB VRAM.
2. **Specjalista od usuwania obiektów (Priorytet 1 dla usuwania)**: **LaMa** (ROI crop + Apache 2.0) — szybszy, ostrzejszy i pozbawiony halucynacji w porównaniu z dużymi modelami dyfuzyjnymi przy prostym usuwaniu obiektów.
3. **Inteligentne zaznaczanie fragmentów**: **SAM 2.1 (`tiny`/`small`)** (Apache 2.0) jako uzupełnienie istniejącego lokalnego **BiRefNet Lite ONNX** w Luminie.
4. **Kandydaci porównawczy w benchmarku**: **SDXL Inpainting (FP8 / offload)** jako punkt odniesienia dla precyzyjnego inpaintingu z maską oraz **Qwen-Image-Edit (4-bit GGUF + offload)** w celu zmierzenia, czy przy 6 GB VRAM transfer PCIe pozwala na akceptowalny czas edycji ubrań/tożsamości.
5. **Upscaling**: **Real-ESRGAN** (z kafelkowaniem `tile=400`, BSD-3-Clause).
