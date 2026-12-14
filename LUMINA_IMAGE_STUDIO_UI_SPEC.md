# LUMINA-IMAGE-AI-01 — Specyfikacja okna edycyjnego „Lumina Image Studio”

Data specyfikacji: 2026-12-14  
Inspiracja UX: **ChatGPT Images** (duże centralne płótno, konwersacyjne polecenia na jednym zdjęciu, maskowanie pędzlem i inteligentnym wskazaniem, iteracyjna praca nad wariantami).

---

## 1. Pozycja w aplikacji i zasada izolacji

- **Osobne pełnoekranowe okno robocze (overlay / dedykowane Studio)** otwierane z modułu **„Stwórz z AI”** (przycisk w lewym pasku obok Centrum AI) lub z menu warstwy fotograficznej (*„Edytuj w Image Studio”*).
- **Nie przebudowuje Centrum AI**: panel `AndyAssistantPanel` zachowuje dotychczasową obsługę korekcji fotograficznych, planów Creative Studio i providerów planowania.
- **Nie mutuje głównego projektu w trakcie iteracji**: cała sesja w *Lumina Image Studio* toczy się na lokalnej kopii roboczej z własną historią wariantów, aż do świadomego kliknięcia przeniesienia rezultatu do projektu Luminy.

---

## 2. Układ interfejsu (4 strefy)

```
┌────────────────────────────────────────────────────────────────────────────┐
│ [Lumina Image Studio]  Źródło: Portret.jpg     [Przed/Po] [↺ Ctrl+Z] [↻]   │
│                                      [Dodaj jako warstwę] [Zastąp warstwę] │
├───────┬───────────────────────────────────────────────────────────┬────────┤
│ PĘDZEL│                                                           │WARIANTY│
│       │                                                           │        │
│ [🖌️]  │                                                           │ [Oryg.]│
│ [⌫]   │           DUŻY CENTRALNY PODGLĄD ZDJĘCIA                  │        │
│       │           (zoom, przesuwanie, nałożona maska,             │ [W1 ✓] │
│ Rozm. │            podgląd Przed/Po w układzie split)             │        │
│ [●━━] │                                                           │ [W2  ] │
│       │                                                           │        │
│ [✨]  │                                                           │ [W3  ] │
│ Smart │                                                           │        │
│       │                                                           │        │
│ [🔒]  │                                                           │        │
│ Ochr. │                                                           │        │
│ piks. │                                                           │        │
├───────┴───────────────────────────────────────────────────────────┴────────┤
│ [📎 Dodaj zdjęcia referencyjne (0/4)]  [Rozmiar: Auto / 1:1 / 16:9 / 9:16] │
│ ┌──────────────────────────────────────────────────────────────┐ [Wykonaj] │
│ │ Opisz co wygenerować lub zmienić (np. „Dodaj czarny kapelusz”)│ [Anuluj]  │
│ └──────────────────────────────────────────────────────────────┘           │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Szczegółowa specyfikacja wymaganych funkcji (12/12)

1. **Duży centralny podgląd zdjęcia**:
   - Zajmuje min. 70% powierzchni okna Studio.
   - Obsługuje powiększanie (`Shift + Scroll`, `+`/`-`, `Shift + 0` dopasowanie do okna), przesuwanie (`Spacja + przeciągnięcie` lub środkowy przycisk) oraz przezroczystość na szachownicy dla masek.
2. **Pole polecenia w języku naturalnym**:
   - Pojedyncze pole tekstowe po polsku (np. *„Wygeneruj minimalistyczne studio produktowe”*, *„Dodaj ciemny wełniany kapelusz”*, *„Usuń przechodnia po lewej”*, *„Zmień marynarkę na lnianą beżową”*).
   - **Zero technicznych suwaków generatora**: brak w UI pól takich jak *CFG*, *Steps*, *Sampler*, *Seed*, *Denoise strength* czy *Quantization*.
3. **Zaznaczanie obszaru pędzlem**:
   - Półprzezroczysta czerwono-niebieska maska na płótnie (kolor dobierany automatycznie dla kontrastu), rysowanie płynnymi pociągnięciami myszą lub rysikiem z wykorzystaniem narzędzi maskowych opartych o istniejący `src/engine/layerMask.ts`.
4. **Gumka i regulacja wielkości pędzla**:
   - Przełącznik trybu **Pędzel (zaznacz)** / **Gumka (odejmij)** oraz szybki skrót `X`.
   - Suwak **Wielkość pędzla** (`4 px – 250 px`, skróty `[` i `]`) + opcjonalnie delikatna miękkość krawędzi (`Twardy` / `Miękki`).
   - Przyciski pomocnicze: **Wyczyść maskę** oraz **Odwróć maskę**.
5. **Inteligentne zaznaczanie obiektów**:
   - Tryb kliknięcia obiektu (**Kliknij element, aby zaznaczyć**, np. kurtka, osoba, przedmiot w ręku) zasilany lokalnie przez **SAM 2.1** (przez Andy AI Engine `image.segment_interactive`) lub automatyczne **Zaznacz główną postać / tło** (wykorzystujące istniejący w Luminie **BiRefNet Lite ONNX**).
   - Kliknięcie z `Shift` dodaje kolejny element do maski; kliknięcie z `Alt` odejmuje obiekt od maski.
6. **Dodawanie zdjęć referencyjnych**:
   - Pasek miniatur nad polem polecenia umożliwiający przeciągnięcie plików z dysku, wybór z otwartych warstw projektu lub z biblioteki zdjęć (maks. 4–6 referencji w sesji).
   - Krótka etykieta roli (automatyczna lub 1-klik: *Ta sama osoba / Styl / Przedmiot*), dzięki której model zachowuje rysy twarzy, stylizację lub detal produktu.
7. **Generowanie i edycja obrazów**:
   - Gdy brak obrazu źródłowego (tryb *Nowy obraz*): generowanie Text-to-Image z opcjonalnymi referencjami postaci/stylu.
   - Gdy obecny jest obraz bazowy (bez maski): edycja globalna Image-to-Image (np. zmiana tła, oświetlenia, nastroju).
   - Gdy narysowana jest maska: lokalny Inpainting / usuwanie obiektu w obrębie zaznaczenia.
8. **Kolejne polecenia odnoszące się do poprzedniego rezultatu**:
   - Po wygenerowaniu wariantu `W1` staje się on automatycznie aktywnym obrazem roboczym dla kolejnego polecenia (np. po *„Zmień tło na paryską kawiarnię”* użytkownik wpisuje *„Teraz dodaj mu okulary przeciwsłoneczne”*).
   - Zawsze można kliknąć dowolny wcześniejszy krok w pasku wariantów lub *Oryginał*, aby rozgałęzić edycję od wcześniejszej wersji.
9. **Historia wariantów**:
   - Prawa wąska listwa miniatur (`Oryginał`, `W1`, `W2`, `W3`...) przechowująca prompt, informację czy użyto maski, miniaturę oraz obraz wyjściowy bieżącej sesji.
   - Możliwość usunięcia nieudanego wariantu bez utraty pozostałych.
10. **Porównanie Przed / Po**:
    - Przełącznik **Przed / Po** w górnym pasku:
      - tryb **Linia podziału (Split)** przesuwana myszą na centralnym podglądzie,
      - szybki podgląd **Przytrzymaj `\` (lub przycisk)** pokazujący natychmiast oryginalny stan sprzed edycji.
11. **`Ctrl+Z` / `Ctrl+Y`**:
    - Kontekstowy stos cofania wewnątrz Studio:
      - podczas rysowania maski `Ctrl+Z` / `Ctrl+Y` cofa i ponawia **poszczególne pociągnięcia pędzla / kliknięcia Smart Select**,
      - po wygenerowaniu wariantu `Ctrl+Z` przełącza z powrotem na poprzedni wariant sesji (z zachowaniem maski do ewentualnej poprawki).
    - Po przeniesieniu gotowego obrazu do projektu Luminy operacja zapisuje się w głównej historii projektu jako **dokładnie 1 krok Undo**.
12. **Przenoszenie rezultatu do projektu Luminy jako edytowalnej warstwy**:
    - Trzy jawne akcje przeniesienia (analogiczne do sprawdzonych handlerów w `src/App.tsx`):
      - **Dodaj jako nową warstwę** (`PhotoLayer` typu `overlay`, w pełni przesuwalna, skalowalna, z możliwością dalszej maski i korekcji Lightroom),
      - **Zastąp aktywną warstwę** (z zachowaniem oryginalnego zdjęcia źródłowego w historii Undo, cofa się jednym `Ctrl+Z`),
      - **Ustaw jako tło sceny** albo **Otwórz jako nowy projekt**.

---

## 4. Tryb ścisłej ochrony pikseli poza zaznaczoną maską

- Przełącznik w lewym pasku narzędzi: **„Ścisła ochrona pikseli poza maską”** (domyślnie **WŁĄCZONY**, gdy użytkownik ma aktywną maskę).
- **Mechanizm działania**:
  1. Model lokalny w Andy AI Engine otrzymuje wycinek ROI + maskę.
  2. Przed wyświetleniem wariantu w Studio, Lumina (lub worker Engine) wykonuje deterministyczne łączenie z oryginalnym obrazem wejściowym: piksele na zewnątrz maski (`alpha = 0`) są **w 100% kopiowane z oryginału**, z kontrolowanym miękkim przejściem jedynie w strefie brzegu maski (np. 3–6 px).
  3. W UI wyświetla się dyskretny wskaźnik: *„Obszar poza maską zablokowany pikselowo”*.
- Gdy użytkownik chce zmienić kompozycję całościowo (np. zmiana całego tła bez maski albo zmiana proporcji kadru), tryb ochrony jest nieaktywny lub przełączany na edycję pełnokadrową.

---

## 5. Rola ChatGPT (SIWC) i brak technicznych parametrów po stronie użytkownika

Użytkownik komunikuje wyłącznie cel artystyczny lub edycyjny. Warstwa inteligencji (**ChatGPT przez SIWC** w trybie online lub **Qwen3.5-9B przez Andy AI Engine** w trybie offline) działa jako niewidoczny reżyser techniczny:

1. **Wejście przekazywane do planera intencji** (bez tajnych kluczy, przy zachowaniu dotychczasowej polityki zgód SIWC):
   - treść polecenia użytkownika w języku polskim,
   - flagi kontekstu Studio: `hasBaseImage`, `hasMask`, `maskCoveragePct`, `referenceCount`, `strictMaskLock`, `canvasAspect`.
2. **Wyjście planera intencji (zwalidowane przez Zod w Luminie)**:
   - `capability`: `'image.generate' | 'image.edit' | 'image.inpaint' | 'image.remove_object'`
   - `normalizedPrompt`: zoptymalizowany opis wizualny (np. przetłumaczony na precyzyjny opis sceny z zachowaniem intencji użytkownika),
   - `qualityIntent`: `'fast_draft' | 'balanced' | 'high_detail'` (bez nazw modeli ani parametrów samplera),
   - `preserveIdentity`: `boolean`,
   - `needsClarification`: `boolean` + `clarificationQuestion` (tylko gdy polecenie jest sprzeczne, np. prośba o usunięcie nieistniejącego elementu bez zaznaczenia ani wskazania).
3. **Andy AI Engine (`Capability Router`)** deterministycznie przekłada `capability` i `qualityIntent` na właściwy model zainstalowany na komputerze użytkownika (np. `image.remove_object` -> `LaMa`, `image.inpaint` -> `FLUX.2-klein-4B-Q4` lub `SDXL-Inpaint`, w zależności od wyniku benchmarku Windows).
