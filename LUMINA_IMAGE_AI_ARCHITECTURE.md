# LUMINA-IMAGE-AI-01 — Architektura lokalnego silnika generowania i edycji obrazów

Data projektu: 2026-12-14  
Kontekst: Warstwa usług AI dla aplikacji **Lumina / PhotoClip Pro** współpracująca z **ChatGPT (SIWC)** oraz **Andy AI Engine** (środowisko referencyjne: Windows 11, Intel Core Ultra 5, 32 GB RAM, NVIDIA RTX PRO 500 Blackwell 6 GB VRAM).

---

## 1. Porównanie wariantów architektonicznych (A vs B vs C)

| Kryterium | Wariant A: Bezpośredni ComfyUI API z Luminy | Wariant B: Bezpośredni Python / Diffusers z Luminy | Wariant C: Integracja przez Andy AI Engine *(Rekomendowane)* |
|---|---|---|---|
| **Zarządzanie VRAM (6 GB!)** | Brak wiedzy o procesach `Ollama (Qwen)` i `SigLIP 2` w Andy Engine -> **wysokie ryzyko OOM** | Brak koordynacji z `Andy Engine` -> **kolizje VRAM** i duplikacja środowisk Python | **Centralny GPU Scheduler** w Andy Engine kontroluje rzeczywistą pamięć GPU (`nvidia-smi`/NVML) i wymusza wyłączność ciężkich modeli |
| **Współdzielenie modeli między aplikacjami (Kadra, Lumina)** | Możliwe tylko przez ręczne wywołania ComfyUI | Brak — środowisko przywiązane do Luminy | **Pełne** — wspólny `Model Registry`, `Capability Router` i cache modeli w `D:\AndyAI\Models` |
| **Złożoność i spójność z ekosystemem** | Lumina musiałaby utrzymywać osobny serwer, port, tokeny i grafy JSON obok Engine | Lumina musiałaby uruchamiać i monitorować własny proces Python/PyTorch obok Electrona | Lumina rozmawia wyłącznie ze znanym interfejsem **Andy AI Engine** (`127.0.0.1:8765`, RBAC klient `lumina`) |
| **Obsługa `--lowvram` / GGUF** | Najlepsza w standardzie dzięki wbudowanemu strumieniowaniu wag ComfyUI | Wymaga jawnej konfiguracji `enable_model_cpu_offload` / `bitsandbytes` / `gguf` w adapterze | **Elastyczna**: adapter `Specialist Image Runtime` w Engine może uruchamiać izolowany worker **Diffusers/PyTorch** albo bezgłowy **ComfyUI Worker** jako wewnętrzny szczegół wykonawczy |
| **Licencja i izolacja** | Ryzyko zależności od **GPL-3.0** ComfyUI oraz niestabilności niestandardowych node'ów | Czyste licencje PyTorch/Diffusers/Apache 2.0 | **Pełna izolacja procesowa** — Lumina (Electron/React) nie linkuje i nie dystrybuuje w sobie kodu GPL ani wag modeli |

### Decyzja architektoniczna: **Wariant C (Orkiestracja przez Andy AI Engine + izolowany Image Runtime Worker)**

Lumina **nie utrzymuje własnego serwera Pythona ani własnego harmonogramu GPU**. Wszystkie zadania generowania i edycji obrazów trafiają przez lokalny mostek w Node.js (`server/andyEngineClient.ts`) do **Andy AI Engine**, który udostępnia nowe możliwości w `Capability Router` i izoluje wykonanie w dedykowanym procesie potomnym (np. `D:\AndyAI\Environments\image_gen` lub opcjonalny lokalny backend ComfyUI zarządzany wewnętrznie przez adapter Engine).

---

## 2. Podział odpowiedzialności: ChatGPT (SIWC) ↔ Andy AI Engine ↔ Lumina

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    LUMINA / PHOTOCLIP PRO (Electron + React)            │
│                                                                         │
│  [Lumina Image Studio UI]                                               │
│   - Pędzel maski / Gumka / Smart Select (BiRefNet ONNX + opcjonalnie    │
│     SAM 2 przez Engine)                                                 │
│   - Prompt PL/EN + Obrazy referencyjne + Warianty + Przed/Po            │
│   - Deterministyczna OCHRONA PIKSELI POZA MASKĄ (alpha feather lock)    │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │ 1. Interpretacja polecenia (BEZ parametrów technicznych)
                ▼                                         │
┌──────────────────────────────────────┐                  │ 3. Zlecenie zadania
│  PLANER INTENCJI (bez zmian SIWC)    │                  │    generacji/edycji
│  - ChatGPT (SIWC) lub lokalny Qwen   │                  │    (tylko loopback
│  - Zwraca ustrukturyzowany zamiar:   │                  │     127.0.0.1:8765)
│    capability + czysty prompt +      │                  │
│    strictMask + role referencji      │                  │
└───────────────┬──────────────────────┘                  │
                │ 2. Walidacja kontraktu Zod w Luminie    ▼
                └───────────────────────► ┌───────────────────────────────┐
                                          │     ANDY AI ENGINE (127.0.0.1)│
                                          │                               │
                                          │  Capability Router:           │
                                          │   - image.generate            │
                                          │   - image.edit                │
                                          │   - image.inpaint             │
                                          │   - image.remove_object       │
                                          │   - image.segment_interactive │
                                          │   - image.upscale             │
                                          │                               │
                                          │  GPU Scheduler (Mutual Lock): │
                                          │   1. Zbadaj realne VRAM (NVML)│
                                          │   2. Wyładuj Qwen (Ollama)    │
                                          │      i SigLIP 2 przed startem │
                                          │   3. Uruchom Image Worker     │
                                          │   4. Zwolnij i zweryfikuj VRAM│
                                          └───────────────┬───────────────┘
                                                          │
                                                          ▼
                                          ┌───────────────────────────────┐
                                          │ ISOLATED IMAGE WORKER PROCESS │
                                          │ (Python Diffusers/GGUF lub    │
                                          │  zarządzany ComfyUI headless) │
                                          │  - FLUX.2 Klein 4B (Q4/NF4)   │
                                          │  - LaMa (usuwanie obiektów)   │
                                          │  - SAM 2.1 (zaznaczanie)      │
                                          │  - Real-ESRGAN (tile=400)     │
                                          └───────────────────────────────┘
```

### Zasady współpracy komponentów
1. **Użytkownik nigdy nie widzi parametrów technicznych** (liczby kroków, CFG, nazw schedulerów, formatów kwantyzacji, `denoising_strength`).
2. **ChatGPT (przez SIWC) lub lokalny Qwen (przez Engine)** pełni wyłącznie rolę inteligencji fotograficznej:
   - klasyfikuje intencję (`image.generate`, `image.edit`, `image.inpaint`, `image.remove_object`),
   - przekształca polskie polecenie na precyzyjny opis sceny (w tym na język angielski tam, gdzie model dyfuzyjny osiąga wyższą jakość),
   - określa tryb ochrony maski (`strict_mask: true/false`) i rolę zdjęć referencyjnych (`identity`, `style`, `object`).
3. **Andy AI Engine (deterministyczny `Capability Router`)** dobiera rzeczywisty model lokalny (np. `image.remove_object` -> `LaMa`, `image.inpaint` / `image.edit` -> `FLUX.2-klein-4B-Q4`), bezpieczne parametry pod 6 GB VRAM (`max_edge`, `steps`, `cpu_offload`) oraz pilnuje sekwencyjnego zwalniania VRAM.

---

## 3. Zarządzanie pamięcią GPU (6 GB VRAM) — brak kolizji LLM ↔ Generator

Ponieważ RTX PRO 500 Blackwell ma **6113 MiB VRAM**, jednoczesne trzymanie w pamięci karty modelu językowego (**Qwen3.5-9B** w Ollama) i modelu dyfuzyjnego (**FLUX.2 Klein 4B** / **SDXL**) spowodowałoby natychmiastowy błąd **OOM** lub gwałtowne przelewanie do pamięci współdzielonej Windows (spadek wydajności 10–30×).

### Protokół wyłączności GPU (`GPU Mutual Exclusion Protocol`)

| Krok | Akcja GPU Schedulera w Andy AI Engine | Gwarancja |
|---|---|---|
| **1. Pre-flight VRAM** | Odczyt rzeczywistego wolnego VRAM ze sterownika NVIDIA (`pynvml` / `nvidia-smi`), a nie tylko `torch.cuda.mem_allocated()`. | Uwzględnia Electron, przeglądarkę, DWM i procesy zewnętrzne. |
| **2. Wyładowanie modeli kolidujących** | Jeśli aktywny jest `SigLIP 2` -> wywołanie `unload()` i `torch.cuda.empty_cache()`. Jeśli w Ollama załadowany jest `qwen3.5-9b-heretic` -> wysłanie żądania wyładowania (`keep_alive: 0` przez `OllamaAdapter`), potwierdzenie spadku VRAM przed startem generatora. | **Nigdy** Qwen + generator jednocześnie w 6 GB VRAM. |
| **3. Start izolowanego workera** | Uruchomienie zadania w osobnym procesie roboczym (`SpecialistImageWorker`) z limitem rozdzielczości roboczej (np. maks. bok 768–1024 px z `cpu_offload`). | Po awarii/anulowaniu OOM cały proces można czysto ubić bez zatrucia głównego procesu Engine. |
| **4. Kontrolowany fallback** | W razie OOM podczas inferencji: automatyczna degradacja tylko w ramach bezpiecznej siatki (zmniejszenie rozdzielczości roboczej do `512`/`640` + wymuszenie `sequential_cpu_offload`), a jeśli użytkownik kliknie **Anuluj** -> natychmiastowe przerwanie pętli kroków `AbortSignal` i terminacja workera. | Zero zawieszania systemu Windows 11. |
| **5. TTL i odzyskanie VRAM** | Po zakończeniu zadania worker utrzymuje wagi w RAM/VRAM maksymalnie przez konfigurowalny TTL (np. **90 s** dla trybu iteracyjnych poprawek w Studio), a przy pierwszym żądaniu tekstowym (`text.interpret_command`) lub wyczerpaniu TTL jest natychmiast wyładowywany z weryfikacją odzyskania VRAM. | Szybkie kolejne iteracje w Image Studio, ale natychmiastowy powrót pamięci dla Qwen/SigLIP 2 po wyjściu. |

---

## 4. Ścisła ochrona pikseli poza zaznaczoną maską (Gwarancja deterministyczna)

Modele dyfuzyjne przechodzą przez enkoder i dekoder **VAE**, co nawet przy niezmienionym obszarze potrafi powodować minimalne rozmycie lub zmianę barwy pikseli poza maską. W **Lumina Image Studio** wprowadzamy dwuwarstwową ochronę:

1. **Warstwa modelowa (Inpainting / ROI)**:
   - Model otrzymuje obraz wejściowy oraz maskę binarną `M(x, y) ∈ [0, 1]` (gdzie `1` oznacza obszar do zmiany, `0` obszar chroniony).
   - Przy lokalnych edycjach obiektu (np. kapelusz, usuwanie elementu) Engine wycina **ROI** (*Region of Interest*) z odpowiednim marginesem kontekstu (np. +25–40% wokół maski), wykonuje inferencję w wyższej lokalnej gęstości pikseli, a następnie wkleja wycinek z powrotem.
2. **Warstwa deterministyczna (Bit-Exact Outside-Mask Lock)**:
   - Po powrocie wygenerowanego obrazu z Engine, moduł kompozycji w Luminie (lub adapter post-processingu) nakłada wygładzone pióro krawędzi **wyłącznie do wewnątrz lub na wąskim marginesie przejścia**, z twardym warunkiem:
     $$\forall (x,y) \text{ poza } (\text{maska} \cup \text{wąski feather } \delta): \quad I_{\text{out}}(x, y) \equiv I_{\text{orig}}(x, y)$$
   - Gdy użytkownik włączy przełącznik **„Ścisła ochrona pikseli poza maską”** (domyślnie **WŁĄCZONY** przy aktywnej masce), żaden piksel poza zaznaczonym obszarem nie ulega zmianie przez rekonstrukcję VAE.

---

## 5. Kontrakt komunikacyjny dla przyszłego etapu wdrożeniowego

Proponowane nowe identyfikatory w `Capability Router` Andy AI Engine (do wdrożenia dopiero **po** wynikach benchmarku na Windows):
- `image.generate` — generowanie nowego obrazu na podstawie opisu (+ opcjonalne referencje).
- `image.edit` — edycja całościowa lub sterowana instrukcją (zmiana tła, stylu, oświetlenia, ubrania).
- `image.inpaint` — edycja/dodanie elementu wyłącznie w obszarze maski z opcjonalnym zdjęciem referencyjnym.
- `image.remove_object` — bezhalucynacyjne usuwanie obiektu z użyciem maski (preferowany `LaMa` ROI).
- `image.segment_interactive` — szybka segmentacja punkt/ramka pod pędzel/kliknięcie użytkownika (`SAM 2.1`).
- `image.upscale` — opcjonalne wyostrzenie/powiększenie rezultatu (`Real-ESRGAN` z kafelkowaniem).

Wszystkie połączenia pozostają ograniczone wyłącznie do pętli zwrotnej `127.0.0.1`, chronione tokenem RBAC klienta `lumina`, bez wysyłania obrazów na zewnętrzne serwery generatywne.
