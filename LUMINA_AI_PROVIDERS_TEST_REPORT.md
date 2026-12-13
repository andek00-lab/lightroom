# LUMINA-AI-PROVIDERS-01 + FIX-01 + FIX-02 — Raport z testów i weryfikacji

Data ostatniej weryfikacji: 2026-12-13  
Uwaga metodologiczna: poniższy raport ściśle rozdziela testy automatyczne/mockowane (wykonane i potwierdzone kodem wyjścia `0`) od rzeczywistych testów konta ChatGPT użytkownika i rzeczywistego GPU Windows.

## 1. Zestawienie statusów wdrożeniowych

| Kategoria | Status | Zakres i uwagi |
|---|---|---|
| `MOCK PASS` | **PASS (27/27 w `npm run test:providers`)** | Lokalny serwer mock OpenAI OIDC + OAuth PKCE (RSA-2048 JWKS, `client_id` z callbacku), katalog SIWC `models[]` z `slug`/`display_name`/`visibility==="list"`, zachowanie kolejności serwera, brak listy zapasowej przy pustym/błędnym katalogu, migracja nieobsługiwanego zapisanego modelu bez utraty tokenów, `HTTP 400 model_not_found` bez ponawiania na innym modelu, rozdzielenie kategorii błędów (`model`, `auth`, `request_params`, `quota_limit`, `json_parse`, `catalog`, `network_stream`), ścisły payload `/v1/responses` (`store: false`, `stream: true`, bez `text.format`), wymagalność `response.completed`, dwuetapowy test diagnostyczny (`LUMINA_OK` -> plan JSON) z bezpiecznym raportem bez sekretów, mock Gemini planner (`@google/genai`), `CreativePlanService` + `CreativePlanExecutor` + Undo/Redo. |
| `BROWSER INTEGRATION PASS` | **PASS** (`lint`: 0 błędów TS, `test:providers`: 27/27, `test:creative`: 9/9, `test:creative:react`: 12/12, `test:andy`: PASS, `test:mcp`: 10/10) | End-to-end w środowisku Node/headless React + rzeczywisty serwer Express + middleware UI `X-Lumina-UI` + kontrakty transakcji Creative Agent, MCP (`stdio` i lokalne `127.0.0.1` Streamable HTTP) oraz Undo/Redo. |
| `WINDOWS BUILD PASS` | **PASS** (`npm run build:desktop` + `npm run verify:mcp-bundle`) | Kompilacja `vite build`, `esbuild` dla `dist-electron/server.mjs` oraz `dist-electron/lumina-mcp-server.mjs` wraz z weryfikacją paczki MCP (8 narzędzi). Pakowanie instalatora `.exe` na Windows (`electron-builder`) pozostaje do uruchomienia na docelowym hoście Windows. |
| `REAL CHATGPT AUTH` | **PASS (potwierdzone w wcześniejszych testach Windows użytkownika)** | OAuth/OIDC oraz zakres `chatgpt.tokens.use.direct` potwierdzone na Windows; w FIX-02 logika autoryzacji OAuth/OIDC nie została zmieniona i zachowano ważność zapisanych tokenów. |
| `REAL CHATGPT INFERENCE` | **NOT TESTED YET** | Wymaga uruchomienia przez użytkownika na Windows i kliknięcia **„Test połączenia i inferencji ChatGPT”** oraz weryfikacji rzeczywistego katalogu `/v1/models` (`models[]`) i strumienia `/v1/responses` na żywym koncie. |
| `REAL CHATGPT PLAN USAGE` | **NOT TESTED YET** | Wymaga potwierdzenia rzeczywistego zużycia planu ChatGPT i odpowiedzi na żywym koncie (podgląd na `https://chatgpt.com/settings/usage`). |
| `REAL CREATIVE EXECUTION` | **NOT TESTED YET** *(w `test:providers` zweryfikowane na odpowiedzi z mock SSE ChatGPT)* | Rzeczywiste wykonanie planu z żywej odpowiedzi ChatGPT w oknie Electron na Windows z BiRefNet ONNX wymaga testu akceptacyjnego użytkownika. |

## 2. Scenariusze testowe `scripts/test-ai-providers.ts` (27/27 PASS)

1. **Test 1 — Oficjalny przepływ SIWC (callback `client_id`, brak `client_id` w `/token`, OIDC JWKS)**: start z `dynamic_agent_client` i `nonce`, odebranie `client_id=oaiapp_...` w `/auth/callback`, zapis `persistedClientId` przed `/oauth/token`, weryfikacja `id_token` (`RS256` z JWKS, `iss`, `aud`, `nonce`), brak domyślnego `selectedModelId`.
2. **Test 2 — `[FIX-02]` Parsowanie SIWC `models[]`, `visibility === "list"` i kolejności serwera**: użycie `slug` i `display_name`, odrzucenie `visibility: "hide"`, zachowanie kolejności niealfabetycznej bez filtrowania prefiksów, pola możliwości ustawione jako `null`.
3. **Test 3 — Brak wymuszonego przełączenia dostawcy i jawny wybór modelu**: po zalogowaniu `switchSuggestionPending=true`, próba wyboru modelu spoza katalogu (`gpt-5.4-mini`) odrzucona HTTP 400 `SIWC_MODEL_NOT_IN_CATALOG`, akceptacja jawnego wyboru modelu z katalogu.
4. **Test 4 — `[FIX-02]` Pusty i błędny katalog `/v1/models` oraz brak listy zapasowej**: `models: []` / same `visibility: "hide"` -> `SIWC_MODELS_CATALOG_EMPTY`; stary format `{ object: "list", data: [...] }` lub brak `slug` -> `SIWC_MODELS_CATALOG_INVALID`; inferencja zablokowana, brak `gpt-5.4-mini` lub innych sztywnych modeli.
5. **Test 5 — `[FIX-02]` Migracja zapisanego nieobsługiwanego modelu**: zapisany w `siwc-auth.json` stary `selectedModelId: "gpt-5.4-mini"` jest unieważniany (`null`, `migratedInvalidModelId="gpt-5.4-mini"`) z zachowaniem istniejących tokenów OAuth bez ponownego logowania.
6. **Test 6 — Odświeżanie tokenów (`refresh_token`) z weryfikacją `id_token`**: rotacja i ponowna walidacja JWKS.
7. **Test 7 — Brak wycieku sekretów i tokenów w API oraz na dysku**: tokeny wyłącznie zaszyfrowane na dysku (`encryptedPayload`), zero wycieków w `/api/providers/status`.
8. **Test 8 — `[FIX-02]` Dwuetapowa diagnostyka (`LUMINA_OK` -> plan JSON) i bezpieczny raport**: Etap 1 wysyła wyłącznie `['model', 'input', 'store', 'stream']` i potwierdza `response.completed`; Etap 2 wykonuje się dopiero po sukcesie Etapu 1; raport zawiera wyłącznie bezpieczne pola strukturalne (bez tokenów, `clientId`, `sub`, `extAgentHostId` ani promptów).
9. **Test 9 — `[FIX-02]` `HTTP 400 model_not_found` bez automatycznego retry i z kategoryzacją błędu**: błąd klasyfikowany jako `errorCategory: "model"`, `errorCode: "model_not_found"`, Etap 2 pominięty, łączna liczba żądań `/v1/responses` równa `1` (zero automatycznych prób na innym modelu).
10. **Test 10 — `[FIX-02]` Rozróżnienie błędu `request_params` od błędu modelu**: odpowiedź `subscription_sharing_unsupported_capability` mapowana na `errorCategory: "request_params"`.
11. **Test 11 — `[FIX-02]` Wymagalność `response.completed` oraz `response.incomplete`**: zamknięcie strumienia SSE bez `response.completed` zwraca `CHATGPT_STREAM_NO_COMPLETED`; zdarzenie `response.incomplete` zwraca `CHATGPT_RESPONSE_INCOMPLETE`.
12. **Test 12 — `[FIX-02]` Kategoryzacja błędu `json_parse` w Etapie 2 diagnostyki**: gdy Etap 1 (`LUMINA_OK`) przechodzi, a Etap 2 zwraca niepoprawny JSON, błąd jest klasyfikowany jako `errorCategory: "json_parse"`.
13. **Test 13 — Prywatność fotografii i ścisły payload Responses API**: blokada obrazu bez zgody (HTTP 403) oraz weryfikacja kluczy `['input', 'instructions', 'model', 'store', 'stream']` bez roli `system`, `text.format` ani `temperature`.
14. **Test 14 — Wykonanie planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo**.
15. **Test 15 — Wyczerpanie kwoty ChatGPT (HTTP 429) i brak auto-fallbacku** (`errorCategory: "quota_limit"`).
16. **Test 16 — Adapter Gemini (`@google/genai` mock + brak klucza bez fallbacku)**.
17. **Test 17 — Ścieżka deterministyczna, rozdzielone pomiary czasu i blokada `AIProviderRouter` przy niegotowym katalogu/unieważnionym modelu ChatGPT**.
18. **Test 18 — Anulowanie strumienia SSE przez `AbortController`**.
19. **Test 19 — Odrzucenie wymiany kodu z `dynamic_agent_client`**.
20. **Test 20 — Odrzucenie callbacku bez wydanego `client_id`**.
21. **Test 21 — Zachowanie wydanego `client_id` po wygaśnięciu kodu i przy ponownym logowaniu**.
22. **Test 22 — Odrzucenie niepoprawnego `state` OAuth (CSRF)**.
23. **Test 23 — Wymagalność `id_token` oraz odrzucenie niepoprawnego `nonce`**.
24. **Test 24 — Odrzucenie niepoprawnego podpisu JWT i wygasłego `exp`**.
25. **Test 25 — Odrzucenie niepoprawnego `issuer` oraz `audience` w `id_token`**.
26. **Test 26 — Brak zakresu `chatgpt.tokens.use.direct`**.
27. **Test 27 — `parseStrictInterpretJson` oraz wylogowanie (`logout` + `oauth/revoke`)**.

