# LUMINA-ANDY-01 — Instrukcja konfiguracji i uruchomienia na Windows 11

## 1. Wymagania wstępne na laptopie docelowym
- Windows 11 x64, NVIDIA RTX PRO 500 Blackwell (6 GB VRAM), 32 GB RAM.
- Zewnętrzna usługa **Ollama** działająca na `http://127.0.0.1:11434` z modelem `qwen3.5-9b-heretic` (zarządzana niezależnie od Luminy).
- Lokalny **Andy AI Engine 0.7.0** działający na `http://127.0.0.1:8765`.
- Zainstalowana aplikacja **PhotoClip Pro (Lumina)** z artefaktu GitHub Actions (`PhotoClip-Pro-Setup-1.0.0.exe` lub `PhotoClip-Pro-1.0.0-Portable.exe`).

> **Ważne**: Nie nadpisuj lokalnej instalacji Andy AI Engine wersją z GitHuba i nie modyfikuj wpisu `kadra` w `D:\AndyAI\Config\clients.toml`.

---

## 2. Rejestracja klienta RBAC `lumina` w `D:\AndyAI\Config\clients.toml`

W katalogu repozytorium dostępny jest bezpieczny skrypt pomocniczy `scripts/configure-andy-rbac.ps1`, który:
1. Tworzy kopię zapasową `D:\AndyAI\Config\clients.toml.bak.<timestamp>`.
2. Zachowuje wpis `kadra` i wszystkich pozostałych klientów bez zmian.
3. Dodaje lub aktualizuje **wyłącznie** wpis `[clients.lumina]` bez tworzenia duplikatu:
   - `permissions = ["models:read", "capabilities:read", "routing:resolve", "jobs:submit", "jobs:read", "jobs:cancel", "inference:execute"]`
   - `allowed_capabilities = ["text.interpret_command"]`
   - `max_active_jobs = 1`
4. Generuje nowy token Bearer i wyświetla go jednorazowo w konsoli (nie zapisuje go do repozytorium).

### Uruchomienie w PowerShell:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\configure-andy-rbac.ps1
```
Jeśli Andy AI Engine wymaga przeładowania konfiguracji po zmianie `clients.toml`, uruchom ponownie samą usługę Andy AI Engine zgodnie z jej procedurą (nie restartuj Ollama ani nie zmieniaj konfiguracji `kadra`).

---

## 3. Wprowadzenie tokenu w aplikacji PhotoClip Pro (Lumina)

1. Otwórz aplikację **PhotoClip Pro**.
2. W górnym pasku modułów kliknij zakładkę **Andy AI** (ikona bota).
3. Rozwiń sekcję **Autoryzacja i adres Engine**.
4. Potwierdź domyślny adres `http://127.0.0.1:8765` i model `qwen3.5-9b-heretic`.
5. Wklej wygenerowany token Bearer klienta `lumina` i kliknij **Zapisz i sprawdź**.
   - W wersji desktopowej Windows (Electron) token zostanie zaszyfrowany za pomocą **Windows DPAPI (`Electron safeStorage`)** w `%APPDATA%\photoclip-pro\andy-engine-auth.json`.
   - Status powinien zmienić się na **Gotowy** z potwierdzoną wersją Engine (`0.7.0`) oraz gotowością modelu (`Potwierdzona`).

---

## 4. Weryfikacja na laptopie (skrypt read-only)

Możesz wykonać niezależny test połączenia, opóźnień, VRAM i cykli naprzemiennych `lumina -> kadra -> lumina` bez modyfikacji konfiguracji:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-andy-laptop.ps1
```
Aby uwzględnić także 3 cykle naprzemienne `lumina -> kadra -> lumina`, przekaż token `kadra` z pamięci (bez zapisywania w pliku):
```powershell
$kadraTok = Read-Host -AsSecureString "Token kadra"
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($kadraTok)
$plainKadra = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
powershell -ExecutionPolicy Bypass -File .\scripts\verify-andy-laptop.ps1 -KadraToken $plainKadra
```

---

## 5. Ręczna akceptacja użytkownika w aplikacji (UAT)

1. Wczytaj zdjęcie i zostaw **Lumina AI Bridge (MCP)** wyłączony (domyślnie OFF).
2. Wpisz `Rozjaśnij cienie i lekko ociepl zdjęcie` -> kliknij **Interpretuj**.
3. Sprawdź wyświetloną tabelę **Przed / Po** i kliknij **Zastosuj** -> potwierdź zmianę na zdjęciu oraz możliwość cofnięcia 1 krokiem (`Ctrl+Z`).
4. Wpisz `Dodaj lekką ciemną winietę -25` -> potwierdź, że `Po` wynosi `-25` i przyciemnia narożniki zdjęcia.
5. Wyślij polecenie, a w trakcie oczekiwania przesuń ręcznie dowolny suwak po prawej stronie -> potwierdź komunikat **Propozycja nieaktualna** i brak nadpisania ręcznej korekty.
6. Kliknij **Test diagnostyczny /api/v1/inference** -> potwierdź odpowiedź bez żadnych zmian na zdjęciu.
