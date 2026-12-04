# PhotoClip Pro — Instalka dla systemu Windows (.exe)

Projekt jest gotowy do spakowania jako natywna aplikacja desktopowa dla systemu Windows (64-bit) w dwóch wariantach:
1. **Klasyczny instalator Windows (`PhotoClip-Pro-1.0.0-x64-Setup.exe`)** — kreator NSIS w języku polskim, wybór katalogu instalacji, skrót na Pulpicie oraz w Menu Start i deinstalator w Panelu sterowania.
2. **Wersja przenośna (`PhotoClip-Pro-1.0.0-x64-Portable.exe`)** — pojedynczy plik `.exe` uruchamiany bez instalacji.

> **Uwaga:** Ponieważ środowisko podglądu działa w kontenerze Linux bez emulatora Wine/NSIS, sam plik `.exe` należy wygenerować bezpośrednio na Windows (jednym kliknięciem) lub przez załączony workflow GitHub Actions na `windows-latest`.

---

## Metoda 1 — Lokalnie na komputerze z Windows (najprościej)

1. Zainstaluj **Node.js 20 LTS lub nowszy** ([nodejs.org](https://nodejs.org/)).
2. Pobierz pliki projektu na komputer z Windows i rozpakuj je.
3. Kliknij dwukrotnie plik **`build-windows.bat`** (lub uruchom w PowerShell: `npm install && npm install --no-save electron@^34.0.0 electron-builder@^25.1.8 && npm run dist:win`).
4. Po zakończeniu w folderze **`release\`** pojawią się gotowe pliki:
   - `PhotoClip-Pro-1.0.0-x64-Setup.exe`
   - `PhotoClip-Pro-1.0.0-x64-Portable.exe`

---

## Metoda 2 — Automatycznie w chmurze (GitHub Actions, bez instalowania czegokolwiek)

1. Wypchnij kod do repozytorium na GitHubie.
2. Wejdź w zakładkę **Actions** → **Buduj instalke Windows (.exe)** → **Run workflow**.
3. Po ~2 minutach pobierz paczkę **`PhotoClip-Pro-Windows-x64`** z sekcji *Artifacts* — zawiera ona oba pliki `.exe`.

---

## Jak działa wersja desktopowa po zainstalowaniu?

- Aplikacja uruchamia wewnętrzny serwer lokalny wyłącznie na adresie **`127.0.0.1`** (bez otwierania portów w sieci lokalnej i bez ostrzeżeń zapory Windows) oraz otwiera natywne okno z obsługą WebGPU / WASM.
- Zapisane projekty (*Ostatnie*), ustawienia i presety są zachowane pomiędzy uruchomieniami w profilu użytkownika Windows (`%APPDATA%\PhotoClip Pro`).
- Pobierane lokalnie modele **BiRefNet Lite** oraz **NAFNet** są bezpiecznie zapisywane w `%APPDATA%\PhotoClip Pro\models-cache` (nie wymagają uprawnień administratora).
- **Opcjonalny moduł „Stwórz z AI”:** jeśli chcesz korzystać z generowania obrazów Gemini w aplikacji desktopowej, utwórz plik `.env` w `%APPDATA%\PhotoClip Pro\.env` (lub obok pliku `.exe`) z wpisem:
  ```env
  GEMINI_API_KEY=twój_klucz_api
  ```
