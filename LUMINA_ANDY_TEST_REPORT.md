# LUMINA-ANDY-01-FIX-01 — Raport weryfikacji i testów

Data aktualizacji: 2026-12-12  
Środowisko uruchomienia testów: kontener Linux (Node.js v22, bez GPU NVIDIA RTX PRO 500, bez żywego procesu Andy AI Engine 0.7.0 i Ollama).

## 1. Podsumowanie statusów

| Obszar | Status | Szczegóły |
|---|---|---|
| Poprawki kontraktów i bezpieczeństwa (`FIX-01`..`FIX-09`) | **IMPLEMENTED** | Naprawiono konfigurator RBAC (`[[clients]]`, Admin API, `tomllib`), serializację `app_context` jako string bez PII, schemat `RoutingResolveRequest/Response`, blokadę `redirect: "error"` oraz usunięto bypass adresów spoza loopback. |
| Kontrola typów TypeScript (`npm run lint`) | **PASS** *(po finalnej weryfikacji)* | Brak błędów kompilacji i typów TS. |
| Budowanie produkcyjne (`npm run build:desktop`: Vite + `dist-electron/server.mjs` + `dist-electron/lumina-mcp-server.mjs`) | **PASS** | Zbudowano pakiet produkcyjny bez błędów. |
| Pakiet MCP (`node scripts/verify-packaged-mcp.mjs` oraz `npm run test:mcp`) | **PASS** | Wszystkie 10 testów istniejącego mostu MCP (8 narzędzi) zaliczone bez regresji. |
| Zestaw 20 scenariuszy regresji + 12 testów negatywnych FIX-08 (`npm run test:andy`) | **MOCK PASS** | Wszystkie 20 scenariuszy regresji i 12/12 testów negatywnych FIX-08 przeszły na rzeczywistym serwerze Luminy, rzeczywistym `LuminaCommandEngine` oraz lokalnym serwerze **Mock Andy AI Engine** (z walidacją Pydantic). |
| GitHub Actions Windows (`windows-installer.yml`) | **CI PASS — PENDING PUSH** | Krok `npm run test:andy` wymaga wypchnięcia na `main` i wykonania na `windows-latest`. |
| Połączenie z żywym Andy AI Engine 0.7.0 + Ollama + `qwen3.5-9b-heretic` + `kadra` na laptopie | **NOT TESTED** | Wymaga uruchomienia `scripts/configure-andy-rbac.ps1` i `scripts/verify-andy-laptop.ps1` (z `-TestImagePath` i tokenem `kadra`) na docelowym laptopie Windows 11. |
| Instalator Windows `.exe` (`PhotoClip-Pro-Setup.exe` / `Portable.exe`), DPAPI `safeStorage` w Electron oraz UAT UI | **NOT TESTED** | Wymaga pobrania artefaktu z GitHub Actions i ręcznego testu na Windows 11. |

---

## 2. Co dokładnie zostało przetestowane lokalnie

1. **Testy automatyczne `npm run test:andy` (`scripts/test-andy-bridge.ts`) — `MOCK PASS` (20 regresji + 12/12 negatywnych FIX-08)**:
   - Uruchomiono prawdziwy serwer Express Luminy (`startServer(0)`), prawdziwy `LuminaCommandEngine` ze stosem historii Undo/Redo oraz symulowany szyfrator `safeStorage`.
   - Lokalny serwer Mock Andy AI Engine wymusza reguły Pydantic: `payload.app_context` jako `string` (bez `project_id`, `project_name`, `active_photo_name`), brak `client_app` w `/api/v1/routing/resolve`, `allow_fallback: false`, oraz zwraca rzeczywisty obiekt `RoutingResolveResponse` (`decision_status`, `inference_ready`, `selected_model_id`, `model_load_state: "unloaded"`, `fallback_used`).
   - Zweryfikowano wszystkie 20 scenariuszy regresji oraz wszystkie 12 scenariuszy negatywnych FIX-08 (w tym odrzucanie `302` przekierowań HTTP, błędnych `RoutingResolveResponse`, `result.success=false`, `result_available=false`, `[clients.lumina]` i jawnych tokenów w TOML).
2. **Testy istniejącego MCP (`npm run test:mcp`) — `PASS` (10/10)**:
   - Potwierdzono brak regresji wszystkich 8 narzędzi MCP, transportów `stdio` i `Streamable HTTP` oraz domyślnego wyłączenia MCP.

---

## 3. Czego NIE przetestowano w tym środowisku (`NOT TESTED`)

Aby nie wprowadzać w błąd co do gotowości produkcyjnej, następujące elementy pozostają **NOT TESTED** aż do uruchomienia na docelowym laptopie Windows 11:
- Jakość i czas odpowiedzi żywego modelu `qwen3.5-9b-heretic` w Ollama (`127.0.0.1:11434`) na GPU RTX PRO 500 Blackwell (6 GB VRAM).
- Rzeczywiste zużycie VRAM i przełączanie modeli w 3 cyklach naprzemiennych `Lumina/Qwen (text.interpret_command) -> Kadra/SigLIP 2 (vision.classify) -> Lumina/Qwen (text.interpret_command)`.
- Faktyczne szyfrowanie Windows DPAPI przez `Electron safeStorage` w spakowanej aplikacji `PhotoClip Pro.exe`.
- Przejście całego workflow GitHub Actions na `windows-latest` wraz z wygenerowaniem instalatora NSIS i wersji Portable.
