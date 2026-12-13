# LUMINA-AI-PROVIDERS-01 — Architektura Wielomodelowa i Sign in with ChatGPT

## 1. Cel i zasady nadrzędne

Moduł **Centrum AI** w aplikacji **Lumina / PhotoClip Pro** wprowadza wspólną, rozszerzalną warstwę dostawców planowania AI obsługującą trzech równorzędnych dostawców nad tym samym kontraktem planu wykonawczego i silnikiem edycji:

1. **ChatGPT (`chatgpt`)** — preferowany model kreatywny w chmurze przez oficjalny protokół **Sign in with ChatGPT (SIWC)** i abonament ChatGPT użytkownika.
2. **Gemini (`gemini`)** — przygotowany adapter planowania chmurowego przez `@google/genai` i zmienną serwerową `GEMINI_API_KEY` (Free Tier, domyślnie `gemini-3.5-flash-lite`; pełne wdrożenie w etapie `LUMINA-AI-PROVIDERS-02`). Niezależny od generatora **Stwórz z AI** (`gemini-nano-banana-2.1`).
3. **Andy AI Engine (`andy-local`)** — w pełni lokalny i offline asystent oparty o **Qwen** i RBAC klienta `lumina` (`127.0.0.1:8765`), zachowany bez regresji.

Żaden dostawca AI nie mutuje bezpośrednio stanu React, warstw ani historii Undo. Każdy model zwraca ustrukturyzowany JSON (`executed: false`) zgodny ze schematem `AndyInterpretOutputSchema` (proste korekcje suwaków / historia) albo `OpenCloudPlannerEnvelopeSchema` z dynamicznym polem `creative_plan` (`OpenCreativePlanDraftSchema`) dla złożonych kompozycji Creative Studio w **jednym** wywołaniu AI (`parseStrictPlannerResponse`). Wynik przechodzi ścisłą walidację Zod i kontrolę DAG w `CreativePlanService`, a następnie jest wykonywany w trybie roboczym przez `LuminaCommandEngine` lub `CreativePlanExecutor` (`useCreativeTransactionController`).

---

## 2. Warstwa abstrakcji dostawców

| Element | Rola | Plik |
|---|---|---|
| Wspólny kontrakt | Typy dostawców, możliwości (`AIProviderCapabilities`), stany autoryzacji/kwot, zgody prywatności, parsery `parseStrictInterpretJson` i `parseStrictPlannerResponse` oraz otwarty prompt katalogu Creative Studio (`buildCloudPlannerSystemInstruction` / `buildCloudPlannerUserPrompt`) | `src/shared/aiProviderContract.ts` |
| Rejestr i Router | `AIProvider`, `AIProviderRegistry`, `AIProviderRouter` (respektuje `routePhotographyTask`, kieruje otwarte polecenia do aktywnego planera, blokuje auto-fallback) | `src/engine/aiProviderRegistry.ts` |
| Adaptery frontendowe | `ChatGPTSubscriptionProvider`, `GeminiProvider`, `AndyLocalProvider`, `AIProviderClient` (przekazują `creativePlan` i `output`) | `src/engine/providers/*` |
| Serwis planowania | `CreativePlanService` — orkiestruje routing -> inferencję (1 wywołanie dla chmury) -> walidację Zod + DAG (`validateCreativePlan`) -> budowę planu -> pomiar czasów | `src/engine/creativePlanService.ts` |
| Backend SIWC | `SiwcAuthClient` — OAuth PKCE (`S256`), rejestracja dynamiczna z `client_id` w callbacku, pełna weryfikacja OIDC `id_token` (JWKS, `iss`, `aud`, `nonce`), odświeżanie tokenów, `/v1/models`, SSE `/v1/responses` (parsowanie otwartego planera `creative_plan` + oddzielny `diagnostic-test`) | `server/siwcAuthClient.ts` |
| Backend Gemini | `GeminiPlannerClient` — `@google/genai` po stronie serwera, `User-Agent: aistudio-build`, parser `parseStrictPlannerResponse` | `server/geminiPlannerClient.ts` |
| API Express | `/api/providers/*` chronione przez `mcpHub.uiAuthMiddlewares` (`X-Lumina-UI` + `uiToken`) | `server/aiProviderRoutes.ts` |

---

## 3. Oficjalny protokół Sign in with ChatGPT (SIWC) — FIX-01 Compliance

Lumina implementuje wyłącznie oficjalny standard OpenAI SIWC (`https://auth.openai.com/.well-known/openid-configuration`):

- **Decyzja SDK (`@siwc/local`)**: pakiet `@siwc/local` z repozytorium `openai/sign-in-with-chatgpt-devkit` nie jest opublikowany w publicznym rejestrze npm (`E404 Not Found`), a sam DevKit podlega licencji `Sign-in with ChatGPT DevKit Noncommercial License v1.0`. Zamiast dodawać nieoficjalne lub licencyjnie ograniczone zależności, Lumina utrzymuje lekki, bezdodatkowy klient własny (`server/siwcAuthClient.ts`) wykorzystujący natywny moduł Node `crypto` oraz w pełni zgodny z oficjalnym flow OpenAI.
- **Endpointy oficjalne**:
  - Autoryzacja: `https://auth.openai.com/api/accounts/authorize` (PKCE `S256`, `state`, `nonce`, `redirect_uri=http://127.0.0.1:<port>/auth/callback`, `ext_agent_host_id=urn:uuid:<UUID>`).
  - Wymiana tokenów: `https://auth.openai.com/api/accounts/oauth/token`.
  - JWKS OIDC: `https://auth.openai.com/.well-known/jwks.json` (`RS256`).
  - Odwołanie tokenu (RFC 7009): `https://auth.openai.com/api/accounts/oauth/revoke`.
- **Dynamiczna rejestracja klienta (poprawka krytyczna 1)**:
  1. Przy braku `OPENAI_SIWC_CLIENT_ID` oraz zapisanego `oaiapp_...`, autoryzacja startuje z `client_id=dynamic_agent_client` i `agent_name_hint=Lumina PhotoClip Pro`.
  2. Callback `/auth/callback` odbiera parametry `code`, `state` oraz wydany przez OpenAI `client_id` (`oaiapp_...`), weryfikuje `state` (`crypto.timingSafeEqual`) i odrzuca żądanie (HTTP 400), jeśli brak `client_id` lub ma wartość `dynamic_agent_client`.
  3. Wydany `client_id` jest zapisywany w trwałym magazynie (`persistedClientId`) **przed** wywołaniem `/oauth/token` (chroni to rejestrację przy ewentualnym błędzie lub wygaśnięciu jednorazowego `code`).
  4. `exchangeAuthorizationCode` bezwzględnie odrzuca `dynamic_agent_client` przed wysłaniem żądania sieciowego i **nie oczekuje** pola `client_id` w odpowiedzi JSON z `/oauth/token`.
- **Pełna weryfikacja OIDC `id_token` (poprawka krytyczna 2)**:
  - Obecność `id_token` jest obowiązkowa — sam `access_token` nie wystarcza jako dowód tożsamości ani sesji (`oidcVerified`).
  - Klient pobiera klucze publiczne z `https://auth.openai.com/.well-known/jwks.json`, weryfikuje podpis kryptograficzny JWT (z odrzuceniem algorytmów `none` / `HS*`), sprawdza `iss === "https://auth.openai.com"`, `aud === wydany client_id`, stałoczasowo porównuje `nonce` z wartością wygenerowaną dla tej próby logowania, weryfikuje `exp`, `nbf` i `sub`.
  - Przed dopuszczeniem inferencji weryfikowane są łącznie: `oidcVerified === true`, `authState === "authenticated"` oraz zakres `chatgpt.tokens.use.direct` (`scope`: `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct` wraz z `resource=https://api.openai.com/v1`).
- **Odkrywanie modeli i migracja (`FIX-02`)**:
  - `GET https://api.openai.com/v1/models` wywoływane z tym samym `access_token` OAuth SIWC, parsowane ściśle wg kontraktu `{ models: [{ slug, display_name, visibility, ... }] }` (bez starego `{ data: [{ id }] }`).
  - Filtrowane wyłącznie po `visibility === "list"`, z `slug` jako identyfikatorem modelu i `display_name` jako nazwą wyświetlaną, **bez** sortowania alfabetycznego (zachowana kolejność serwera), **bez** filtrowania po prefiksie i **bez** zgadywania możliwości modelu (pola możliwości mają wartość `null`).
  - Brak jakiejkolwiek ręcznej listy zapasowej (`defaultCuratedModels` usunięte całkowicie). Pusty lub nieprawidłowy katalog blokuje inferencję konkretnym komunikatem diagnostycznym.
  - Migracja zapisanego modelu: jeśli utrwalony `selectedModelId` (np. historyczne `gpt-5.4-mini`) nie występuje w rzeczywistym katalogu konta `/v1/models`, jest automatycznie unieważniany (`null`, zapis `migratedInvalidModelId`) z komunikatem zachęcającym do wyboru modelu z bieżącej listy — bez wymuszania re-logowania ważnej sesji i bez podstawiania innego modelu.
- **Bezpieczny magazyn tokenów**: w Electronie tokeny są szyfrowane przez **Windows DPAPI (`safeStorage`)** w pliku `PHOTOCLIP_SIWC_AUTH_PATH`, a poza Electronem przez **AES-256-GCM** z uprawnieniami `0600` / Windows `icacls`. Wylogowanie (`logout`) czyści tokeny z zachowaniem `extAgentHostId` i zapisanego `persistedClientId` oraz wykonuje best-effort `oauth/revoke`. Tokeny nigdy nie trafiają do renderer React, `localStorage`, odpowiedzi HTTP `/api/providers/*`, raportów diagnostycznych ani logów.
- **Inferencja (`POST https://api.openai.com/v1/responses`)**:
  - Ścisły payload: `model` (realny `slug` z katalogu), `store: false`, `stream: true`, `input` jako tablica, `instructions` (nigdy jawna rola `system`). Usunięto wszystkie pola nieobsługiwane przez SIWC (`text.format`, `temperature`, `max_output_tokens`, `metadata`, `user`, `prompt`).
  - Walidacja zdarzeń SSE wymaga jawnego `response.completed` oraz obsługuje `response.failed` i `response.incomplete`. Błąd `HTTP 400 model_not_found` nigdy nie uruchamia automatycznego ponawiania na innym modelu.
- **Niezależny test diagnostyczny i bezpieczny raport**:
  - Przycisk **„Test połączenia i inferencji ChatGPT”** (`POST /api/providers/chatgpt/diagnostic-test`) nie wywołuje `PlanExecutor`, nie wysyła zdjęć i nie modyfikuje projektu ani historii Undo.
  - Etap 1: minimalne zapytanie tekstowe (`"Odpowiedz dokładnie: LUMINA_OK"`, `store: false`, `stream: true`, bez `instructions`) potwierdzające `response.completed`. Etap 2 (tylko po sukcesie Etapu 1): ustrukturyzowany test planu fotograficznego + `parseStrictInterpretJson`.
  - Błędy są rozdzielone na kategorie: `model`, `auth`, `request_params`, `quota_limit`, `json_parse`, `catalog`, `network_stream`.
  - Kopiowalny raport diagnostyczny zawiera wyłącznie bezpieczne metadane strukturalne (katalog, `slug`/`display_name`/`visibility`, wybrany model, status HTTP, kategorię i kod błędu, `requestId`, nazwy wysłanych pól i `inferenceMs`) — zero tokenów, kodów OAuth, `sub`/email/`clientId`/`extAgentHostId`, promptów i obrazów.
- **Bezpieczeństwo Electron**: zachowano `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`; przeglądarka systemowa otwierana jest przez whitelistę ograniczoną wyłącznie do `https://auth.openai.com/` i `https://chatgpt.com/`.

---

## 4. Polityka wykorzystania planu ChatGPT i prywatność zdjęć

1. **Rozliczanie w ramach ChatGPT plan usage (bez mylących gwarancji zerowego kosztu)**:
   - Autoryzacja **Sign in with ChatGPT** wykorzystuje **ChatGPT plan usage** na koncie użytkownika — zużycie mieści się w limitach subskrypcji ChatGPT, a jeśli użytkownik włączył na swoim koncie OpenAI/ChatGPT dodatkowe kredyty, OpenAI może je rozliczać zgodnie z ustawieniami konta.
   - Panel **Centrum AI** udostępnia bezpośredni odnośnik do oficjalnego panelu rozliczeń i limitów: `https://chatgpt.com/settings/usage`.
   - Lumina nie pobiera własnych opłat, nie zawiera formularzy na klucz OpenAI API ani Gemini API w UI oraz nigdy nie uruchamia automatycznego przełączania na płatne API lub innego dostawcę po wyczerpaniu limitu (HTTP 429 / `insufficient_quota`).
   - W razie wyczerpania limitu Lumina zatrzymuje zadanie z jasnym komunikatem po polsku i proponuje **ręczne** przełączenie na innego dostawcę (`Gemini` lub `Andy AI Engine`).
   - Po zalogowaniu przez ChatGPT Lumina sugeruje przełączenie na ChatGPT, lecz nie wymusza go bez kliknięcia użytkownika.
2. **Prywatność fotografii**:
   - Domyślnie (`image_attached = false`) do chmury wysyłany jest wyłącznie 64-binowy histogram, bieżące wartości suwaków oraz metadane kompozycji.
   - Przesłanie pomniejszonego podglądu obrazu (maks. 768 px JPEG, bez EXIF/GPS i ścieżek dyskowych) wymaga jednoczesnej, wyraźnej zgody dla danego dostawcy (`cloudImageConsentByProvider`) oraz włączenia opcji przy poleceniu. Guard działa zarówno po stronie UI, jak i serwera Express (`/api/providers/plan` zwraca HTTP 403 przy próbie dołączenia obrazu bez zgody).
