# LUMINA-AI-PROVIDERS-01 — Architektura Wielomodelowa i Sign in with ChatGPT

## 1. Cel i zasady nadrzędne

Moduł **Centrum AI** w aplikacji **Lumina / PhotoClip Pro** wprowadza wspólną, rozszerzalną warstwę dostawców planowania AI obsługującą trzech równorzędnych dostawców nad tym samym kontraktem planu wykonawczego i silnikiem edycji:

1. **ChatGPT (`chatgpt`)** — preferowany model kreatywny w chmurze przez oficjalny protokół **Sign in with ChatGPT (SIWC)** i abonament ChatGPT użytkownika.
2. **Gemini (`gemini`)** — przygotowany adapter planowania chmurowego przez `@google/genai` i zmienną serwerową `GEMINI_API_KEY` (Free Tier, domyślnie `gemini-3.5-flash-lite`; pełne wdrożenie w etapie `LUMINA-AI-PROVIDERS-02`). Niezależny od generatora **Stwórz z AI** (`gemini-nano-banana-2.1`).
3. **Andy AI Engine (`andy-local`)** — w pełni lokalny i offline asystent oparty o **Qwen** i RBAC klienta `lumina` (`127.0.0.1:8765`), zachowany bez regresji.

Żaden dostawca AI nie mutuje bezpośrednio stanu React, warstw ani historii Undo. Każdy model zwraca ustrukturyzowany JSON zgodny ze schematem `AndyInterpretOutputSchema` (`executed: false`), który następnie przechodzi walidację Zod, kompilację w `CreativePlanService` oraz zatwierdzanie przez `LuminaCommandEngine` lub `CreativePlanExecutor` (`useCreativeTransactionController`).

---

## 2. Warstwa abstrakcji dostawców

| Element | Rola | Plik |
|---|---|---|
| Wspólny kontrakt | Typy dostawców, możliwości (`AIProviderCapabilities`), stany autoryzacji/kwot, zgody prywatności, parser `parseStrictInterpretJson` | `src/shared/aiProviderContract.ts` |
| Rejestr i Router | `AIProvider`, `AIProviderRegistry`, `AIProviderRouter` (respektuje `routePhotographyTask`, blokuje auto-fallback) | `src/engine/aiProviderRegistry.ts` |
| Adaptery frontendowe | `ChatGPTSubscriptionProvider`, `GeminiProvider`, `AndyLocalProvider`, `AIProviderClient` | `src/engine/providers/*` |
| Serwis planowania | `CreativePlanService` — orkiestruje routing -> inferencję -> walidację Zod -> budowę planu -> pomiar czasów | `src/engine/creativePlanService.ts` |
| Backend SIWC | `SiwcAuthClient` — OAuth PKCE (`S256`), rejestracja dynamiczna, odświeżanie tokenów, `/v1/models`, SSE `/v1/responses` | `server/siwcAuthClient.ts` |
| Backend Gemini | `GeminiPlannerClient` — `@google/genai` po stronie serwera, `User-Agent: aistudio-build` | `server/geminiPlannerClient.ts` |
| API Express | `/api/providers/*` chronione przez `mcpHub.uiAuthMiddlewares` (`X-Lumina-UI` + `uiToken`) | `server/aiProviderRoutes.ts` |

---

## 3. Oficjalny protokół Sign in with ChatGPT (SIWC)

Lumina implementuje wyłącznie oficjalny standard OpenAI SIWC:

- **Endpoint autoryzacji**: `https://auth.openai.com/api/accounts/authorize` (PKCE `S256`, `state`, `redirect_uri=http://127.0.0.1:<port>/auth/callback`, `ext_agent_host_id=urn:uuid:<UUID>`).
- **Dynamiczna rejestracja klienta**: przy braku `OPENAI_SIWC_CLIENT_ID` oraz zapisanego `oaiapp_...`, autoryzacja startuje z `client_id=dynamic_agent_client` i `agent_name_hint=Lumina PhotoClip Pro`. Wartość `dynamic_agent_client` **nigdy nie jest zapisywana jako finalny `client_id`** — zapisywany jest wyłącznie wydany przez OpenAI identyfikator `client_id` z odpowiedzi `/oauth/token`.
- **Zakresy (scopes)**: `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct` wraz z `resource=https://api.openai.com/v1`. Przed dopuszczeniem inferencji klienta sprawdzana jest obecność zakresu `chatgpt.tokens.use.direct`.
- **Bezpieczny magazyn tokenów**: w Electronie tokeny są szyfrowane przez **Windows DPAPI (`safeStorage`)** w pliku `PHOTOCLIP_SIWC_AUTH_PATH`, a poza Electronem przez **AES-256-GCM** z uprawnieniami `0600` / Windows `icacls`. Tokeny nigdy nie trafiają do renderer React, `localStorage`, odpowiedzi HTTP `/api/providers/*`, raportów diagnostycznych ani logów.
- **Inferencja**: strumieniowe `POST https://api.openai.com/v1/responses` z `store: false`, `stream: true`, `text.format.type = "json_object"`, bez nieobsługiwanych parametrów (`temperature`, `max_output_tokens`) i z obsługą `AbortSignal`.
- **Bezpieczeństwo Electron**: zachowano `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`; przeglądarka systemowa otwierana jest przez whitelistę ograniczoną wyłącznie do `https://auth.openai.com/` i `https://chatgpt.com/`.

---

## 4. Polityka zero dodatkowych kosztów i prywatność zdjęć

1. **Zero dodatkowych kosztów**:
   - Brak formularzy na klucz OpenAI API i brak klucza Gemini API w UI.
   - Brak automatycznego przełączania na płatne API lub innego dostawcę po wyczerpaniu limitu (HTTP 429 / `insufficient_quota`).
   - W razie wyczerpania limitu Lumina zatrzymuje zadanie z jasnym komunikatem po polsku i proponuje **ręczne** przełączenie na innego dostawcę (`Gemini` lub `Andy AI Engine`).
   - Po zalogowaniu przez ChatGPT Lumina sugeruje przełączenie na ChatGPT, lecz nie wymusza go bez kliknięcia użytkownika.
2. **Prywatność fotografii**:
   - Domyślnie (`image_attached = false`) do chmury wysyłany jest wyłącznie 64-binowy histogram, bieżące wartości suwaków oraz metadane kompozycji.
   - Przesłanie pomniejszonego podglądu obrazu (maks. 768 px JPEG, bez EXIF/GPS i ścieżek dyskowych) wymaga jednoczesnej, wyraźnej zgody dla danego dostawcy (`cloudImageConsentByProvider`) oraz włączenia opcji przy poleceniu. Guard działa zarówno po stronie UI, jak i serwera Express (`/api/providers/plan` zwraca HTTP 403 przy próbie dołączenia obrazu bez zgody).
