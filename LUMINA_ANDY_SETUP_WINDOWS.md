# LUMINA-ANDY-01 — Instrukcja konfiguracji i uruchomienia na Windows 11

## 1. Wymagania wstępne na laptopie docelowym
- Windows 11 x64, NVIDIA RTX PRO 500 Blackwell (6 GB VRAM), 32 GB RAM.
- Zewnętrzna usługa **Ollama** działająca na `http://127.0.0.1:11434` z modelem `qwen3.5-9b-heretic` (zarządzana niezależnie od Luminy).
- Lokalny **Andy AI Engine 0.7.0** działający na `http://127.0.0.1:8765`.
- Zainstalowana aplikacja **PhotoClip Pro (Lumina)** z artefaktu GitHub Actions (`PhotoClip-Pro-Setup-1.0.0.exe` lub `PhotoClip-Pro-1.0.0-Portable.exe`).

> **Ważne**: Nie nadpisuj lokalnej instalacji Andy AI Engine wersją z GitHuba i nie modyfikuj wpisu `kadra` w `D:\AndyAI\Config\clients.toml`.

---

## 2. Rejestracja klienta RBAC `lumina` w Andy AI Engine

Skrypt `scripts/configure-andy-rbac.ps1` jest zgodny z rzeczywistym schematem klientów Andy AI Engine 0.7.0 (`[[clients]]`, `client_id = "lumina"`, bez `[clients.lumina]` i bez jawnego pola `token` lub `raw_token`).

### Wariant preferowany: oficjalne Admin API Engine
Skrypt łączy się z `/api/v1/admin/clients` przy użyciu jednorazowego tokenu administratora podanego interaktywnie z ukrytym wejściem (`Read-Host -AsSecureString`, token nie jest nigdzie zapisywany ani przekazywany do Luminy):
1. Sprawdza istniejących klientów (`GET /api/v1/admin/clients`). Jeśli `lumina` już istnieje i ma zgodne uprawnienia, **nie tworzy duplikatu** ani **nie rotuje działającego tokenu** (rotacja przez `/rotate` wyłącznie z jawnie podaną flagą `-RotateExisting`).
2. Jeśli klient nie istnieje, tworzy go (`POST /api/v1/admin/clients`) z dokładnym profilem:
   - `client_id = "lumina"`, `role = "client_app"`, `allowed_capabilities = ["text.interpret_command"]`
   - `max_active_jobs = 1`, `rate_limit_requests = 60`, `rate_limit_window_seconds = 60`, `mcp_allowed = false`
   - `permissions = ["models:read", "capabilities:read", "routing:resolve", "jobs:submit", "jobs:read", "jobs:cancel", "inference:execute"]`
3. Nowo utworzony token trafia wyłącznie do schowka systemowego (`Set-Clipboard`) — **nie jest wypisywany w konsoli**.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\configure-andy-rbac.ps1
```

### Wariant plikowy (`-UseTomlFallback`) dla konfiguracji offline
Jeśli Admin API jest niedostępne i wymagana jest modyfikacja `D:\AndyAI\Config\clients.toml`:
- Skrypt tworzy kopię zapasową `D:\AndyAI\Config\clients.toml.bak.<timestamp>`, parsuje plik wyłącznie przez Python `tomllib`, zachowuje wpis `kadra` i innych klientów bez zmian, odrzuca nieprawidłowe formaty (`[clients.lumina]`, jawny `token`/`raw_token`) oraz zapisuje plik atomowo (`os.replace`) po ponownej weryfikacji parserem TOML.
- Haszowanie tokenu odbywa się mechanizmem `andy_engine.security.manager` (`token_hash` + `token_salt`, sekret przekazywany przez `stdin`, nigdy jako argument procesu) albo przez referencję zmiennej środowiskowej `token_env` (`-UseTokenEnv`).

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\configure-andy-rbac.ps1 -UseTomlFallback
```
Jeśli zmodyfikowano `clients.toml`, uruchom ponownie samą usługę Andy AI Engine zgodnie z jej procedurą (nigdy nie restartuj Ollama ani nie zmieniaj wpisu `kadra`).

---

## 3. Wprowadzenie tokenu w aplikacji PhotoClip Pro (Lumina)

1. Otwórz aplikację **PhotoClip Pro**.
2. W górnym pasku modułów kliknij zakładkę **Andy AI** (ikona bota).
3. Rozwiń sekcję **Autoryzacja i adres Engine**.
4. Potwierdź domyślny adres `http://127.0.0.1:8765` i model `qwen3.5-9b-heretic`.
5. Wklej (`Ctrl+V`) token klienta `lumina` ze schowka i kliknij **Zapisz i sprawdź** (po wklejeniu wyczyść schowek).
   - W wersji desktopowej Windows (Electron) token jest szyfrowany przez **Windows DPAPI (`Electron safeStorage`)** w `%APPDATA%\photoclip-pro\andy-engine-auth.json`.
   - Panel wyświetla oddzielnie **Routing modelu** (`RESOLVED_EXECUTABLE`) oraz **Inferencję** (`Gotowy (na żądanie)` dla `model_load_state: unloaded`, a `Potwierdzona` dopiero po rzeczywistym wykonaniu inferencji).

---

## 4. Weryfikacja na laptopie (skrypt read-only)

Skrypt `scripts/verify-andy-laptop.ps1` weryfikuje `/health`, `/ready`, zewnętrzną Ollamę, `/api/v1/info`, `/api/v1/capabilities`, `POST /api/v1/routing/resolve` (bez `client_app`, `allow_fallback: false`), pełny cykl `POST /api/v1/jobs` (`app_context` jako JSON string, walidacja `result_available=true`, `result.success=true`, `executed=false`, anulowanie własnego zadania przy przekroczeniu czasu):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-andy-laptop.ps1
```

Aby uruchomić również rzeczywisty test **3 cykli naprzemiennych** (`Lumina/Qwen text.interpret_command` -> `Kadra/SigLIP 2 vision.classify` -> `Lumina/Qwen text.interpret_command`), przekaż token `kadra` (np. w zmiennej środowiskowej sesji lub interaktywnie w pamięci) oraz ścieżkę do istniejącego obrazu testowego (`-TestImagePath`). Bez tych dwóch parametrów test przełączania modeli zostaje jawnie oznaczony jako `[NOT TESTED]`:

```powershell
$sec = Read-Host -AsSecureString "Token kadra"
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$env:ANDY_KADRA_TOKEN = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
powershell -ExecutionPolicy Bypass -File .\scripts\verify-andy-laptop.ps1 -TestImagePath "C:\Sciezka\Do\Test.jpg"
Remove-Item Env:ANDY_KADRA_TOKEN -ErrorAction SilentlyContinue
```

---

## 5. Ręczna akceptacja użytkownika w aplikacji (UAT)

1. Wczytaj zdjęcie i zostaw **Lumina AI Bridge (MCP)** wyłączony (domyślnie OFF).
2. Wpisz `Rozjaśnij cienie i lekko ociepl zdjęcie` -> kliknij **Interpretuj**.
3. Sprawdź wyświetloną tabelę **Przed / Po** i kliknij **Zastosuj** -> potwierdź zmianę na zdjęciu, status **Inferencja: Potwierdzona** oraz możliwość cofnięcia 1 krokiem (`Ctrl+Z`).
4. Wpisz `Dodaj lekką ciemną winietę -25` -> potwierdź, że `Po` wynosi `-25` i przyciemnia narożniki zdjęcia.
5. Wyślij polecenie, a w trakcie oczekiwania przesuń ręcznie dowolny suwak po prawej stronie -> potwierdź komunikat **Propozycja nieaktualna** i brak nadpisania ręcznej korekty.
6. Kliknij **Test diagnostyczny /api/v1/inference** -> potwierdź odpowiedź bez żadnych zmian na zdjęciu.
