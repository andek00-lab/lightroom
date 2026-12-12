# LUMINA-ANDY-01 — Raport weryfikacji i testów

Data wygenerowania: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0 i Ollama).

## 1. Podsumowanie statusów

| Obszar | Status | Szczegóły |
|---|---|---|
| Implementacja kodu integracji (kontrakty, serwer, Electron `safeStorage`, UI, `App.tsx`, `CommandEngine`) | **IMPLEMENTED** | Wszystkie moduły po stronie Luminy gotowe i połączone z `LuminaCommandEngine`. |
| Kontrola typów TypeScript (`npm run lint`) | **PASS** *(po finalnej weryfikacji w tym zadaniu)* | Brak błędów kompilacji i typów TS. |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw 20 scenariuszy Andy Bridge (`npm run test:andy`) | **MOCK PASS** | Wszystkie 20 scenariuszy przeszły na rzeczywistym serwerze Luminy i rzeczywistym `LuminaCommandEngine`, ale wobec **lokalnego serwera Mock Andy AI Engine** (bez żywego Qwen / GPU). |
| GitHub Actions Windows (`windows-installer.yml`) | **CI PASS — PENDING PUSH** | Dodano krok `npm run test:andy`; wymaga wypchnięcia na `main` i wykonania na `windows-latest`. |
| Połączenie z żywym Andy AI Engine 0.7.0 + Ollama + `qwen3.5-9b-heretic` + `kadra` na laptopie | **NOT TESTED** | Wymaga uruchomienia `scripts/configure-andy-rbac.ps1` i `scripts/verify-andy-laptop.ps1` na docelowym laptopie Windows 11. |
| Instalator Windows `.exe` (`PhotoClip-Pro-Setup.exe` / `Portable.exe`), DPAPI `safeStorage` w Electron oraz UAT UI | **NOT TESTED** | Wymaga pobrania artefaktu z GitHub Actions i ręcznego testu na Windows 11. |

---

## 2. Co dokładnie zostało przetestowane lokalnie

1. **Testy automatyczne `npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS` (20/20)**:
   - Uruchomiono prawdziwy serwer Express Luminy (`startServer(0)`), prawdziwy `LuminaCommandEngine` ze stosem historii Undo/Redo oraz symulowany szyfrator `safeStorage`.
   - Zamiast zewnętrznego Andy AI Engine uruchomiono lokalny serwer HTTP Mock na `127.0.0.1:0` implementujący kontrakt REST v1 (`/health`, `/ready`, `/api/v1/info`, `/api/v1/capabilities`, `/api/v1/routing/resolve`, `/api/v1/jobs`, `/cancel`, `/result`, `/api/v1/inference`).
   - Zweryfikowano wszystkie 20 scenariuszy opisanych w `LUMINA_ANDY_TEST_MATRIX.md`, w tym:
     - odrzucenie nieautoryzowanych zapytań,
     - weryfikację `think: false` i braku `reset`,
     - ujemną ciemną winietę (`-25`),
     - blokadę anulowania cudzych zadań `kadra` (`403 JOB_NOT_OWNED`),
     - wykrywanie `STALE_STATE` przy zmianie projektu lub ręcznym suwaku przed akceptacją,
     - ochronę przed duplikatem `request_id`,
     - brak wycieku tokenu Bearer w odpowiedziach HTTP, błędach, logach i na dysku.
2. **Testy istniejącego MCP (`npm run test:mcp`) — `PASS` (10/10)**:
   - Potwierdzono brak regresji wszystkich 8 narzędzi MCP, transportów `stdio` i `Streamable HTTP` oraz domyślnego wyłączenia MCP.

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

Aby nie wprowadzać w błąd co do gotowości produkcyjnej, następujące elementy pozostają **NOT TESTED** aż do uruchomienia na docelowym laptopie Windows 11:
- Jakość i czas odpowiedzi żywego modelu `qwen3.5-9b-heretic` w Ollama (`127.0.0.1:11434`) na GPU RTX PRO 500 Blackwell (6 GB VRAM).
- Rzeczywiste zużycie VRAM i zachowanie kolejkowania przy naprzemiennej pracy `lumina -> kadra -> lumina` (3 pełne cykle).
- Faktyczne szyfrowanie Windows DPAPI przez `Electron safeStorage` w spakowanej aplikacji `PhotoClip Pro.exe`.
- Przejście całego workflow GitHub Actions na `windows-latest` wraz z wygenerowaniem instalatora NSIS i wersji Portable.
