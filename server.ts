import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.NODE_ENV === "production" ? Number(process.env.PORT || 3000) : 3000;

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
    const message = err instanceof Error ? err.message : "Nie udało się połączyć z API AI.";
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
    console.error("[/api/ai/create-image]", err);
    let userMsg = rawMsg;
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
      userMsg = `Model gemini-nano-banana-2.1 nie jest dostępny dla bieżącego klucza API (${rawMsg}).`;
    }
    return res.status(status).json({ error: userMsg });
  }
});

// 1. Face Landmark Zone Detection for CapCut-style Face Retouch
app.post("/api/ai/detect-face", async (req, res) => {
  try {
    const { imageDataUrl } = req.body as { imageDataUrl?: string };
    if (!imageDataUrl) {
      return res.status(400).json({ error: "Brak obrazu do analizy twarzy." });
    }
    const { mimeType, data } = parseDataUrl(imageDataUrl);
    const ai = getGeminiClient();

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: {
        parts: [
          { inlineData: { mimeType, data } },
          {
            text: "Analyze this photo and detect the primary human face for portrait retouching. Return normalized coordinates from 0.0 to 1.0 relative to image width (x) and height (y). If no human face is clearly visible, set detected to false.",
          },
        ],
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detected: { type: Type.BOOLEAN },
            faceCenterX: { type: Type.NUMBER, description: "0..1 center X of face" },
            faceCenterY: { type: Type.NUMBER, description: "0..1 center Y of face" },
            faceRadiusX: { type: Type.NUMBER, description: "0..0.5 horizontal half-width of face oval" },
            faceRadiusY: { type: Type.NUMBER, description: "0..0.5 vertical half-height of face oval" },
            leftEyeX: { type: Type.NUMBER, description: "0..1 viewer-left eye center X" },
            leftEyeY: { type: Type.NUMBER, description: "0..1 viewer-left eye center Y" },
            rightEyeX: { type: Type.NUMBER, description: "0..1 viewer-right eye center X" },
            rightEyeY: { type: Type.NUMBER, description: "0..1 viewer-right eye center Y" },
            eyeRadius: { type: Type.NUMBER, description: "0..0.15 eye radius relative to image width" },
            noseX: { type: Type.NUMBER, description: "0..1 nose tip center X" },
            noseY: { type: Type.NUMBER, description: "0..1 nose tip center Y" },
            mouthX: { type: Type.NUMBER, description: "0..1 mouth center X" },
            mouthY: { type: Type.NUMBER, description: "0..1 mouth center Y" },
            mouthWidth: { type: Type.NUMBER, description: "0..0.3 mouth horizontal width" },
            mouthHeight: { type: Type.NUMBER, description: "0..0.15 mouth vertical height" },
            chinY: { type: Type.NUMBER, description: "0..1 bottom of chin Y" },
          },
          required: [
            "detected",
            "faceCenterX",
            "faceCenterY",
            "faceRadiusX",
            "faceRadiusY",
            "leftEyeX",
            "leftEyeY",
            "rightEyeX",
            "rightEyeY",
            "eyeRadius",
            "noseX",
            "noseY",
            "mouthX",
            "mouthY",
            "mouthWidth",
            "mouthHeight",
            "chinY",
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? "{}").trim());
    return res.json(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Błąd analizy twarzy AI";
    console.error("[/api/ai/detect-face]", err);
    return res.status(500).json({ error: message });
  }
});

// 2. Canva-style Layer & Text Extraction analysis
app.post("/api/ai/extract-layers", async (req, res) => {
  try {
    const { imageDataUrl } = req.body as { imageDataUrl?: string };
    if (!imageDataUrl) {
      return res.status(400).json({ error: "Brak obrazu do wyodrębnienia warstw." });
    }
    const { mimeType, data } = parseDataUrl(imageDataUrl);
    const ai = getGeminiClient();

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: {
        parts: [
          { inlineData: { mimeType, data } },
          {
            text: "Analyze this photograph like Canva Magic Grab. Identify: 1) The primary foreground subject label in Polish (e.g. 'Postać', 'Produkt', 'Kobieta w marynarce') and normalized bounding box. 2) Any secondary distinct objects (up to 3) with Polish labels and normalized bounding boxes (x, y, w, h in 0..1). 3) Any readable text visible inside the image (signs, captions, headlines) with exact text, normalized box, hex color, and whether it is bold. 4) Dominant background color hex.",
          },
        ],
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subjectLabel: { type: Type.STRING },
            subjectBox: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                w: { type: Type.NUMBER },
                h: { type: Type.NUMBER },
              },
              required: ["x", "y", "w", "h"],
            },
            backgroundHex: { type: Type.STRING },
            secondaryObjects: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  w: { type: Type.NUMBER },
                  h: { type: Type.NUMBER },
                },
                required: ["label", "x", "y", "w", "h"],
              },
            },
            detectedTexts: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  w: { type: Type.NUMBER },
                  h: { type: Type.NUMBER },
                  color: { type: Type.STRING },
                  bold: { type: Type.BOOLEAN },
                },
                required: ["text", "x", "y", "w", "h", "color", "bold"],
              },
            },
          },
          required: ["subjectLabel", "subjectBox", "backgroundHex", "secondaryObjects", "detectedTexts"],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? "{}").trim());
    return res.json(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Błąd wyodrębniania warstw";
    console.error("[/api/ai/extract-layers]", err);
    return res.status(500).json({ error: message });
  }
});

// 3. Precision Polygon Contour Assist (fallback if browser ONNX model is blocked offline)
app.post("/api/ai/segment-contour", async (req, res) => {
  try {
    const { imageDataUrl } = req.body as { imageDataUrl?: string };
    if (!imageDataUrl) {
      return res.status(400).json({ error: "Brak obrazu do segmentacji." });
    }
    const { mimeType, data } = parseDataUrl(imageDataUrl);
    const ai = getGeminiClient();

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: {
        parts: [
          { inlineData: { mimeType, data } },
          {
            text: "Trace a tight, accurate clockwise polygon contour around the primary foreground person or main subject in this photo for background removal. Return 32 to 48 normalized vertices [x, y] in 0.0..1.0 closely hugging the head, hair, shoulders, arms, and body silhouette.",
          },
        ],
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            polygon: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                },
                required: ["x", "y"],
              },
            },
          },
          required: ["polygon"],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? "{}").trim());
    return res.json(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Błąd konturu AI";
    console.error("[/api/ai/segment-contour]", err);
    return res.status(500).json({ error: message });
  }
});

// 4. Lightroom Auto Tone AI recommendation
app.post("/api/ai/auto-grade", async (req, res) => {
  try {
    const { imageDataUrl } = req.body as { imageDataUrl?: string };
    if (!imageDataUrl) {
      return res.status(400).json({ error: "Brak obrazu do analizy tonacji." });
    }
    const { mimeType, data } = parseDataUrl(imageDataUrl);
    const ai = getGeminiClient();

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: {
        parts: [
          { inlineData: { mimeType, data } },
          {
            text: "Act as a senior Adobe Lightroom colorist. Analyze this image's exposure, white balance, dynamic range, and saturation, and return balanced, natural, professional Lightroom Develop adjustments. Keep values tasteful and realistic.",
          },
        ],
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            temperature: { type: Type.NUMBER, description: "-35 to 35" },
            tint: { type: Type.NUMBER, description: "-20 to 20" },
            exposure: { type: Type.NUMBER, description: "-1.0 to 1.0" },
            contrast: { type: Type.NUMBER, description: "-30 to 40" },
            highlights: { type: Type.NUMBER, description: "-60 to 40" },
            shadows: { type: Type.NUMBER, description: "-30 to 60" },
            whites: { type: Type.NUMBER, description: "-30 to 35" },
            blacks: { type: Type.NUMBER, description: "-35 to 25" },
            clarity: { type: Type.NUMBER, description: "0 to 30" },
            dehaze: { type: Type.NUMBER, description: "0 to 20" },
            vibrance: { type: Type.NUMBER, description: "-10 to 35" },
            saturation: { type: Type.NUMBER, description: "-15 to 20" },
            summary: { type: Type.STRING, description: "Short 1-sentence Polish summary of adjustment" },
          },
          required: [
            "temperature",
            "tint",
            "exposure",
            "contrast",
            "highlights",
            "shadows",
            "whites",
            "blacks",
            "clarity",
            "dehaze",
            "vibrance",
            "saturation",
            "summary",
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? "{}").trim());
    return res.json(parsed);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Błąd Auto Tonacji AI";
    console.error("[/api/ai/auto-grade]", err);
    return res.status(500).json({ error: message });
  }
});

async function startServer() {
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
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`PhotoClip Pro running on http://localhost:${PORT}`);
  });
}

startServer();
