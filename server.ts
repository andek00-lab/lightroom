import dotenv from "dotenv";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import type { Server } from "http";
import type { Request, Response, NextFunction } from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
import { attachMcpBridgeHub } from "./server/mcpBridgeHub";
import { attachAndyEngineRoutes } from "./server/andyEngineRoutes";
import { attachAIProviderRoutes } from "./server/aiProviderRoutes";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = process.env.PHOTOCLIP_APP_ROOT
  ? path.resolve(process.env.PHOTOCLIP_APP_ROOT)
  : __dirname;

dotenv.config();
if (process.env.PHOTOCLIP_ENV_PATH && fs.existsSync(process.env.PHOTOCLIP_ENV_PATH)) {
  dotenv.config({ path: process.env.PHOTOCLIP_ENV_PATH, override: true });
}

const app = express();
const REQUESTED_PORT =
  process.env.PORT !== undefined
    ? Number(process.env.PORT)
    : process.env.NODE_ENV === "production"
      ? 3000
      : 3000;
const BIND_HOST = process.env.PHOTOCLIP_EMBEDDED === "1"
  ? "127.0.0.1"
  : process.env.PHOTOCLIP_HOST || "127.0.0.1";

// Reject DNS rebinding / invalid Host values in local mode.
app.use((req, res, next) => {
  if (["127.0.0.1", "localhost", "::1"].includes(BIND_HOST)) {
    const host = req.headers.host ?? "";
    if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host)) {
      return res.status(403).json({ error: "Invalid local Host header." });
    }
  }
  return next();
});

// Legacy cloud routes must use the same session guard as the provider API.
let legacyAiGuard: Array<(req: Request, res: Response, next: NextFunction) => unknown> = [];
app.use("/api/ai", (req, res, next) => {
  if (!legacyAiGuard.length) return res.status(503).json({ error: "AI session unavailable." });
  let index = 0;
  const run = () => {
    const handler = legacyAiGuard[index++];
    if (handler) handler(req, res, run);
    else next();
  };
  return run();
});

app.use(express.json({ limit: "50mb" }));

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("Brak skonfigurowanego klucza GEMINI_API_KEY po stronie serwera.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error("Nieprawidłowy format obrazu (wymagany data URL base64).");
  }
  return { mimeType: match[1], data: match[2] };
}

// 0. Server-side AI API connection status & live test (never exposes raw API key)
app.get("/api/ai/status", (_req, res) => {
  const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  return res.json({
    configured,
    model: "gemini-4-hydrogen",
    imageModel: "gemini-nano-banana-2.1",
    mode: "server-proxy",
  });
});

app.post("/api/ai/test", async (_req, res) => {
  const started = Date.now();
  try {
    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: "Reply with OK",
    });
    const latencyMs = Date.now() - started;
    return res.json({
      ok: true,
      model: "gemini-4-hydrogen",
      latencyMs,
      reply: (response.text ?? "OK").trim().slice(0, 32),
    });
  } catch (err: unknown) {
    const message = "Nie udało się połączyć z API AI.";
    return res.status(500).json({ ok: false, error: message, latencyMs: Date.now() - started });
  }
});

// 0b. Create or Edit Images using gemini-nano-banana-2.1
const ALLOWED_ASPECT_RATIOS = new Set([
  "1:1",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
  "1:4",
  "1:8",
  "4:1",
  "8:1",
]);
const ALLOWED_IMAGE_SIZES = new Set(["1K", "2K", "4K"]);

app.post("/api/ai/create-image", async (req, res) => {
  try {
    const {
      prompt,
      mode = "generate",
      imageDataUrl,
      referenceImages = [],
      characterName,
      aspectRatio = "1:1",
      imageSize = "1K",
      useWebSearch = false,
    } = req.body as {
      prompt?: string;
      mode?: "generate" | "edit";
      imageDataUrl?: string;
      referenceImages?: Array<{ dataUrl: string; name?: string }>;
      characterName?: string;
      aspectRatio?: string;
      imageSize?: string;
      useWebSearch?: boolean;
    };

    const cleanPrompt = typeof prompt === "string" ? prompt.trim() : "";
    if (!cleanPrompt) {
      return res.status(400).json({ error: "Wpisz opis obrazu (prompt), aby wygenerować grafikę." });
    }
    if (mode === "edit" && !imageDataUrl) {
      return res.status(400).json({ error: "Brak obrazu źródłowego do edycji AI." });
    }

    const safeAspectRatio = ALLOWED_ASPECT_RATIOS.has(aspectRatio) ? aspectRatio : "1:1";
    const safeImageSize = ALLOWED_IMAGE_SIZES.has(imageSize) ? imageSize : "1K";
    const validRefs = Array.isArray(referenceImages)
      ? referenceImages.filter((r) => r && typeof r.dataUrl === "string" && r.dataUrl.startsWith("data:")).slice(0, 6)
      : [];
    const cleanCharName = typeof characterName === "string" ? characterName.trim() : "";

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (mode === "edit" && imageDataUrl) {
      const { mimeType, data } = parseDataUrl(imageDataUrl);
      parts.push({ inlineData: { mimeType, data } });
    }
    for (const refImg of validRefs) {
      const { mimeType, data } = parseDataUrl(refImg.dataUrl);
      parts.push({ inlineData: { mimeType, data } });
    }

    let finalPrompt = cleanPrompt;
    if (validRefs.length > 0) {
      const charNote = cleanCharName ? ` (character name/description: "${cleanCharName}")` : "";
      if (mode === "edit") {
        finalPrompt =
          `The first image is the base image to edit. The subsequent ${validRefs.length} reference image(s)${charNote} show the character whose facial features, hair, proportions, and identity must be preserved consistently.\n\nEdit instruction: ${cleanPrompt}`;
      } else {
        finalPrompt =
          `Use the ${validRefs.length} provided character reference image(s)${charNote} to preserve the exact facial features, hair, and likeness of this character consistently in the generated image.\n\nScene prompt: ${cleanPrompt}`;
      }
    }
    parts.push({ text: finalPrompt });

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: "gemini-nano-banana-2.1",
      contents: { parts },
      config: {
        imageConfig: {
          aspectRatio: safeAspectRatio,
          imageSize: safeImageSize,
        },
        ...(useWebSearch
          ? {
              tools: [
                {
                  googleSearch: {
                    searchTypes: {
                      webSearch: {},
                      imageSearch: {},
                    },
                  },
                },
              ],
            }
          : {}),
      },
    });

    let resultImageDataUrl: string | null = null;
    const textNotes: string[] = [];

    for (const part of response.candidates?.[0]?.content?.parts ?? []) {
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType ?? "image/png";
        resultImageDataUrl = `data:${mime};base64,${part.inlineData.data}`;
      } else if (part.text) {
        textNotes.push(part.text.trim());
      }
    }

    if (!resultImageDataUrl) {
      const detail = textNotes.filter(Boolean).join(" ").trim();
      return res.status(422).json({
        error:
          detail ||
          "Model AI nie zwrócił obrazu dla podanego polecenia. Spróbuj doprecyzować opis.",
      });
    }

    return res.json({
      imageDataUrl: resultImageDataUrl,
      note: textNotes.filter(Boolean).join("\n") || undefined,
      model: "gemini-nano-banana-2.1",
      aspectRatio: safeAspectRatio,
      imageSize: safeImageSize,
    });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : "Błąd generowania obrazu AI.";
    console.error("[/api/ai/create-image] request failed");
    let userMsg = "Nie udało się wykonać operacji AI.";
    let status = 500;
    if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(rawMsg)) {
      status = 403;
      userMsg =
        "Nieprawidłowy lub brakujący klucz płatnego API Gemini (gemini-nano-banana-2.1). Sprawdź klucz w panelu Settings > Secrets.";
    } else if (/RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
      status = 429;
      userMsg =
        "Przekroczono limit zapytań lub wymagany jest płatny klucz API w panelu Settings > Secrets dla modelu gemini-nano-banana-2.1.";
    } else if (/NOT_FOUND|404/i.test(rawMsg)) {
      status = 404;
      userMsg = "Model gemini-nano-banana-2.1 nie jest dostępny dla bieżącego klucza API.";
    }
    return res.status(status).json({ error: userMsg });
  }
});

export async function startServer(
  portOverride?: number
): Promise<{
  port: number;
  server: Server;
  uiToken: string;
  setMcpEnabled: (enabled: boolean) => void;
}> {
  let activeBoundPort = portOverride !== undefined ? portOverride : REQUESTED_PORT;
  const mcpHub = attachMcpBridgeHub(app, {
    getPort: () => activeBoundPort,
    getAppRoot: () => APP_ROOT,
  });
  legacyAiGuard = mcpHub.uiAuthMiddlewares;
  const andyClient = attachAndyEngineRoutes(app, {
    uiAuthMiddlewares: mcpHub.uiAuthMiddlewares,
  });
  attachAIProviderRoutes(app, {
    uiAuthMiddlewares: mcpHub.uiAuthMiddlewares,
    andyClient,
  });
  // Serve ONNX Runtime Web WASM/MJS assets locally for YuNet without external CDNs
  const distOrtDir = path.resolve(APP_ROOT, "dist/ort");
  const nodeOrtDir = path.resolve(APP_ROOT, "node_modules/onnxruntime-web/dist");
  const resolvedOrtDir = fs.existsSync(distOrtDir) ? distOrtDir : nodeOrtDir;
  if (fs.existsSync(resolvedOrtDir)) {
    app.use("/ort", express.static(resolvedOrtDir));
  }
  if (resolvedOrtDir !== nodeOrtDir && fs.existsSync(nodeOrtDir)) {
    app.use("/ort", express.static(nodeOrtDir));
  }

  // Serve local YuNet ONNX model files with explicit binary Content-Type
  const publicModelsDir = path.resolve(APP_ROOT, "public/models");
  const distModelsDir = path.resolve(APP_ROOT, "dist/models");
  const resolvedModelsDir = fs.existsSync(publicModelsDir) ? publicModelsDir : distModelsDir;
  if (fs.existsSync(resolvedModelsDir)) {
    app.use(
      "/models",
      express.static(resolvedModelsDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".onnx")) {
            res.setHeader("Content-Type", "application/octet-stream");
          }
        },
      })
    );
  }

  app.get("/api/models/yunet", (_req, res) => {
    const candidates = [
      path.join(resolvedModelsDir, "face_detection_yunet_2023mar.onnx"),
      path.join(resolvedModelsDir, "face_detection_yunet.onnx"),
    ];
    const existing = candidates.find((p) => fs.existsSync(p));
    if (!existing) {
      return res.status(404).json({ error: "Brak lokalnego pliku modelu YuNet ONNX na serwerze." });
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.sendFile(existing);
  });

  // Serve & cache local MIT-licensed NAFNet-SIDD-width32 ONNX model (123.9 MB)
  const NAFNET_FILE = "nafnet_sidd_width32_fp16.onnx";
  const NAFNET_UPSTREAM_URL =
    "https://huggingface.co/mlboydaisuke/NAFNet-SIDD-width32-OpenVINO/resolve/main/nafnet_sidd_width32_fp16.onnx";
  const serverCacheModelsDir = process.env.PHOTOCLIP_CACHE_DIR
    ? path.resolve(process.env.PHOTOCLIP_CACHE_DIR)
    : path.resolve(APP_ROOT, ".cache/models");

  const resolveLocalNafnetPath = () => {
    const candidates = [
      path.join(resolvedModelsDir, NAFNET_FILE),
      path.join(serverCacheModelsDir, NAFNET_FILE),
    ];
    return candidates.find((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).size > 10_000_000;
      } catch {
        return false;
      }
    });
  };

  app.get("/api/models/nafnet/status", (_req, res) => {
    const localPath = resolveLocalNafnetPath();
    return res.json({
      cachedLocally: Boolean(localPath),
      bytes: localPath ? fs.statSync(localPath).size : 123972868,
      modelId: "NAFNet-SIDD-width32",
      license: "MIT",
    });
  });

  app.get("/api/models/nafnet", async (_req, res) => {
    try {
      const localPath = resolveLocalNafnetPath();
      if (localPath) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Cache-Control", "public, max-age=86400");
        return res.sendFile(localPath);
      }

      // First run: download from verified HuggingFace MIT repo and cache locally in .cache/models/
      const upstream = await fetch(NAFNET_UPSTREAM_URL);
      if (!upstream.ok || !upstream.body) {
        return res
          .status(502)
          .json({ error: "Nie udało się pobrać modelu NAFNet-SIDD-width32 z repozytorium HuggingFace." });
      }

      fs.mkdirSync(serverCacheModelsDir, { recursive: true });
      const tmpPath = path.join(serverCacheModelsDir, `${NAFNET_FILE}.tmp-${Date.now()}`);
      const finalPath = path.join(serverCacheModelsDir, NAFNET_FILE);
      const writeStream = fs.createWriteStream(tmpPath);

      const contentLen = upstream.headers.get("content-length");
      if (contentLen) res.setHeader("Content-Length", contentLen);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Cache-Control", "public, max-age=86400");

      const reader = upstream.body.getReader();
      let failed = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            writeStream.write(Buffer.from(value));
            if (!res.writableEnded) {
              res.write(Buffer.from(value));
            }
          }
        }
      } catch (streamErr) {
        failed = true;
        console.error("[/api/models/nafnet stream]", streamErr);
      } finally {
        await new Promise<void>((resolve) => writeStream.end(() => resolve()));
      }

      if (!failed && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 50_000_000) {
        fs.renameSync(tmpPath, finalPath);
      } else if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }

      if (!res.writableEnded) res.end();
      return;
    } catch (err) {
      console.error("[/api/models/nafnet]", err);
      if (!res.headersSent) {
        return res.status(500).json({ error: "Błąd podczas ładowania lokalnego modelu NAFNet." });
      }
      if (!res.writableEnded) res.end();
      return;
    }
  });

  // Serve & cache verified MIT-licensed BiRefNet Lite ONNX models (clevr-tools/birefnet-lite-web)
  const BIREFNET_VARIANTS = {
    "512": {
      fileName: "birefnet_lite_512_fp16w.onnx",
      upstreamUrl:
        "https://huggingface.co/clevr-tools/birefnet-lite-web/resolve/main/birefnet_lite_512_fp16w.onnx",
      expectedBytes: 101066931,
      expectedSha256: "20e3fb3e7bbb75e0b4f152759413a6ab19a599a1c2e1db7ce7741792eaf639fb",
      inputSize: 512,
      intendedBackend: "wasm",
    },
    "768": {
      fileName: "birefnet_lite_768_fp16w.onnx",
      upstreamUrl:
        "https://huggingface.co/clevr-tools/birefnet-lite-web/resolve/main/birefnet_lite_768_fp16w.onnx",
      expectedBytes: 104329641,
      expectedSha256: "120ac2a3a0830a7156b5a3074d07000e0220def3b9ca68d55626b6c90a5e9b61",
      inputSize: 768,
      intendedBackend: "webgpu",
    },
  } as const;

  type BiRefNetVariantKey = keyof typeof BIREFNET_VARIANTS;

  function validateOnnxProtobufBuffer(buf: Buffer): { ok: boolean; reason?: string } {
    if (buf.length < 1024) {
      return { ok: false, reason: "Plik jest zbyt mały lub ucięty." };
    }
    const headStr = buf.subarray(0, 128).toString("utf8").trimStart();
    if (
      headStr.startsWith("<!") ||
      headStr.startsWith("<html") ||
      headStr.startsWith("{") ||
      headStr.startsWith("[") ||
      headStr.startsWith("version https://git-lfs") ||
      headStr.startsWith("oid sha256:")
    ) {
      return { ok: false, reason: "Pobrany plik jest dokumentem tekstowym / wskaźnikiem LFS zamiast binarnego ONNX." };
    }

    // Walk top-level protobuf ModelProto fields from offset 0 to buf.length
    let pos = 0;
    let hasIrVersion = false;
    let irVersion = 0;
    let hasGraph = false;
    let hasOpset = false;

    const readVarint = (): bigint | null => {
      let result = 0n;
      let shift = 0n;
      while (pos < buf.length && shift <= 63n) {
        const b = buf[pos++];
        result |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) return result;
        shift += 7n;
      }
      return null;
    };

    while (pos < buf.length) {
      const tag = readVarint();
      if (tag === null || tag === 0n) {
        return { ok: false, reason: "Nieprawidłowy znacznik protobuf w nagłówku ONNX." };
      }
      const fieldNum = Number(tag >> 3n);
      const wireType = Number(tag & 7n);

      if (wireType === 0) {
        const v = readVarint();
        if (v === null) return { ok: false, reason: "Ucięty varint protobuf w pliku ONNX." };
        if (fieldNum === 1) {
          hasIrVersion = true;
          irVersion = Number(v);
        }
      } else if (wireType === 1) {
        if (pos + 8 > buf.length) return { ok: false, reason: "Ucięte pole 64-bit protobuf." };
        pos += 8;
      } else if (wireType === 2) {
        const len = readVarint();
        if (len === null || len < 0n || pos + Number(len) > buf.length) {
          return { ok: false, reason: "Ucięte lub uszkodzone pole length-delimited protobuf." };
        }
        if (fieldNum === 7 && Number(len) > 1024) hasGraph = true;
        if (fieldNum === 8) hasOpset = true;
        pos += Number(len);
      } else if (wireType === 5) {
        if (pos + 4 > buf.length) return { ok: false, reason: "Ucięte pole 32-bit protobuf." };
        pos += 4;
      } else {
        return { ok: false, reason: `Nieobsługiwany typ wireType=${wireType} w strukturze ONNX.` };
      }
    }

    if (!hasIrVersion || irVersion < 1 || irVersion > 20 || !hasGraph || !hasOpset) {
      return { ok: false, reason: "Brak wymaganych sekcji ONNX ModelProto (ir_version / graph / opset_import)." };
    }
    return { ok: true };
  }

  function verifyCachedBirefnetFile(
    filePath: string,
    variant: (typeof BIREFNET_VARIANTS)[BiRefNetVariantKey]
  ): { valid: boolean; reason?: string } {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size !== variant.expectedBytes) {
        return {
          valid: false,
          reason: `Niezgodny rozmiar (${stat.size} B != ${variant.expectedBytes} B).`,
        };
      }
      const buf = fs.readFileSync(filePath);
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      if (sha !== variant.expectedSha256) {
        return { valid: false, reason: `Niezgodna suma SHA-256 (${sha}).` };
      }
      const protoCheck = validateOnnxProtobufBuffer(buf);
      return { valid: protoCheck.ok, reason: protoCheck.reason };
    } catch (e) {
      return { valid: false, reason: e instanceof Error ? e.message : "Błąd odczytu pliku." };
    }
  }

  // Remove any legacy unverified birefnet_lite.onnx cache file if present
  try {
    const legacyBirefnet = path.join(serverCacheModelsDir, "birefnet_lite.onnx");
    if (fs.existsSync(legacyBirefnet)) {
      fs.unlinkSync(legacyBirefnet);
    }
  } catch {
    // ignore cleanup error
  }

  const resolveValidBirefnetPath = (variantKey: BiRefNetVariantKey): string | null => {
    const variant = BIREFNET_VARIANTS[variantKey];
    const candidates = [
      path.join(resolvedModelsDir, variant.fileName),
      path.join(serverCacheModelsDir, variant.fileName),
    ];
    for (const p of candidates) {
      if (!fs.existsSync(p)) continue;
      const check = verifyCachedBirefnetFile(p, variant);
      if (check.valid) return p;
      // Purge corrupted cache file inside .cache/models/
      if (p.startsWith(serverCacheModelsDir)) {
        try {
          fs.unlinkSync(p);
          console.warn(`[BiRefNet Cache] Usunięto uszkodzony plik ${p}: ${check.reason}`);
        } catch {
          // ignore
        }
      }
    }
    return null;
  };

  const inFlightBirefnetDownloads = new Map<BiRefNetVariantKey, Promise<string>>();

  async function ensureValidBirefnetLocalFile(variantKey: BiRefNetVariantKey): Promise<string> {
    const existing = resolveValidBirefnetPath(variantKey);
    if (existing) return existing;

    const inflight = inFlightBirefnetDownloads.get(variantKey);
    if (inflight) return inflight;

    const downloadPromise = (async () => {
      const variant = BIREFNET_VARIANTS[variantKey];
      const upstream = await fetch(variant.upstreamUrl, { redirect: "follow" });
      if (!upstream.ok || !upstream.body) {
        throw new Error(`Błąd HTTP ${upstream.status} podczas pobierania modelu BiRefNet (${variantKey}).`);
      }

      const ct = (upstream.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html") || ct.includes("application/json") || ct.includes("text/plain")) {
        throw new Error(`Nieprawidłowy Content-Type modelu (${ct}) dla ${variant.fileName}.`);
      }

      const arrayBuf = await upstream.arrayBuffer();
      const buf = Buffer.from(arrayBuf);

      if (buf.length !== variant.expectedBytes) {
        throw new Error(
          `Niezgodny rozmiar pobranego modelu BiRefNet (${buf.length} B zamiast ${variant.expectedBytes} B).`
        );
      }

      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      if (sha !== variant.expectedSha256) {
        throw new Error(
          `Niezgodna suma kontrolna SHA-256 modelu BiRefNet (otrzymano ${sha}, oczekiwano ${variant.expectedSha256}).`
        );
      }

      const protoCheck = validateOnnxProtobufBuffer(buf);
      if (!protoCheck.ok) {
        throw new Error(`Walidacja struktury ONNX protobuf nie powiodła się: ${protoCheck.reason}`);
      }

      fs.mkdirSync(serverCacheModelsDir, { recursive: true });
      const tmpPath = path.join(serverCacheModelsDir, `${variant.fileName}.tmp-${Date.now()}`);
      const finalPath = path.join(serverCacheModelsDir, variant.fileName);
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, finalPath);
      return finalPath;
    })().finally(() => {
      inFlightBirefnetDownloads.delete(variantKey);
    });

    inFlightBirefnetDownloads.set(variantKey, downloadPromise);
    return downloadPromise;
  }

  app.get("/api/models/birefnet/status", (_req, res) => {
    const v512 = resolveValidBirefnetPath("512");
    const v768 = resolveValidBirefnetPath("768");
    return res.json({
      modelId: "clevr-tools/birefnet-lite-web",
      baseModel: "ZhengPeng7/BiRefNet_lite",
      license: "MIT",
      externalDataRequired: false,
      variants: {
        "512": {
          cachedLocally: Boolean(v512),
          fileName: BIREFNET_VARIANTS["512"].fileName,
          bytes: BIREFNET_VARIANTS["512"].expectedBytes,
          sha256: BIREFNET_VARIANTS["512"].expectedSha256,
          inputSize: 512,
          intendedBackend: "wasm",
        },
        "768": {
          cachedLocally: Boolean(v768),
          fileName: BIREFNET_VARIANTS["768"].fileName,
          bytes: BIREFNET_VARIANTS["768"].expectedBytes,
          sha256: BIREFNET_VARIANTS["768"].expectedSha256,
          inputSize: 768,
          intendedBackend: "webgpu",
        },
      },
    });
  });

  app.get("/api/models/birefnet", async (req, res) => {
    const rawVariant = String(req.query.variant || "512");
    const variantKey: BiRefNetVariantKey = rawVariant === "768" ? "768" : "512";
    const variant = BIREFNET_VARIANTS[variantKey];
    try {
      const validFilePath = await ensureValidBirefnetLocalFile(variantKey);

      if (req.query.offset !== undefined) {
        const offset = Number(req.query.offset);
        const reqLen = req.query.length !== undefined ? Number(req.query.length) : 8 * 1024 * 1024;
        if (!Number.isInteger(offset) || offset < 0 || offset >= variant.expectedBytes) {
          return res.status(400).json({ error: "Nieprawidłowy parametr offset dla modelu BiRefNet." });
        }
        const safeLen =
          Number.isInteger(reqLen) && reqLen > 0
            ? Math.min(reqLen, 16 * 1024 * 1024, variant.expectedBytes - offset)
            : Math.min(8 * 1024 * 1024, variant.expectedBytes - offset);

        const fd = fs.openSync(validFilePath, "r");
        const chunkBuf = Buffer.allocUnsafe(safeLen);
        let bytesRead = 0;
        try {
          while (bytesRead < safeLen) {
            const n = fs.readSync(fd, chunkBuf, bytesRead, safeLen - bytesRead, offset + bytesRead);
            if (n <= 0) break;
            bytesRead += n;
          }
        } finally {
          fs.closeSync(fd);
        }
        const outBuf = bytesRead === safeLen ? chunkBuf : chunkBuf.subarray(0, bytesRead);
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", String(outBuf.length));
        res.setHeader("X-Total-Bytes", String(variant.expectedBytes));
        res.setHeader("X-Chunk-Offset", String(offset));
        res.setHeader("X-Model-Sha256", variant.expectedSha256);
        res.setHeader("X-Model-Variant", variantKey);
        res.setHeader("Cache-Control", "public, max-age=86400");
        return res.status(200).send(outBuf);
      }

      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(variant.expectedBytes));
      res.setHeader("X-Model-Sha256", variant.expectedSha256);
      res.setHeader("X-Model-Variant", variantKey);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.sendFile(validFilePath, (sendErr) => {
        if (sendErr && !res.headersSent) {
          res.status(502).json({ error: "Błąd przesyłania pliku modelu BiRefNet Lite." });
        }
      });
    } catch (err) {
      console.error("[/api/models/birefnet]", err);
      const msg = err instanceof Error ? err.message : "Błąd podczas ładowania i walidacji modelu BiRefNet Lite.";
      if (!res.headersSent) {
        return res.status(502).json({ error: msg });
      }
      if (!res.writableEnded) res.end();
      return;
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true" ? false : undefined,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(APP_ROOT, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const targetPort = portOverride !== undefined ? portOverride : REQUESTED_PORT;
  return await new Promise<{
    port: number;
    server: Server;
    uiToken: string;
    setMcpEnabled: (enabled: boolean) => void;
  }>((resolve, reject) => {
    const srv = app.listen(targetPort, BIND_HOST, () => {
      const addr = srv.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : targetPort;
      activeBoundPort = boundPort;
      console.log(`PhotoClip Pro running on http://${BIND_HOST === "0.0.0.0" ? "localhost" : BIND_HOST}:${boundPort}`);
      resolve({
        port: boundPort,
        server: srv,
        uiToken: mcpHub.getUiToken(),
        setMcpEnabled: mcpHub.setEnabled,
      });
    });
    srv.on("close", () => {
      mcpHub.cleanup();
    });
    srv.on("error", (err) => {
      mcpHub.cleanup();
      reject(err);
    });
    const onSig = () => {
      mcpHub.cleanup();
    };
    process.once("SIGINT", onSig);
    process.once("SIGTERM", onSig);
  });
}

if (process.env.PHOTOCLIP_EMBEDDED !== "1") {
  startServer();
}
