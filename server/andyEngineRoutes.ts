import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { ADJUSTMENT_BOUNDS, NumericAdjustmentKey } from "../src/shared/mcpContract";
import { AndyInterpretAppContext } from "../src/shared/andyEngineContract";
import { AndyEngineClient, AndyEngineClientError } from "./andyEngineClient";

const NUMERIC_KEYS = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];

const ConfigUpdateSchema = z
  .object({
    engineUrl: z.string().trim().min(1).max(200).optional(),
    token: z.string().trim().min(1).max(512).optional(),
    clearToken: z.boolean().optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

const CurrentAdjustmentsSchema = z
  .object({
    ...(Object.fromEntries(
      NUMERIC_KEYS.map((k) => [k, z.number().finite()])
    ) as Record<NumericAdjustmentKey, z.ZodNumber>),
    blackAndWhite: z.boolean(),
  })
  .strict();

const AppContextInputSchema = z
  .object({
    project_id: z.string().trim().min(1).max(120),
    project_name: z.string().trim().min(1).max(200),
    active_photo_name: z.string().trim().max(240).nullable(),
    current_adjustments: CurrentAdjustmentsSchema,
    adjustment_bounds: z.record(z.string(), z.unknown()),
    history: z
      .object({
        can_undo: z.boolean(),
        can_redo: z.boolean(),
        history_index: z.number().int().min(-1),
        history_length: z.number().int().min(0),
      })
      .strict(),
    semantic_instructions: z
      .object({
        language: z.literal("pl"),
        modes: z.object({ set: z.string(), delta: z.string() }).strict(),
        vignette_direction: z
          .object({
            negative: z.string(),
            positive: z.string(),
            verified_in: z.string(),
          })
          .strict(),
        prohibited_in_v1: z.array(z.string()),
        rules: z.array(z.string()),
      })
      .strict(),
  })
  .strict();

const InterpretRequestSchema = z
  .object({
    command: z.string().trim().min(1, "Wpisz polecenie fotograficzne.").max(800),
    appContext: AppContextInputSchema,
    timeoutSeconds: z.number().int().min(5).max(180).optional(),
  })
  .strict();

const JobIdParamSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/, "Nieprawidłowy identyfikator zadania.");

export interface AndyEngineRoutesOptions {
  uiAuthMiddlewares: Array<(req: Request, res: Response, next: NextFunction) => unknown>;
  client?: AndyEngineClient;
}

function sendAndyError(res: Response, err: unknown) {
  if (err instanceof AndyEngineClientError) {
    return res.status(err.httpStatus).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
      },
    });
  }
  const message =
    err instanceof Error ? err.message : "Nieznany błąd komunikacji z Andy AI Engine.";
  return res.status(500).json({
    ok: false,
    error: {
      code: "INTERNAL_ERROR",
      message,
    },
  });
}

export function attachAndyEngineRoutes(
  app: Express,
  opts: AndyEngineRoutesOptions
): AndyEngineClient {
  const client = opts.client ?? new AndyEngineClient();
  const guard = opts.uiAuthMiddlewares;

  // 1. Live Engine / RBAC / Routing readiness status (never returns Bearer token)
  app.get("/api/andy/status", ...guard, async (_req, res) => {
    try {
      const status = await client.getStatus();
      return res.json(status);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 2. Configure Engine URL / Bearer token / model (persisted via Electron safeStorage if available)
  app.post("/api/andy/config", ...guard, async (req, res) => {
    const parsed = ConfigUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "Nieprawidłowe parametry konfiguracji Andy AI.",
        },
      });
    }

    try {
      client.updateConfig(parsed.data);
      const status = await client.getStatus();
      return res.json(status);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 3. Submit asynchronous interpretation job (preferred production flow supporting real cancel)
  app.post("/api/andy/jobs", ...guard, async (req, res) => {
    const parsed = InterpretRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "Nieprawidłowe dane żądania interpretacji.",
        },
      });
    }

    try {
      const job = await client.submitInterpretJob({
        command: parsed.data.command,
        appContext: parsed.data.appContext as AndyInterpretAppContext,
        timeoutSeconds: parsed.data.timeoutSeconds,
      });
      return res.json(job);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 4. Poll async job status & fetch/validate /result when completed
  app.get("/api/andy/jobs/:jobId", ...guard, async (req, res) => {
    const jobIdParsed = JobIdParamSchema.safeParse(req.params.jobId);
    if (!jobIdParsed.success) {
      return res.status(400).json({
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "Nieprawidłowy identyfikator zadania." },
      });
    }

    try {
      const poll = await client.pollInterpretJob(jobIdParsed.data);
      return res.json(poll);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 5. Real job cancellation on Engine (strictly scoped to jobs created by lumina)
  app.post("/api/andy/jobs/:jobId/cancel", ...guard, async (req, res) => {
    const jobIdParsed = JobIdParamSchema.safeParse(req.params.jobId);
    if (!jobIdParsed.success) {
      return res.status(400).json({
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "Nieprawidłowy identyfikator zadania." },
      });
    }

    try {
      const cancelled = await client.cancelInterpretJob(jobIdParsed.data);
      return res.json(cancelled);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 6. Diagnostic synchronous inference endpoint (/api/v1/inference)
  app.post("/api/andy/test-sync", ...guard, async (req, res) => {
    const parsed = InterpretRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "Nieprawidłowe dane testu diagnostycznego.",
        },
      });
    }

    try {
      const result = await client.runSyncInterpretTest({
        command: parsed.data.command,
        appContext: parsed.data.appContext as AndyInterpretAppContext,
        timeoutSeconds: parsed.data.timeoutSeconds,
      });
      return res.json(result);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  return client;
}
