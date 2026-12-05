# LUMINA_MCP_SETUP — Instrukcja uruchomienia i konfiguracji z ChatGPT oraz klientami MCP

Integracja **Lumina AI Bridge (MCP)** działa w pełni lokalnie w oparciu o otwarty protokół Model Context Protocol. **W zainstalowanej aplikacji Windows (`Setup.exe` lub `Portable.exe`) nie wymaga instalowania zewnętrznego środowiska Node.js ani płatnego klucza OpenAI API.**

---

## Krok 1: Włączenie i uruchomienie MCP w PhotoClip Pro

1. Uruchom aplikację **PhotoClip Pro**.
2. Otwórz zdjęcie lub projekt, nad którym chcesz pracować.
3. W lewym panelu przejdź do zakładki **Ustawienia** → sekcja **Lumina AI Bridge (MCP)**.
4. Włącz główny przełącznik **Włącz lokalny serwer MCP** (domyślnie jest wyłączony).
5. Kliknij **Zatwierdź bieżący projekt dla MCP** (lub potwierdź prośbę o dostęp przy pierwszym zapytaniu klienta).
6. W sekcji sterowania serwerem:
   - Kliknij **Uruchom serwer MCP**, aby uruchomić proces serwera przy użyciu wbudowanego środowiska Electron (bez zewnętrznego Node.js).
   - Kliknij **Testuj połączenie MCP**, aby automatycznie zweryfikować obecność pliku poza `app.asar`, ochronę ACL pliku odkrywania oraz listę wszystkich **8 narzędzi MCP**.
   - Kliknij **Zatrzymaj serwer MCP**, aby zakończyć proces (wyłączenie głównego przełącznika MCP lub zamknięcie aplikacji również automatycznie zatrzymuje serwer i usuwa plik odkrywania).

> **Rzeczywista lokalizacja pliku odkrywania połączenia (`app.getPath('userData')`):**
> - **Windows (`Setup.exe` / `Portable.exe`):** `%APPDATA%\photoclip-pro\mcp-bridge.json`
> - **Tryb deweloperski / Node (Linux/macOS):** `~/.photoclip-pro/mcp-bridge.json`
>
> Plik ten jest tworzony wyłącznie po włączeniu MCP, ma uprawnienia ograniczone tylko do bieżącego użytkownika (Windows `icacls` / POSIX `0600`) i jest automatycznie usuwany po wyłączeniu MCP lub zamknięciu aplikacji.

---

## Krok 2: Kopiowanie gotowej konfiguracji klienta MCP (ChatGPT Desktop / Claude / Cursor)

W panelu **Ustawienia → Lumina AI Bridge (MCP)** kliknij przycisk **Kopiuj konfigurację klienta MCP**.

Wygenerowana konfiguracja:
- wskazuje bezpośrednio na plik wykonywalny `PhotoClip Pro.exe` z `ELECTRON_RUN_AS_NODE=1`,
- uruchamia samodzielny plik serwera poza archiwum `app.asar` (`resources\mcp\lumina-mcp-server.mjs`),
- przekazuje rzeczywistą ścieżkę `PHOTOCLIP_MCP_DISCOVERY_PATH` (`%APPDATA%\photoclip-pro\mcp-bridge.json`),
- **nie zawiera w sobie tokenu sesyjnego** (token pozostaje wyłącznie w pliku chronionym uprawnieniami użytkownika).

### Przykładowa konfiguracja Windows (`stdio`, zalecana — bez zewnętrznego Node.js)
```json
{
  "mcpServers": {
    "lumina-studio-pro": {
      "command": "C:\\Users\\TWOJ_UZYTKOWNIK\\AppData\\Local\\Programs\\PhotoClip Pro\\PhotoClip Pro.exe",
      "args": [
        "C:\\Users\\TWOJ_UZYTKOWNIK\\AppData\\Local\\Programs\\PhotoClip Pro\\resources\\mcp\\lumina-mcp-server.mjs"
      ],
      "env": {
        "ELECTRON_RUN_AS_NODE": "1",
        "PHOTOCLIP_MCP_DISCOVERY_PATH": "C:\\Users\\TWOJ_UZYTKOWNIK\\AppData\\Roaming\\photoclip-pro\\mcp-bridge.json"
      }
    }
  }
}
```

### Tryb deweloperski ze źródeł (z użyciem Node.js)
```json
{
  "mcpServers": {
    "lumina-studio-pro": {
      "command": "node",
      "args": [
        "/sciezka/do/projektu/dist-electron/lumina-mcp-server.mjs"
      ],
      "env": {
        "PHOTOCLIP_MCP_DISCOVERY_PATH": "/sciezka/do/userData/mcp-bridge.json"
      }
    }
  }
}
```

---

## Krok 3: Opcjonalny transport lokalny Streamable HTTP (`127.0.0.1`)

Jeżeli klient wymaga połączenia przez lokalny adres HTTP zamiast `stdio`:
1. W sekcji **Transport MCP** wybierz **HTTP lokalny** i kliknij **Uruchom serwer MCP** (w trybie CLI: `LUMINA_MCP_HTTP_TOKEN=<sekret> node dist-electron/lumina-mcp-server.mjs --http`).
2. Lokalny punkt końcowy nasłuchuje **wyłącznie na `http://127.0.0.1:41741/mcp`**.
3. Każde żądanie HTTP jest chronione weryfikacją adresu źródłowego (`127.0.0.1`), lokalnego nagłówka `Origin` oraz nagłówkiem `Authorization: Bearer <token>`. Token sesyjny nie jest ujawniany w logach ani kopiowanej konfiguracji UI.

---

## Krok 4: Przykładowe polecenia w asystencie AI

Po podłączeniu klienta i włączeniu bridge w **PhotoClip Pro**:
1. *„Sprawdź aktywny projekt i aktualne ustawienia ekspozycji w Lumina.”* (`get_active_project`, `get_editor_settings`)
2. *„Pobierz histogram oraz podgląd zdjęcia i oceń ekspozycję.”* (`get_histogram`, `get_image_preview`)
3. *„Rozjaśnij lekko zdjęcie o +0.4 EV i zmniejsz światła o -20.”* (`apply_adjustments`)
4. *„Cofnij ostatnią korekcję.”* (`undo`)
