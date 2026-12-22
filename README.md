# Lumina Studio / PhotoClip Pro

A Windows-first, local-first photo editor and creative studio with optional AI-assisted workflows and a Model Context Protocol (MCP) bridge.

**Lumina** is the project name; the packaged desktop application is called **PhotoClip Pro**. The repository name, `lightroom`, is historical. This is an independent project, not an Adobe product.

[English](#what-is-lumina) · [Polski](#polski)

## What is Lumina?

Lumina combines traditional photo adjustments, portrait retouching, background removal and layered graphic composition in one desktop application. It is designed for photographers, content creators and small businesses producing portraits, product images, posters, social media graphics and YouTube thumbnails.

The editor remains usable without an AI account. Optional AI providers can interpret natural-language instructions and turn supported requests into editable operations, rather than replacing the entire project with a generated image.

## Features

| Area | Functionality |
| --- | --- |
| Photo development | Exposure, contrast, highlights, shadows, white balance, HSL, tone curves, detail, vignette and histogram |
| Local adjustments | Brush, linear and radial gradients, automatic subject/sky/face/background masks where applicable |
| Portraits | Face detection, face mesh-based retouching and local face adjustments |
| Backgrounds | BiRefNet-based segmentation, interactive GrabCut, mask refinement, transparent/solid/gradient/image backgrounds |
| Restoration and detail | Standard or AI denoising, NAFNet-based processing and restoration controls |
| Composition | Editable layers, text, cropping, positioning, canvas templates, brand kit, virtual studio lighting and presets |
| Publishing | PNG and JPEG, adjustable quality and scale, multi-format social media ZIP export and batch processing |
| Working with projects | Recent projects, local storage, undo/redo and non-destructive adjustment workflows |

Some local model-assisted tools need internet access on first use to retrieve models or runtime assets. Performance and availability depend on the machine, browser runtime, model downloads and GPU support.

## How it works

1. Open a photo or create a composition, select a canvas size and add layers.
2. Adjust the image manually, or use one of the optional AI providers to interpret a text instruction.
3. Supported creative plans are validated against a registry of available tools and run through Lumina's editor engine.
4. Review the result and continue editing. Supported direct creative plans record completed editing steps in the undo history; interrupted steps can be rolled back.
5. Export the finished composition as PNG/JPEG, or export selected social media formats as a ZIP.

### Example instructions

- “Lift the shadows and make the image slightly warmer.”
- “Create a YouTube thumbnail from this photo, remove the background and add a title.”
- “Prepare a square profile image with a light background.”
- “Make a 1080 × 1350 poster using this photo.”

These are examples of supported workflows, not a guarantee that every prompt or model will produce the desired result. The creative planner only executes registered operations; not all manual editing tools are exposed to AI.

## Installation

### Windows desktop

The project packages Windows x64 builds in two forms:

- `PhotoClip-Pro-1.0.0-x64-Setup.exe` — NSIS installer.
- `PhotoClip-Pro-1.0.0-x64-Portable.exe` — portable version.

If available, download a successful build's **PhotoClip-Pro-Windows-x64** artifact from [Actions](https://github.com/andek00-lab/lightroom/actions). Artifacts may expire, and a GitHub account may be required to download them. There is currently no published GitHub Release; alternatively, build from source. See [Windows installation guide (Polish)](INSTALACJA_WINDOWS.md).

### Build or run from source

Install Git and Node.js 22.12+ (the Windows CI uses Node.js 24). In PowerShell:

```powershell
git clone https://github.com/andek00-lab/lightroom.git
cd lightroom
npm ci --include=optional

# Local development server, restricted to this computer
$env:PHOTOCLIP_HOST = "127.0.0.1"
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) (or the address printed by the server). Use a modern browser with WebGPU support for GPU-accelerated features where available. To create Windows x64 executables, stop the development server and run:

```powershell
npm run dist:win
```

The generated executables are placed in `release/`. The installed desktop application includes its own runtime; Node.js is needed for building from source, not for launching the packaged editor.

Do not expose the development server to the Internet or a trusted-only local API to other machines. Both the source server and the packaged desktop application default to loopback. Do not configure a public bind.

## Optional AI and integrations

| Mode | Purpose | Requirements |
| --- | --- | --- |
| Manual editor / local image tools | Photo editing, segmentation, masks, restoration and composition | No AI account required for basic editing; some models are downloaded on demand |
| Andy AI Engine | Local text instruction interpretation using a compatible model | Separate Engine 0.7.0 installation, authorized Lumina client and compatible model |
| ChatGPT provider | Creative planning with supported account authentication | Supported account, authentication flow, model access and applicable service limits |
| Gemini provider | Creative planning and optional cloud image generation/editing | Valid Gemini API key and availability of the configured models |
| Lumina MCP Bridge | Allow a compatible MCP client to inspect the approved project or perform supported edits | Enabled bridge, running editor, appropriate project and operation approval |

Use your own credentials. Never commit actual tokens or API keys. Copy `.env.example` to a local `.env` only if needed and configure only the integrations you use. Cloud features can send prompts and, for image generation/editing, image/reference data to their provider and may incur costs. Local editing does not require these services. See the [provider design](LUMINA_AI_PROVIDERS_DESIGN.md) and [provider test report](LUMINA_AI_PROVIDERS_TEST_REPORT.md).

### Andy AI Engine

The integration uses a server-side REST bridge and a locally running compatible [Andy AI Engine](https://github.com/andek00-lab/Andy-AI-Engine), normally on `http://127.0.0.1:8765`. It is optional and is not bundled with Lumina.

1. Install and start the Engine and its configured model runtime.
2. Register a restricted `lumina` client in the Engine using its admin API.
3. Set the Engine URL and client token in Lumina's Andy AI settings and verify the connection.
4. Open an image and try a supported text adjustment instruction.

See [Windows setup](LUMINA_ANDY_SETUP_WINDOWS.md), [API contract](LUMINA_ANDY_API_CONTRACT.md) and [architecture](LUMINA_ANDY_ARCHITECTURE.md). If the Engine repository is not public or a compatible build is unavailable, use Lumina's manual/local tools or an available alternative provider.

### MCP: connect another AI assistant

The [Lumina MCP Bridge](LUMINA_MCP_SETUP.md) makes the running editor accessible to compatible MCP clients. It is disabled by default; enable it in Settings, approve the current project, start the bridge and copy the generated client configuration. Local stdio and optional authenticated loopback HTTP transports are supported.

The current MCP interface has eight tools:

| Tool | Purpose |
| --- | --- |
| `get_capabilities` | Discover supported operations |
| `get_active_project` | Inspect the approved project and layers |
| `get_image_preview` | Retrieve an image preview with consent |
| `get_editor_settings` | Read current adjustment settings |
| `get_histogram` | Inspect brightness and color distribution |
| `apply_adjustments` | Apply validated photo adjustments |
| `undo` | Undo an edit |
| `redo` | Redo an edit |

See the [tool reference](LUMINA_MCP_TOOLS.md), [architecture](LUMINA_MCP_ARCHITECTURE.md) and [test report](LUMINA_MCP_TEST_REPORT.md). The bridge is separate from the Andy AI Engine REST integration. It is not unrestricted control of your computer or a general-purpose file-access API.

## Architecture for developers

```text
Electron desktop / browser
        |
React + TypeScript editor
        |
Canvas renderer, masks, image processing, layer state, history
        |                           |
Local model workers                 Express server
(BiRefNet / NAFNet / YuNet)          |
                                    +-- AI provider adapters
                                    +-- Andy AI Engine REST client
                                    +-- MCP bridge hub
```

| Path | Responsibility |
| --- | --- |
| `src/components/` | Editor panels, canvas, layers and UI |
| `src/engine/` | Image processing, rendering, local model workers, commands, history and storage |
| `src/shared/` | Zod contracts, creative-plan schemas and available tool registry |
| `server/` and `server.ts` | Express backend, model assets, provider adapters and integration routes |
| `electron/` | Desktop shell, preload and lifecycle |
| `mcp/` | Standalone MCP server |
| `scripts/` | Build and automated verification |
| `.github/workflows/windows-installer.yml` | Windows build, tests and packaging |

The core editing pipeline and the optional model/provider integrations are separate. See [creative studio specification](LUMINA_ANDY_CREATIVE_STUDIO_SPEC.md) and [provider architecture](LUMINA_AI_PROVIDERS_DESIGN.md).

## Verification and development status

```powershell
npm run lint
npm run build:desktop
npm run test:mcp
npm run test:andy
npm run test:creative
npm run test:creative:react
npm run test:providers
npm run test:release-security
npm run verify:mcp-bundle
```

The repository's December 2026 reports document passing mock/integration checks, including MCP (10/10) and provider tests (31/31), as well as manual Windows acceptance of selected creative-planning and step-level undo workflows. These are historical results, not a fresh test run on every supported machine. GPU performance, model availability, cloud login and other environments require their own verification.

Future local generative image workflows (e.g. inpainting, object removal with reconstruction, image generation and upscaling through an Engine-managed worker) are described in [the image AI architecture](LUMINA_IMAGE_AI_ARCHITECTURE.md). Do not assume that those planned capabilities are available in the current build.

## License and contributions

First-party code is licensed under [AGPL-3.0-only](LICENSE). Commercial use is permitted subject to the license terms, including corresponding-source obligations. See [copyright](COPYRIGHT.md) and [third-party notices](THIRD_PARTY_NOTICES.md). Third-party libraries and models retain their own licenses.

The current Windows CI artifacts are release candidates. See [public release audit](PUBLIC_RELEASE_AUDIT.md) for limitations and outstanding dependency risks.

For issues or suggestions, use [GitHub Issues](https://github.com/andek00-lab/lightroom/issues). Include the application/build version, operating system, GPU if relevant, steps to reproduce and expected/actual behavior. Do not attach private photos, tokens, API keys or personal information.

---

## Polski

### Czym jest Lumina?

**Lumina Studio (PhotoClip Pro)** to samodzielny edytor zdjęć i studio do tworzenia grafiki, przede wszystkim na Windows. Łączy klasyczną obróbkę fotograficzną z warstwami, retuszem portretowym, maskowaniem, usuwaniem tła oraz przygotowywaniem materiałów do publikacji w mediach społecznościowych.

- **Fotografia:** ekspozycja, balans bieli, krzywe tonalne, HSL, histogram, maski lokalne, retusz i odszumianie.
- **Grafika:** warstwy, napisy, tła, kadrowanie, szablony proporcji, presety i wirtualne oświetlenie.
- **Lokalne modele:** BiRefNet, NAFNet, YuNet i narzędzia OpenCV; część modeli wymaga pobrania przy pierwszym użyciu.
- **Eksport:** PNG/JPEG, paczki ZIP formatów społecznościowych, przetwarzanie wsadowe.
- **AI opcjonalnie:** interpretacja poleceń i wykonywanie obsługiwanych kroków edycji przez Andy AI Engine, ChatGPT lub Gemini. Generowanie/edycja obrazu przez Gemini wymaga odpowiedniego klucza API.
- **MCP:** osiem kontrolowanych narzędzi do odczytu projektu, histogramu, podglądu za zgodą oraz korekcji i Undo/Redo.

### Jak zacząć?

1. Pobierz dostępny instalator lub wersję Portable z [Actions](https://github.com/andek00-lab/lightroom/actions), albo zbuduj aplikację według [instrukcji Windows](INSTALACJA_WINDOWS.md).
2. Otwórz zdjęcie, wybierz format płótna i edytuj je ręcznie — nie musisz posiadać konta AI.
3. Opcjonalnie skonfiguruj dostawcę AI w ustawieniach.
4. Wypróbuj np. „Rozjaśnij cienie i lekko ociepl zdjęcie” lub „Zrób z tego miniaturę na YouTube z napisem”.
5. Sprawdź efekt, popraw poszczególne warstwy, w razie potrzeby cofnij operacje i wyeksportuj gotowy obraz.

### Dokumentacja

- [Instalacja Windows](INSTALACJA_WINDOWS.md)
- [Konfiguracja Andy AI Engine](LUMINA_ANDY_SETUP_WINDOWS.md)
- [Konfiguracja MCP](LUMINA_MCP_SETUP.md)
- [Narzędzia MCP](LUMINA_MCP_TOOLS.md)
- [Raport testów dostawców AI](LUMINA_AI_PROVIDERS_TEST_REPORT.md)
- [Architektura przyszłej lokalnej generacji obrazów](LUMINA_IMAGE_AI_ARCHITECTURE.md)

Podstawowy edytor nie wymaga płatnego API ani lokalnego Engine. Funkcje chmurowe są opcjonalne i mogą przekazywać dane zewnętrznemu dostawcy. Nie wszystkie narzędzia ręczne są dostępne dla asystenta AI. Kod projektu jest objęty licencją [AGPL-3.0-only](LICENSE), która dopuszcza użycie komercyjne na warunkach licencji. Biblioteki i modele zewnętrzne zachowują własne licencje.
