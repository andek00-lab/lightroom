# LUMINA-AI-PROVIDERS-01 + FIX-01 + FIX-02 + LUMINA-ANDY-04 — Raport z testów i weryfikacji

Data ostatniej weryfikacji: 2026-12-13  
Uwaga metodologiczna: poniższy raport ściśle rozdziela testy automatyczne/mockowane (wykonane i potwierdzone kodem wyjścia `0`) od rzeczywistych testów konta ChatGPT użytkownika i rzeczywistego GPU Windows.

## 1. Zestawienie statusów wdrożeniowych

| Kategoria | Status | Zakres i uwagi |
|---|---|---|
| `MOCK PASS` | **PASS (31/31 w `npm run test:providers`)** | Lokalny serwer mock OpenAI OIDC + OAuth PKCE, katalog SIWC `models[]`, migracja nieobsługiwanego modelu, diagnostyka i kategorie błędów, a także **LUMINA-ANDY-04 Open Creative Planning**: planowanie plakatu, grafiki reklamowej, zdjęcia profilowego i miniatury YouTube przez ChatGPT/Gemini w 1 wywołaniu AI, ścisłe odrzucanie niezaimplementowanych narzędzi oraz uczciwe doprecyzowanie dla wideo/inpaintingu. |
| `BROWSER INTEGRATION PASS` | **PASS** (`lint`: 0 błędów TS, `test:providers`: 31/31, `test:creative`: 15/15 PASS, `test:creative:react`: 14/14 PASS, `test:andy`: PASS, `test:mcp`: 10/10 PASS) | End-to-end w środowisku Node/headless React + rzeczywisty serwer Express + **LUMINA-ANDY-04-FIX-01**: bezpośrednie wykonanie planu AI (`executePlanDirect`) bez końcowego „Zastosuj”, 1 wpis Undo na każdy ukończony krok zmieniający stan, brak nadmiarowych wpisów dla `skipped`/no-op, atomowy rollback przerwanego kroku z zachowaniem wcześniejszych, bezpieczne „Cofnij cały plan AI”, blokada autozapisu w trakcie kroku oraz klonowanie strukturalne historii. |
| `WINDOWS BUILD PASS` | **PASS** (`npm run build:desktop` + `npm run verify:mcp-bundle`) | Kompilacja `vite build`, `esbuild` dla `dist-electron/server.mjs` oraz `dist-electron/lumina-mcp-server.mjs` wraz z weryfikacją paczki MCP. |
| `REAL CHATGPT AUTH` | **PASS (potwierdzone we wcześniejszych testach Windows użytkownika)** | OAuth/OIDC oraz zakres `chatgpt.tokens.use.direct` potwierdzone na Windows. |
| `REAL OPEN CREATIVE STUDIO ACCEPTANCE (LUMINA-ANDY-04)` | **PASS (potwierdzone przez użytkownika na Windows 11: 14/14 z GPT-6.2-Sol)** | Otwarte planowanie, miniatura YouTube, segmentacja BiRefNet, kompozycja, typografia, edytowalność warstw, szybkość i Undo/Redo potwierdzone w rzeczywistych testach Windows 11. |
| `REAL DIRECT AI EDITING & STEP-LEVEL UNDO ACCEPTANCE (LUMINA-ANDY-04-FIX-01)` | **USER ACCEPTANCE PASS (potwierdzone przez użytkownika)** | Zamknięto etap `LUMINA-ANDY-04-FIX-01` ze statusem **USER ACCEPTANCE PASS** na podstawie potwierdzenia użytkownika („Wykonaj plan AI”, krokowe `Ctrl+Z` / `Ctrl+Y`, zachowanie zmian przy zmianie panelu/widoku oraz warunkowe „Cofnij cały plan AI”). |

## 2. Scenariusze testowe `scripts/test-ai-providers.ts` (31/31 PASS)

1. **Test 1 — Oficjalny przepływ SIWC (callback `client_id`, brak `client_id` w `/token`, OIDC JWKS)**
2. **Test 2 — `[FIX-02]` Parsowanie SIWC `models[]`, `visibility === "list"` i kolejności serwera**
3. **Test 3 — Brak wymuszonego przełączenia dostawcy i jawny wybór modelu**
4. **Test 4 — `[FIX-02]` Pusty i błędny katalog `/v1/models` oraz brak listy zapasowej**
5. **Test 5 — `[FIX-02]` Migracja zapisanego nieobsługiwanego modelu**
6. **Test 6 — Odświeżanie tokenów (`refresh_token`) z weryfikacją `id_token`**
7. **Test 7 — Brak wycieku sekretów i tokenów w API oraz na dysku**
8. **Test 8 — `[FIX-02]` Dwuetapowa diagnostyka (`LUMINA_OK` -> plan JSON) i bezpieczny raport**
9. **Test 9 — `[FIX-02]` `HTTP 400 model_not_found` bez automatycznego retry i z kategoryzacją błędu**
10. **Test 10 — `[FIX-02]` Rozróżnienie błędu `request_params` od błędu modelu**
11. **Test 11 — `[FIX-02]` Wymagalność `response.completed` oraz `response.incomplete`**
12. **Test 12 — `[FIX-02]` Kategoryzacja błędu `json_parse` w Etapie 2 diagnostyki**
13. **Test 13 — Prywatność fotografii i ścisły payload Responses API**
14. **Test 14 — Wykonanie planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo**
15. **Test 15 — Wyczerpanie kwoty ChatGPT (HTTP 429) i brak auto-fallbacku**
16. **Test 16 — Adapter Gemini (`@google/genai` mock + brak klucza bez fallbacku)**
17. **Test 17 — Ścieżka deterministyczna, rozdzielone pomiary czasu i blokada `AIProviderRouter`**
18. **Test 18 — Anulowanie strumienia SSE przez `AbortController`**
19. **Test 19 — Odrzucenie wymiany kodu z `dynamic_agent_client`**
20. **Test 20 — Odrzucenie callbacku bez wydanego `client_id`**
21. **Test 21 — Zachowanie wydanego `client_id` po wygaśnięciu kodu i przy ponownym logowaniu**
22. **Test 22 — Odrzucenie niepoprawnego `state` OAuth (CSRF)**
23. **Test 23 — Wymagalność `id_token` oraz odrzucenie niepoprawnego `nonce`**
24. **Test 24 — Odrzucenie niepoprawnego podpisu JWT i wygasłego `exp`**
25. **Test 25 — Odrzucenie niepoprawnego `issuer` oraz `audience` w `id_token`**
26. **Test 26 — Brak zakresu `chatgpt.tokens.use.direct`**
27. **Test 27 — `[LUMINA-ANDY-04]` Otwarty planer kreatywny ChatGPT SIWC w 1 wywołaniu** (dowolne polecenie spoza podpowiedzi: plakat `1080×1350`, pełne wykonanie 6 narzędzi + reguła `image_attached=false`).
28. **Test 28 — `[LUMINA-ANDY-04]` Otwarty planer Gemini w 1 wywołaniu** (zdjęcie profilowe `1080×1080` na jasnym tle `#F4F4F5`).
29. **Test 29 — `[LUMINA-ANDY-04]` Odrzucenie niezaimplementowanego narzędzia (`photo_restoration`) oraz uczciwe doprecyzowanie dla polecenia wideo**.
30. **Test 30 — `[LUMINA-ANDY-04]` Polecenie *„Zrób z tego miniaturę na YouTube”* end-to-end w 1 wywołaniu** (`yt-thumb` `1280×720` + 1× Undo/Redo).
31. **Test 31 — `parseStrictInterpretJson` oraz wylogowanie (`logout` + `oauth/revoke`)**.

