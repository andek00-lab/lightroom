# LUMINA_MCP_SETUP — Instrukcja uruchomienia i konfiguracji z ChatGPT oraz klientami MCP

Integracja **Lumina AI Bridge (MCP)** działa lokalnie w oparciu o otwarty protokół Model Context Protocol. **Nie wymaga płatnego klucza OpenAI API ani subskrypcji chmurowej po stronie aplikacji PhotoClip Pro.**

---

## Krok 1: Włączenie integracji w PhotoClip Pro

1. Uruchom aplikację **PhotoClip Pro** (wersję desktopową Windows lub lokalny serwer `npm run dev` / `npm start`).
2. Otwórz zdjęcie lub projekt, nad którym chcesz pracować.
3. W lewym panelu przejdź do zakładki **Ustawienia**.
4. W sekcji **Lumina AI Bridge (MCP)**:
   - Włącz główny przełącznik **Lumina AI Bridge (MCP)** (domyślnie jest wyłączony).
   - Kliknij **Zatwierdź bieżący projekt**, aby nadać dostęp wybranemu projektowi (albo potwierdź okno zgody przy pierwszym zapytaniu klienta).
   - Opcjonalnie zaznacz **Zezwalaj na przesyłanie podglądu zdjęcia**, jeśli chcesz, aby asystent AI mógł oglądać pomniejszony podgląd obrazu (`get_image_preview`).
   - Zalecane: pozostaw włączoną opcję **Wymagaj ręcznego potwierdzenia każdej zmiany**, aby każda korekcja z AI wymagała kliknięcia **Zatwierdź** w edytorze.

> Po włączeniu przełącznika aplikacja zapisuje lokalny plik połączenia `mcp-bridge.json` z uprawnieniami wyłącznie dla bieżącego użytkownika i losowym tokenem sesyjnym:
> - **Windows (aplikacja zainstalowana / Electron):** `%APPDATA%\PhotoClip Pro\mcp-bridge.json`
> - **Tryb deweloperski / Node:** `~/.photoclip-pro/mcp-bridge.json`

---

## Krok 2: Przygotowanie pliku wykonywalnego serwera MCP

Jeśli uruchamiasz projekt z kodu źródłowego (przed spakowaniem do `.exe`), zbuduj pakiety serwera komendą:

```bash
npm run build:desktop
```

Powstanie niezależny plik lokalnego serwera MCP:
`dist-electron/lumina-mcp-server.mjs`

W zainstalowanej wersji Windows plik ten znajduje się wewnątrz katalogu aplikacji (lub w `resources\app.asar.unpacked\...` / katalogu źródeł przy pracy z Node.js 22+). Wymagany jest zainstalowany **Node.js 20/22+** w systemie PATH, jeżeli klient MCP uruchamia serwer poleceniem `node`.

---

## Krok 3: Konfiguracja w ChatGPT Desktop / lokalnych klientach MCP (transport `stdio`)

Zalecany transport to lokalny **`stdio`** (uruchamiany na żądanie przez klienta MCP, bez otwierania żadnych portów sieciowych dla klientów).

Przykładowa konfiguracja JSON dla klienta MCP obsługującego lokalne serwery `stdio` (np. ChatGPT Desktop / Claude Desktop / Cursor / Windsurf / dowolny klient MCP):

### Windows (zbudowany plik `.mjs`)
```json
{
  "mcpServers": {
    "lumina-studio-pro": {
      "command": "node",
      "args": [
        "C:\\sciezka\\do\\projektu\\dist-electron\\lumina-mcp-server.mjs"
      ]
    }
  }
}
```

### Linux / macOS / tryb deweloperski (bezpośrednio przez `tsx` lub `node`)
```json
{
  "mcpServers": {
    "lumina-studio-pro": {
      "command": "node",
      "args": [
        "/sciezka/do/projektu/dist-electron/lumina-mcp-server.mjs"
      ]
    }
  }
}
```

*(Alternatywnie podczas rozwoju z kodu źródłowego można uruchamiać `npx tsx mcp/lumina-mcp-server.ts` lub `npm run mcp`.)*

---

## Krok 4: Opcjonalny transport lokalny Streamable HTTP (`127.0.0.1`)

Jeżeli Twój klient MCP (np. konfiguracja deweloperska ChatGPT / lokalny konektor HTTP) wymaga adresu URL zamiast polecenia `stdio`, możesz uruchomić lokalny punkt końcowy HTTP ograniczony **wyłącznie do pętli zwrotnej `127.0.0.1`**:

```bash
npm run mcp:http
```
lub po zbudowaniu:
```bash
node dist-electron/lumina-mcp-server.mjs --http
```

- Domyślny adres lokalny: **`http://127.0.0.1:41741/mcp`**
- Zmiana portu (opcjonalnie): ustaw zmienną środowiskową `LUMINA_MCP_HTTP_PORT`.
- W Ustawieniach aplikacji włącz dodatkowo przełącznik transportu **Streamable HTTP**.
- Serwer nigdy nie nasłuchuje na `0.0.0.0` ani na interfejsach sieciowych LAN/WAN.

---

## Krok 5: Przykładowe polecenia w asystencie AI po połączeniu

Po podłączeniu klienta i włączeniu bridge w **PhotoClip Pro** możesz np. poprosić asystenta:
1. *„Sprawdź aktywny projekt i aktualne ustawienia ekspozycji w Lumina.”* (`get_active_project`, `get_editor_settings`)
2. *„Pobierz histogram oraz podgląd zdjęcia i oceń, czy światła nie są przepalone.”* (`get_histogram`, `get_image_preview`)
3. *„Rozjaśnij lekko zdjęcie o +0.4 EV, przygaś światła o -20 i dodaj +10 kontrastu.”* (`apply_adjustments`)
4. *„Cofnij ostatnią korekcję, bo poprzednia wersja była lepsza.”* (`undo`)

Każda operacja zapisuje wpis w **Rejestrze operacji AI** w zakładce **Ustawienia**, a po zamknięciu klienta MCP historia i stan edytora pozostają nienaruszone.
