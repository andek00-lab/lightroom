# LUMINA-AI-PROVIDERS-01 + FIX-01 — Raport z testów i weryfikacji

Data ostatniej weryfikacji: 2026-12-13  
Uwaga metodologiczna: poniższy raport ściśle rozdziela testy automatyczne/mockowane (wykonane i potwierdzone kodem wyjścia `0`) od rzeczywistych testów konta ChatGPT użytkownika i rzeczywistego GPU Windows.

## 1. Zestawienie statusów wdrożeniowych

| Kategoria | Status | Zakres i uwagi |
|---|---|---|
| `MOCK PASS` | **PASS (18/18 w `npm run test:providers`)** | Lokalny serwer mock OpenAI OIDC + OAuth PKCE z kluczami **RSA-2048 JWKS (`/.well-known/jwks.json`)** i podpisem **RS256** dla `id_token`, wydawaniem `client_id` (`oaiapp_...`) wyłącznie w query callbacku `/auth/callback` (bez `client_id` w `/oauth/token`), twardą blokadą `dynamic_agent_client` przed `/oauth/token`, pełną weryfikacją `iss`/`aud`/`nonce`/`exp`/`nbf`/`sub` i zakresu `chatgpt.tokens.use.direct`, `/v1/models`, strumieniowym `/v1/responses` SSE (`store: false`, `stream: true`), mock Gemini planner (`@google/genai`), `CreativePlanService` + `CreativePlanExecutor` + Undo/Redo + testy 429/anulowania/prywatności. |
| `BROWSER INTEGRATION PASS` | **PASS** (`lint`: 0 błędów TS, `test:providers`: 18/18, `test:creative`: 9/9, `test:creative:react`: 12/12, `test:andy`: PASS, `test:mcp`: 10/10) | End-to-end w środowisku Node/headless React + rzeczywisty serwer Express + middleware UI `X-Lumina-UI` + kontrakty transakcji Creative Agent, MCP (`stdio` i lokalne `127.0.0.1` Streamable HTTP) oraz Undo/Redo. Sprawdzono również brak wycieków kluczy/tokenów do `localStorage` i logów. |
| `WINDOWS BUILD PASS` | **PASS** (`npm run build:desktop` + `npm run verify:mcp-bundle`) | Kompilacja `vite build` (1815 modułów), `esbuild` dla `dist-electron/server.mjs` (222.1 KB) i `dist-electron/lumina-mcp-server.mjs` (3.1 MB) oraz walidacja paczki MCP (8 narzędzi). Pakowanie instalatora `.exe` na Windows (`electron-builder`) pozostaje do uruchomienia na docelowym hoście Windows. |
| `REAL CHATGPT AUTH` | **NOT TESTED YET** | Wymaga ręcznego logowania użytkownika przez oficjalne `auth.openai.com` w przeglądarce systemowej na komputerze Windows (weryfikacja rzeczywistego callbacku `client_id` i `id_token` z OpenAI JWKS). |
| `REAL CHATGPT PLAN USAGE` | **NOT TESTED YET** | Wymaga potwierdzenia rzeczywistego zużycia planu ChatGPT i odpowiedzi z `api.openai.com/v1/models` oraz `/v1/responses` na żywym koncie (oraz ewentualnego podglądu na `https://chatgpt.com/settings/usage`). |
| `REAL CREATIVE EXECUTION` | **NOT TESTED YET** *(w `test:providers` zweryfikowane na odpowiedzi z mock SSE ChatGPT)* | Rzeczywiste wykonanie planu z żywej odpowiedzi ChatGPT w oknie Electron na Windows z BiRefNet ONNX wymaga testu akceptacyjnego użytkownika. |

## 2. Scenariusze testowe `scripts/test-ai-providers.ts` (18/18 PASS)

1. **Test 1 — Oficjalny przepływ SIWC (callback `client_id`, brak `client_id` w `/token`, OIDC JWKS)**: start z `dynamic_agent_client` i `nonce`, odebranie `client_id=oaiapp_...` w `/auth/callback`, zapis `persistedClientId` **przed** `/oauth/token`, odpowiedź `/oauth/token` bez pola `client_id` oraz kryptograficzna weryfikacja `id_token` (`RS256` z JWKS, `iss`, `aud`, `nonce`).
2. **Test 2 — Brak wymuszonego przełączenia dostawcy bez zgody użytkownika**: po zalogowaniu ChatGPT `switchSuggestionPending=true`, ale `activeProvider` nie zmienia się bez akcji użytkownika.
3. **Test 3 — Pobieranie modeli przez `GET /v1/models`**: normalizacja i wybór modelu z oficjalnego endpointu.
4. **Test 4 — Odświeżanie tokenów (`refresh_token`) z weryfikacją `id_token`**: odnowienie `access_token` z użyciem zapisanego `oaiapp_...` i weryfikacją zwróconego `id_token` oraz zapisu nowego `oidcVerified`.
5. **Test 5 — Brak wycieku sekretów i tokenów w API oraz na dysku**: potwierdzenie, że `/api/providers/status` nie zawiera `accessToken`/`refreshToken`, a plik `siwc-auth.json` przechowuje tokeny wyłącznie w postaci zaszyfrowanej (`AES-256-GCM` / `safeStorage`).
6. **Test 6 — Prywatności fotografii i blokada obrazu bez zgody**: domyślne wysyłanie wyłącznie histogramu/metadanych (`image_attached=false`), blokada HTTP 403 przy próbie przesłania podglądu bez zgody oraz poprawne dołączenie po wyraźnej zgodzie.
7. **Test 7 — Wykonanie planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo**: wykonanie polecenia „Zamień tło na niebieskie i dopasuj oświetlenie postaci”, podgląd, zatwierdzenie (`commitPreview`), Undo oraz Redo.
8. **Test 8 — Wyczerpanie kwoty ChatGPT (HTTP 429) i brak auto-fallbacku**: zwrócenie `CHATGPT_QUOTA_EXHAUSTED` bez automatycznego przełączenia na inny model lub płatne API.
9. **Test 9 — Adapter Gemini (`@google/genai` mock + brak klucza bez fallbacku)**: poprawne planowanie w trybie mock i brak auto-fallbacku przy braku `GEMINI_API_KEY`.
10. **Test 10 — Ścieżka deterministyczna i rozdzielone pomiary czasu**: weryfikacja `contextBuildMs`, `inferenceMs`, `planValidationMs`, `planExecutionMs`, `totalMs` oraz działania offline `andy-local`.
11. **Test 11 — Anulowanie strumienia SSE przez `AbortController`**: przerwanie aktywnego strumienia SSE bez modyfikacji stanu projektu.
12. **Test 12 — Odrzucenie wymiany kodu z `dynamic_agent_client`**: zarówno callback z `client_id=dynamic_agent_client` / brakiem `client_id` (HTTP 400), jak i bezpośrednie wywołanie `exchangeAuthorizationCode` z `dynamic_agent_client` są blokowane przed jakimkolwiek żądaniem sieciowym do `/oauth/token`.
13. **Test 13 — Zachowanie wydanego `client_id` po wygaśnięciu kodu i przy ponownym logowaniu**: wydany w callbacku `oaiapp_...` pozostaje trwale zapisany nawet wtedy, gdy `/oauth/token` odrzuci wygasły `code`, a kolejne logowanie używa od razu zapisanego `oaiapp_...`.
14. **Test 14 — Odrzucenie niepoprawnego `state` OAuth (CSRF)**: niezgodny `state` w callbacku zwraca HTTP 400 i nie zapisuje stanu ani `client_id`.
15. **Test 15 — Wymagalność `id_token` oraz odrzucenie niepoprawnego `nonce`**: brak `id_token` w `/oauth/token` lub niezgodny `nonce` w `id_token` odrzucają logowanie i nie aktywują sesji (`oidcVerified: false`).
16. **Test 16 — Odrzucenie niepoprawnego podpisu JWT i wygasłego `exp`**: sfałszowany podpis RSA lub wygasły token `id_token` zostają odrzucone podczas weryfikacji JWKS.
17. **Test 17 — Odrzucenie niepoprawnego `issuer` oraz `audience` w `id_token`**: niezgodne `iss` lub `aud !== oaiapp_...` skutkują odrzuceniem sesji.
18. **Test 18 — Brak zakresu `chatgpt.tokens.use.direct`, `parseStrictInterpretJson` i wylogowanie**: blokada HTTP 403 przy braku wymaganego zakresu, bezpieczny parser JSON oraz wylogowanie zachowujące `extAgentHostId` i zapisany `persistedClientId` przy jednoczesnym wyczyszczeniu tokenów i wysłaniu `oauth/revoke`.

