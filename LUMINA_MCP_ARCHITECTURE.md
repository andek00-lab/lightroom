# LUMINA_MCP_ARCHITECTURE — Architektura Lumina AI Bridge (MCP)

## 1. Przegląd i założenia projektowe

**Lumina AI Bridge (MCP)** to niezależna warstwa integracji aplikacji **PhotoClip Pro / Lumina Studio Pro** z zewnętrznymi asystentami AI obsługującymi otwarty protokół **Model Context Protocol (MCP)** (m.in. ChatGPT Desktop oraz inne kompatybilne klienty lokalne MCP).

Kluczowe założenia:
- **Brak przebudowy silnika graficznego**: istniejący silnik Canvas 2D, maski, warstwy, oświetlenie studyjne i narzędzia retuszu pozostają nietknięte.
- **Wspólny Command Engine**: zarówno wywołania z zewnętrznego klienta MCP, jak i operacje sterowane przez polecenia przechodzą przez wspólną warstwę `LuminaCommandEngine`.
- **Rzeczywisty stan uruchomionej aplikacji**: serwer MCP nie używa żadnych zaślepek projektu ani fałszywej historii — każde zapytanie trafia do aktywnego okna Electron/React i zwraca bieżący projekt, aktualne suwaki, histogram oraz wyrenderowane płótno.
- **Bezpieczeństwo domyślne**: integracja jest domyślnie wyłączona, nie otwiera portów na sieć zewnętrzną (wyłącznie `127.0.0.1`), chroni pliki źródłowe i rejestruje każdą operację w lokalnym rejestrze audytu.

---

## 2. Schemat przepływu danych

```text
+-----------------------------------+
| Klient MCP (np. ChatGPT Desktop)  |
+-----------------+-----------------+
                  |  stdio (JSON-RPC)
                  |  lub opcjonalnie Streamable HTTP (127.0.0.1:41741/mcp)
                  v
+-----------------------------------+
| Lokalny serwer MCP                |
| mcp/lumina-mcp-server.ts          |
| (dist-electron/lumina-mcp-server) |
+-----------------+-----------------+
                  |  HTTP POST 127.0.0.1:<port>/api/mcp/bridge/invoke
                  |  Nagłówek: Authorization: Bearer <losowy-sekret-sesji>
                  v
+-----------------------------------+
| Wbudowany Bridge Hub              |
| server/mcpBridgeHub.ts            |
| (weryfikacja loopback + tokenu)   |
+-----------------+-----------------+
                  |  SSE (/api/mcp/ui/stream) -> polecenie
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
- Definiuje dokładnie 8 dozwolonych narzędzi MCP (`MCP_TOOL_NAMES`).
- Zawiera ścisłe schematy walidacji Zod (`.strict()`) z granicami parametrów (`ADJUSTMENT_BOUNDS`) zgodnymi z edytorem PhotoClip Pro.
- Określa ujednolicone kody błędów (`MCP_DISABLED`, `PROJECT_NOT_APPROVED`, `PREVIEW_CONSENT_REQUIRED`, `USER_REJECTED`, `VALIDATION_ERROR`, `NO_ACTIVE_PROJECT`, `NO_UNDO_AVAILABLE`, `NO_REDO_AVAILABLE`, `CANCELLED`, `BRIDGE_UNAVAILABLE`, `EXECUTION_ERROR`).
- Definiuje bezpieczne ustawienia domyślne (`DEFAULT_MCP_BRIDGE_SETTINGS`):
  - `enabled: false`
  - `approvedProjectIds: []`
  - `allowImagePreview: false`
  - `requireWriteApproval: true`
  - `httpTransportEnabled: false`

### B. Lumina Command Engine (`src/engine/commandEngine.ts`)
- Niezależna klasa `LuminaCommandEngine` przyjmująca interfejs `EditorCommandHost`.
- Obsługuje:
  - **Walidację typowanych danych wejściowych** przed dotknięciem stanu edytora.
  - **Atomowe wykonywanie mutacji** (`applyLightroomAtomic`) — wszystkie suwaki w pojedynczym wywołaniu `apply_adjustments` są stosowane naraz.
  - **Integrację 1:1 z Undo/Redo** — jedna zaakceptowana mutacja tworzy dokładnie jeden wpis na stosie historii (`undoStepCreated: true`), a `undo` / `redo` korzystają z tego samego stosu co skróty Ctrl+Z / Ctrl+Y i przyciski w interfejsie.
  - **Anulowanie (`AbortSignal`) i raportowanie postępu (`onProgress`)** — jeśli klient rozłączy się lub upłynie limit czasu, oczekująca prośba o zatwierdzenie zostaje anulowana bez zmian w projekcie.
  - **Przepływ zatwierdzania przez użytkownika (`requestUserApproval`)** — przed dostępem do nowego projektu, wysłaniem podglądu obrazu lub zapisem zmian (gdy opcje wymagają zgody).
  - **Rejestr operacji AI (`appendAuditEntry`)** — zapisuje czas wykonania, narzędzie, aktora, status (`success`, `rejected`, `error`, `cancelled`) oraz informację o utworzeniu kroku Undo.

### C. Bridge Hub w serwerze lokalnym (`server/mcpBridgeHub.ts`)
- Podpięty do `server.ts` zarówno w trybie deweloperskim, jak i w spakowanej aplikacji desktopowej Electron (`electron/main.mjs`).
- Plik odkrywania połączenia (`mcp-bridge.json`) jest zapisywany z uprawnieniami `0600` (w katalogu `userData` w Electronie lub `~/.photoclip-pro/mcp-bridge.json`) **wyłącznie wtedy**, gdy użytkownik włączy MCP w Ustawieniach.
- Po wyłączeniu MCP, zamknięciu serwera lub restarcie poprzednie pliki odkrywania są automatycznie usuwane, a sesyjny token wygasa.
- Endpointy `/api/mcp/bridge/*` weryfikują jednocześnie adres źródłowy (`127.0.0.1` / `::1`) oraz nagłówek `Authorization: Bearer <token>` z użyciem porównania stałoczasowego.

### D. Niezależny serwer MCP (`mcp/lumina-mcp-server.ts`)
- Zbudowany na oficjalnym SDK `@modelcontextprotocol/sdk` (`McpServer`).
- Domyślnie działa w transporcie **stdio** (`StdioServerTransport`), kierując logi diagnostyczne wyłącznie na `stderr`, aby nie zakłócać strumienia JSON-RPC na `stdout`.
- Opcjonalnie obsługuje tryb **Streamable HTTP** (`--http`) przez `StreamableHTTPServerTransport` i `createMcpExpressApp({ host: '127.0.0.1' })` z ochroną przed nadużyciami nagłówka `Host`.
- Kompilowany jest równolegle z serwerem aplikacji do `dist-electron/lumina-mcp-server.mjs`.

### E. Integracja z React UI (`src/App.tsx`, `src/components/LeftSidebar.tsx`, `src/engine/mcpBridgeClient.ts`)
- W `App.tsx` utrzymywana jest synchroniczna migawka stanu (`runtimeSnapshotRef`), dzięki czemu kolejne wywołania narzędzi (np. `apply_adjustments`, `undo`, `redo`, `get_histogram`) odczytują natychmiastowy stan bez opóźnień kolejkowania renderów Reacta.
- W zakładce **Ustawienia** znajduje się panel **Lumina AI Bridge (MCP)** z przełącznikiem głównym (domyślnie OFF), autoryzacją bieżącego projektu, zgodą na podgląd zdjęcia, wymogiem potwierdzania modyfikacji i podglądem rejestru operacji AI.
- Gdy klient MCP żąda zgody (na projekt, podgląd lub korekcję), w prawym dolnym rogu pojawia się dyskretny komunikat z listą proponowanych zmian oraz przyciskami **Zatwierdź** i **Odrzuć**.

---

## 4. Model bezpieczeństwa i ochrony plików

1. **Domyślna blokada**: po uruchomieniu aplikacji MCP jest wyłączone i żadne narzędzie nie działa do momentu ręcznej aktywacji w Ustawieniach.
2. **Brak dostępu do systemu plików i powłoki**: serwer MCP nie udostępnia żadnych narzędzi zapisu plików, odczytu dysku ani wykonywania poleceń systemowych.
3. **Ochrona plików źródłowych**: operacje MCP modyfikują wyłącznie nieinwazyjne parametry korekcji w aktywnej sesji projektu (w pamięci i historii Undo/Redo), bez nadpisywania plików źródłowych zdjęć na dysku.
4. **Wyłącznie lokalny ruch**: zarówno bridge aplikacji, jak i opcjonalny transport Streamable HTTP wiążą się wyłącznie do interfejsu pętli zwrotnej (`127.0.0.1`).
