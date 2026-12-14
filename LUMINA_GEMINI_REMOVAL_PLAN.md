# LUMINA-IMAGE-AI-01 — Inwentaryzacja zależności od Gemini i plan bezpiecznego usunięcia

Data inwentaryzacji: 2026-12-14  
Zasada nadrzędna: **Nie usuwać istniejącego generatora ani adaptera Gemini przed potwierdzonym uruchomieniem i akceptacją lokalnego zamiennika na docelowym laptopie Windows 11.** Brak nieoficjalnych endpointów ChatGPT i brak płatnych fallbacków.

---

## 1. Pełna inwentaryzacja zależności od Gemini w repozytorium

### A. Pakiety, konfiguracja i sekrety
| Plik / Linia | Element | Rola obecna |
|---|---|---|
| `package.json:29` | `"@google/genai": "^3.6.1"` | SDK Google Gemini używane wyłącznie po stronie serwera Express. |
| `.env.example:1,4` | `GEMINI_API_KEY="MY_GEMINI_API_KEY"` | Szablon zmiennej środowiskowej dla klucza API Gemini. |

### B. Warstwa serwerowa (Node.js / Express)
| Plik / Zakres linii | Element / Endpoint | Rola obecna |
|---|---|---|
| `server.ts:8` | `import { GoogleGenAI } from "@google/genai"` | Import SDK w głównym pliku serwera. |
| `server.ts:35-48` | `getGeminiClient()` | Inicjalizacja klienta z `process.env.GEMINI_API_KEY`. |
| `server.ts:59-67` | `GET /api/ai/status` | Zwraca `configured`, `model: "gemini-4-hydrogen"`, `imageModel: "gemini-nano-banana-2.1"`. |
| `server.ts:69-88` | `POST /api/ai/test` | Test połączenia tekstowego z Gemini. |
| `server.ts:90-237` | `POST /api/ai/create-image` | Endpoint generowania i edycji obrazów przez `gemini-nano-banana-2.1` (z opcjonalnymi referencjami i Google Search). |
| `server/geminiPlannerClient.ts` *(cały plik)* | `GeminiPlannerClient`, `GeminiPlannerError` | Adapter planowania dla Centrum AI (`gemini-3.5-flash-lite`, `gemini-4-hydrogen`). |
| `server/aiProviderRoutes.ts:17,25,33,37,45,56,66,82,149,396-416,439` | Trasy `/api/providers/*` | Udostępnia status, wybór modelu, zgodę podglądu obrazu i `/api/providers/plan` dla `providerId === 'gemini'`. |

### C. Kontrakt współdzielony i warstwa silnika (TypeScript)
| Plik / Zakres linii | Element | Rola obecna |
|---|---|---|
| `src/shared/aiProviderContract.ts:18,165-176,193,208,269-270,553-625` | `AI_PROVIDER_IDS`, `GeminiProviderPublicStatus`, `CloudImageConsentState.gemini`, `GEMINI_PLANNER_DEFAULT_MODEL_ID`, `GEMINI_IMAGE_GEN_MODEL_ID` | Definicje typów i możliwości dla dostawcy `'gemini'`. |
| `src/shared/photographyToolRegistry.ts:32,530-552` | `gemini_generative_ai` (`category: 'cloud-ai-gemini'`) | Wpis rejestru narzędzi wskazujący `CreateAiPanel.tsx` (`manual-or-external-only`). |
| `src/engine/providers/geminiProvider.ts` *(cały plik)* | `GeminiProvider` | Frontendowy adapter implementujący `AIProvider` dla `'gemini'`. |
| `src/engine/aiProviderRegistry.ts:170-173` | Rejestracja / routing `gemini` | Obsługa dostawcy `'gemini'` w rejestrze dostawców. |
| `src/engine/providers/aiProviderClient.ts:161` | Klient HTTP `/api/providers/*` | Obsługa typu/statusu dostawcy `'gemini'`. |
| `src/engine/creativePlanService.ts:187` | `isCloudOpenPlanner` | Komentarz i ścieżka dla `chatgpt` / `gemini`. |

### D. Interfejs użytkownika (React)
| Plik / Zakres linii | Element | Rola obecna |
|---|---|---|
| `src/components/CreateAiPanel.tsx` *(cały plik)* | Zakładka **„Stwórz z AI”** | Wywołuje `POST /api/ai/create-image`; docelowo zostanie zastąpiona przez **Lumina Image Studio**. |
| `src/components/LeftSidebar.tsx:70,503-546,599-618,2715-2718` | Zakładka `create-ai` i sekcja „Ustawienia -> Połączenie z AI” | Renderuje `<CreateAiPanel />` oraz kartę statusu/testu `GEMINI_API_KEY`. |
| `src/components/AndyAssistantPanel.tsx:113,164,282,436-448,541-545,989,1007-1045,1070,1401` | Zakładka dostawcy `Gemini` w **Centrum AI** | Przełącznik dostawcy, wybór modelu Gemini i zgoda na obraz dla Gemini. |
| `src/App.tsx:109,175,2179-2260,4180,4578-4601` | `GeminiProvider`, `handleAddAiLayer`, `handleReplaceLayerWithAi`, `handleSetAiBackgroundImage`, `handleOpenAiAsNewProject` | Podpięcie providera Gemini oraz **cenne handlery warstw** (do zachowania i użycia przez *Lumina Image Studio*!). |

### E. Testy automatyczne
| Plik | Zakres | Uwaga |
|---|---|---|
| `scripts/test-ai-providers.ts` | Testy 16, 28 i odwołania `gemini` w mockach | W Fazie 3 do oczyszczenia i zastąpienia testami lokalnego Image Engine + ChatGPT/Andy. |
| `scripts/test-andy-creative-agent.ts:1103` | Test C: odrzucenie `gemini_generative_ai` w DAG | Po usunięciu narzędzia zastąpić dowolnym niezaimplementowanym ID lub zachować test negatywny dla nieobsługiwanych narzędzi. |
| `scripts/test-andy-bridge.ts:1881` | Sprawdzenie niedostępności `gemini_generative_ai` w v1/v2 | Zachować lub zastąpić odpowiednikiem z rejestru. |

---

## 2. Etapowy plan usunięcia Gemini bez regresji

### Faza 0 — Stan obecny (Zrobione / Utrzymane)
- Istniejący moduł **Stwórz z AI** (`CreateAiPanel.tsx` + `/api/ai/create-image`) oraz opcjonalny adapter `GeminiProvider` pozostają w pełni działające.
- **Brak zmian** w Centrum AI, autoryzacji SIWC, Creative Studio i MCP.

### Faza 1 — Wdrożenie lokalnego silnika obrazów w Andy AI Engine (po wynikach benchmarku Windows)
1. Dodanie w `Andy AI Engine` adaptera obrazowego (`image.generate`, `image.edit`, `image.inpaint`, `image.remove_object`, `image.segment_interactive`, `image.upscale`) wraz z protokołem wyłączności 6 GB VRAM.
2. Dodanie w serwerze Luminy izolowanych tras `/api/local-image/*` kierujących żądania wyłącznie przez RBAC klienta `lumina` do `127.0.0.1:8765`.
3. Uruchomienie testów jednostkowych, integracyjnych i akceptacyjnych na Windows 11 z udziałem użytkownika.

### Faza 2 — Przełączenie UI na „Lumina Image Studio”
1. Utworzenie komponentu **Lumina Image Studio** zgodnie z `LUMINA_IMAGE_STUDIO_UI_SPEC.md` i podpięcie go pod zakładkę tworzenia/edycji AI z wykorzystaniem istniejących handlerów warstw w `src/App.tsx` (`handleAddAiLayer`, `handleReplaceLayerWithAi`, `handleSetAiBackgroundImage`, `handleOpenAiAsNewProject`).
2. Planowanie intencji obrazowych przez **ChatGPT (SIWC)** lub lokalnego **Qwen (Andy AI Engine)** (bez wywołań Gemini).
3. Weryfikacja regresji w `test:creative`, `test:creative:react`, `test:andy`, `test:mcp` i akceptacja użytkownika na Windows 11.

### Faza 3 — Bezpieczna dekomisja i usunięcie kodu Gemini
Dopiero po potwierdzeniu przez użytkownika działania lokalnego zamiennika (`USER ACCEPTANCE PASS`):
1. **Frontend**:
   - Usunięcie `src/components/CreateAiPanel.tsx` oraz `src/engine/providers/geminiProvider.ts`.
   - Usunięcie opcji `'gemini'` z `AndyAssistantPanel.tsx`, `LeftSidebar.tsx` (karta „Połączenie z AI / GEMINI_API_KEY” w Ustawieniach) i `App.tsx`.
   - Aktualizacja `AI_PROVIDER_IDS = ['chatgpt', 'andy-local'] as const` w `src/shared/aiProviderContract.ts` oraz usunięcie `GeminiProviderPublicStatus` / `GEMINI_*`.
   - Zastąpienie `gemini_generative_ai` w `src/shared/photographyToolRegistry.ts` wpisem dla lokalnego `local_image_studio` (`category: 'local-generative-ai'`).
2. **Backend**:
   - Usunięcie `server/geminiPlannerClient.ts`.
   - Usunięcie z `server.ts` funkcji `getGeminiClient()` oraz endpointów `/api/ai/status`, `/api/ai/test`, `/api/ai/create-image`.
   - Usunięcie obsługi `geminiClient` z `server/aiProviderRoutes.ts`.
3. **Zależności i konfiguracja**:
   - Usunięcie `"@google/genai"` z `package.json` (i aktualizacja `package-lock.json`).
   - Usunięcie `GEMINI_API_KEY` z `.env.example`.
4. **Testy i weryfikacja końcowa**:
   - Aktualizacja `scripts/test-ai-providers.ts` (przejście na testy dwudostawcowe: `chatgpt` SIWC + `andy-local` oraz lokalne planowanie Image Studio).
   - Pełne przejście `npm run lint`, `npm run test:providers`, `npm run test:andy`, `npm run test:creative`, `npm run test:creative:react`, `npm run test:mcp`, `npm run build:desktop`.

---

## 3. Gwarancje braku regresji i zgodności zasad

- **Zero nieoficjalnych endpointów ChatGPT**: zachowany zostaje wyłącznie oficjalny standard **Sign in with ChatGPT (SIWC)** (`auth.openai.com` + `api.openai.com/v1/models` + `api.openai.com/v1/responses`).
- **Zero płatnych fallbacków**: gdy użytkownik jest offline lub nie jest zalogowany do ChatGPT, intencje obrazowe obsługuje w pełni lokalnie **Andy AI Engine + Qwen**.
- **Nienaruszalność funkcji istniejących**: BiRefNet Lite ONNX, NAFNet, YuNet, FaceMesh, Lightroom Develop, Creative Studio, krokowe `Ctrl+Z`/`Ctrl+Y` oraz MCP Bridge (8 narzędzi) pozostają bez zmian.
