# LUMINA-AI-PROVIDERS-01 — Raport z testów i weryfikacji

Data ostatniej weryfikacji: 2026-12-13  
Uwaga metodologiczna: poniższy raport ściśle rozdziela testy automatyczne/mockowane (wykonane i potwierdzone kodem wyjścia `0`) od rzeczywistych testów konta ChatGPT użytkownika i rzeczywistego GPU Windows.

## 1. Zestawienie statusów wdrożeniowych

| Kategoria | Status | Zakres i uwagi |
|---|---|---|
| `MOCK PASS` | **PASS (12/12 w `npm run test:providers`)** | Lokalny serwer mock OpenAI OAuth PKCE + dynamiczne `client_id` (`oaiapp_...`) + `/v1/models` + strumieniowy `/v1/responses` SSE (`store: false`, `stream: true`), mock Gemini planner (`@google/genai` override), pełny `CreativePlanService` + `CreativePlanExecutor` + Undo/Redo + testy bezpieczeństwa/prywatności/429/anulowania. |
| `BROWSER INTEGRATION PASS` | **PASS** (`lint`: 0 błędów TS, `test:providers`: 12/12, `test:creative`: 9/9, `test:creative:react`: 12/12, `test:andy`: 20/20 + 12/12 + 9/9 + FIX-04 + LUMINA-ANDY-02, `test:mcp`: 10/10) | End-to-end w środowisku Node/headless React + rzeczywisty serwer Express + middleware UI `X-Lumina-UI` + kontrakty transakcji Creative Agent, MCP oraz Undo/Redo. Wykryta i naprawiona usterka: w `server/aiProviderRoutes.ts` nasłuch `req.on('close')` zamieniono na `res.on('close', () => { if (!res.writableFinished) ac.abort(); })`, aby zakończenie odczytu body żądania nie przerywało przedwcześnie żądań do ChatGPT/Gemini. |
| `WINDOWS BUILD PASS` | **PASS** (`npm run build:desktop` + `npm run verify:mcp-bundle`) | Kompilacja `vite build` (1815 modułów), `esbuild` dla `dist-electron/server.mjs` (209.2 KB) i `dist-electron/lumina-mcp-server.mjs` (3.1 MB) oraz walidacja paczki MCP (8 narzędzi). Pakowanie instalatora `.exe` na Windows (`electron-builder`) pozostaje do uruchomienia na docelowym hoście Windows. |
| `REAL CHATGPT AUTH` | **NOT TESTED YET** | Wymaga ręcznego logowania użytkownika przez oficjalne `auth.openai.com` w przeglądarce systemowej na komputerze Windows. |
| `REAL CHATGPT PLAN USAGE` | **NOT TESTED YET** | Wymaga potwierdzenia rzeczywistego limitu planu ChatGPT i odpowiedzi z `api.openai.com/v1/models` oraz `/v1/responses` na żywym koncie. |
| `REAL CREATIVE EXECUTION` | **NOT TESTED YET** *(w `test:providers` zweryfikowane na odpowiedzi z mock SSE ChatGPT)* | Rzeczywiste wykonanie planu z żywej odpowiedzi ChatGPT w oknie Electron na Windows z BiRefNet ONNX wymaga testu akceptacyjnego użytkownika. |

## 2. Scenariusze testowe `scripts/test-ai-providers.ts` (Zadanie 10)

1. **Test 1 — ChatGPT SIWC auth PKCE + dynamiczna rejestracja**: weryfikacja generacji PKCE `S256`, `ext_agent_host_id`, tymczasowego callbacku `127.0.0.1`, wydania `oaiapp_...` (bez zapisywania `dynamic_agent_client` jako ID końcowego) i odświeżania `refresh_token`.
2. **Test 2 — Weryfikacja zakresu `chatgpt.tokens.use.direct`**: blokada inferencji HTTP 403 przy braku wymaganego zakresu.
3. **Test 3 — Pobieranie modeli `/v1/models`**: normalizacja i wybór modelu z oficjalnego endpointu.
4. **Test 4 — Brak wycieku tokenów do UI/HTTP/pliku jawnego**: potwierdzenie, że `/api/providers/status` nie zawiera `accessToken`/`refreshToken`, a plik `siwc-auth.json` przechowuje tokeny wyłącznie w postaci zaszyfrowanej (`AES-256-GCM` / `safeStorage`).
5. **Test 5 — Planowanie wieloetapowe SSE (`store: false`, `stream: true`) + Zod + wykonanie planu**: wykonanie polecenia „Zamień tło na niebieskie i dopasuj oświetlenie postaci”, podgląd, zatwierdzenie (`commitPreview`), Undo oraz Redo.
6. **Test 6 — Brak zgody na auto-przełączanie dostawcy**: po zalogowaniu ChatGPT `switchSuggestionPending=true`, ale `activeProvider` nie zmienia się bez akcji użytkownika.
7. **Test 7 — Polityka zero kosztów i HTTP 429 / wyczerpanie kwoty**: weryfikacja braku automatycznego fallbacku na inny model lub płatne API oraz zwrócenia `CHATGPT_QUOTA_EXHAUSTED`.
8. **Test 8 — Prywatność fotografii**: domyślne wysyłanie wyłącznie histogramu/metadanych (`image_attached=false`), blokada HTTP 403 przy próbie przesłania podglądu bez zgody oraz poprawne dołączenie po wyraźnej zgodzie.
9. **Test 9 — Gemini Free Tier planner (mock + brak klucza)**: działanie adaptera planowania z `gemini-3.5-flash-lite` oraz brak auto-fallbacku przy braku `GEMINI_API_KEY`.
10. **Test 10 — Zachowanie offline Andy AI Engine (Qwen)**: wybór `andy-local` i trasy deterministycznej działa lokalnie bez sieci.
11. **Test 11 — Anulowanie żądania (`AbortController` / `cancelPlanRequest`)**: przerwanie aktywnego strumienia SSE bez modyfikacji stanu projektu.
12. **Test 12 — Rozdzielone pomiary czasów**: weryfikacja obecności i rozdzielenia `contextBuildMs`, `inferenceMs`, `planValidationMs`, `planExecutionMs`, `totalMs`.
