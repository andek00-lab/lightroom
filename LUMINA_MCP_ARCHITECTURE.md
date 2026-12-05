# LUMINA_MCP_ARCHITECTURE — Architektura Lumina AI Bridge (MCP)

## 1. Przegląd i założenia projektowe

**Lumina AI Bridge (MCP)** to niezależna warstwa integracji aplikacji **PhotoClip Pro / Lumina Studio Pro** z zewnętrznymi asystentami AI obsługującymi otwarty protokół **Model Context Protocol (MCP)** (m.in. ChatGPT Desktop oraz inne kompatybilne klienty lokalne MCP).

Kluczowe założenia:
- **Brak przebudowy silnika graficznego**: istniejący silnik Canvas 2D, maski, warstwy, oświetlenie studyjne i narzędzia retuszu pozostają nietknięte.
- **Samodzielne uruchamianie w Windows bez zewnętrznego Node.js**: lokalny serwer MCP (`lumina-mcp-server.mjs`) jest w pełni samowystarczalnym pakietem zawierającym wszystkie zależności npm i umieszczonym **poza archiwum `app.asar`** (`resources/mcp/lumina-mcp-server.mjs` oraz `resources/app.asar.unpacked/dist-electron/lumina-mcp-server.mjs`). Uruchamia się przy użyciu środowiska wykonawczego dostarczanego z `PhotoClip Pro.exe` (`ELECTRON_RUN_AS_NODE=1`).
- **Zarządzanie z poziomu głównego procesu Electron**: dedykowane kanały IPC w `electron/main.mjs` i `electron/preload.cjs` uruchamiają, zatrzymują, testują (diagnostyka wszystkich 8 narzędzi) i czysto zamykają proces MCP przy wyjściu z aplikacji.
- **Rzeczywisty stan uruchomionej aplikacji**: serwer MCP komunikuje się z aktywnym oknem Electron/React i zwraca bieżący projekt, aktualne suwaki, histogram oraz wyrenderowane płótno.

---

## 2. Schemat przepływu danych

```text
+-----------------------------------+
| Klient MCP (np. ChatGPT Desktop)  |
| lub Diagnostyka / Supervisor IPC  |
+-----------------+-----------------+
                  |  stdio (JSON-RPC) przez PhotoClip Pro.exe (ELECTRON_RUN_AS_NODE=1)
                  |  lub opcjonalnie Streamable HTTP (127.0.0.1:41741/mcp + Bearer)
                  v
+-----------------------------------+
| Samodzielny serwer MCP            |
| resources/mcp/lumina-mcp-server.mjs
| (poza app.asar, 100% zależności)  |
+-----------------+-----------------+
                  |  HTTP POST 127.0.0.1:<port>/api/mcp/bridge/invoke
                  |  Nagłówek: Authorization: Bearer <sekret z mcp-bridge.json>
                  v
+-----------------------------------+
| Wbudowany Bridge Hub              |
| server/mcpBridgeHub.ts            |
| - /api/mcp/bridge/* (loopback+JWT)|
| - /api/mcp/ui/* (Origin+UI Token) |
+-----------------+-----------------+
                  |  SSE (/api/mcp/ui/stream?token=...) -> polecenie
                  |  HTTP POST (/api/mcp/ui/result) <- wynik / błąd
                  v
+-----------------------------------+
| Klient w oknie React / Electron   |
| src/engine/mcpBridgeClient.ts     |
+-----------------+-----------------+
                  |
                  v
+-----------------------------------+
| Lumina Command Engine             |
| src/engine/commandEngine.ts       |
| - walidacja Zod (.strict())       |
| - zgody i zatwierdzenia           |
| - atomowe zmiany + 1 krok Undo    |
| - rejestr operacji AI (Audit Log) |
+-----------------+-----------------+
                  |
                  v
+-----------------------------------+
| Stan edytora Lumina (App.tsx)     |
| Canvas 2D, Histogram, Undo/Redo   |
+-----------------------------------+
```

---

## 3. Warstwy systemu

### A. Kontrakt i schematy (`src/shared/mcpContract.ts`)
- Definiuje dokładnie 8 dozwolonych narzędzi MCP (`MCP_TOOL_NAMES`) oraz typy statusów procesu zarządzanego (`McpManagedServerStatus`), diagnostyki (`McpDiagnosticsResult`) i konfiguracji klienta (`McpClientConfigSnippet`).
- Zawiera ścisłe schematy walidacji Zod (`.strict()`) z granicami parametrów (`ADJUSTMENT_BOUNDS`).

### B. Lumina Command Engine (`src/engine/commandEngine.ts`)
- Niezależna klasa `LuminaCommandEngine` przyjmująca `EditorCommandHost`.
- Zapewnia walidację parametrów, atomowe mutacje tworzące dokładnie 1 krok Undo, anulowanie (`AbortSignal`), raportowanie postępu, ręczne zatwierdzanie przez użytkownika i rejestr audytu operacji AI.

### C. Bridge Hub i ochrona plików (`server/mcpBridgeHub.ts`)
- Plik odkrywania połączenia jest zapisywany w rzeczywistym katalogu `app.getPath('userData')`:
  - **Windows:** `%APPDATA%\photoclip-pro\mcp-bridge.json`
  - **Tryb deweloperski / Node:** `~/.photoclip-pro/mcp-bridge.json`
- Uprawnienia pliku na Windows są wymuszane za pomocą `icacls` (`/inheritance:r /grant:r *<SID>:F` tylko dla bieżącego użytkownika), a na systemach POSIX przez `0600`.
- Wszystkie endpointy `/api/mcp/ui/*` wymagają nagłówka `X-Lumina-UI: 1`, weryfikacji `Origin`/`Host`, pętli zwrotnej w trybie wbudowanym oraz tokenu sesyjnego UI przechowywanego wyłącznie w pamięci (w trybie Electron przekazywanego wyłącznie przez `ipcMain` / `contextBridge`, bez endpointu HTTP `/api/mcp/ui/session`).
- Wyłączenie MCP usuwa plik odkrywania, rotuje sekret, anuluje oczekujące polecenia i zatrzymuje zarządzany proces serwera MCP.

### D. Niezależny serwer MCP i pakowanie (`mcp/lumina-mcp-server.ts`, `electron-builder.yml`)
- `esbuild` pakuje `mcp/lumina-mcp-server.ts` wraz ze wszystkimi zależnościami npm do samowystarczalnego pliku `dist-electron/lumina-mcp-server.mjs`.
- `electron-builder.yml` umieszcza plik poza `app.asar` zarówno w `extraResources` (`resources/mcp/lumina-mcp-server.mjs`), jak i w `asarUnpack` (`resources/app.asar.unpacked/dist-electron/lumina-mcp-server.mjs`).
- Opcjonalny transport `--http` (`127.0.0.1:41741/mcp`) wymusza ruch wyłącznie z `127.0.0.1`, lokalny nagłówek `Origin` oraz uwierzytelnianie `Authorization: Bearer`.

### E. Nadzór IPC w Electron (`electron/main.mjs`, `electron/preload.cjs`)
- Udostępnia bezpieczne kanały IPC z weryfikacją nadawcy (`senderFrame.url`): `mcp:get-ui-token`, `mcp:get-server-status`, `mcp:start-server`, `mcp:stop-server`, `mcp:test-connection`, `mcp:get-client-config` oraz zdarzenie `mcp:status-changed`.
- Uruchamia serwer MCP przy pomocy `process.execPath` z flagą `ELECTRON_RUN_AS_NODE=1` i przekazuje dokładną ścieżkę `PHOTOCLIP_MCP_DISCOVERY_PATH` z `app.getPath('userData')`.
- Przy zamykaniu okna lub aplikacji (`before-quit`, `window-all-closed`, `will-quit`) zamyka proces potomny MCP bez pozostawiania procesów w tle.
