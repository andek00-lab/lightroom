import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { ADJUSTMENT_BOUNDS, NumericAdjustmentKey } from "../src/shared/mcpContract";
import { ANDY_EXECUTION_SECONDS, AndyInterpretAppContext } from "../src/shared/andyEngineContract";
import { AndyEngineClient, AndyEngineClientError } from "./andyEngineClient";

const NUMERIC_KEYS = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];

const ConfigUpdateSchema = z
  .object({
    engineUrl: z.string().trim().min(1).max(200).optional(),
    token: z.string().trim().min(1).max(512).optional(),
    clearToken: z.boolean().optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
    diagnosticsEnabled: z.boolean().optional(),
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

const PhotographyContextSchema = z
  .object({
    analysis_scope: z.literal("histogram_and_metadata_only"),
    image_attached: z.literal(false),
    histogram_summary: z
      .object({
        available: z.boolean(),
        avg_brightness_pct: z.number().finite().min(0).max(100),
        shadow_clipping_pct: z.number().finite().min(0).max(100),
        highlight_clipping_pct: z.number().finite().min(0).max(100),
        dark_pixels_pct: z.number().finite().min(0).max(100),
        midtone_pixels_pct: z.number().finite().min(0).max(100),
        bright_pixels_pct: z.number().finite().min(0).max(100),
        tonal_balance: z.enum([
          "underexposed",
          "balanced",
          "overexposed",
          "high_contrast",
          "low_contrast",
          "unknown",
        ]),
        color_balance_hint: z.enum([
          "neutral",
          "warm_cast",
          "cool_cast",
          "unknown",
        ]),
      })
      .strict(),
    composition: z
      .object({
        width: z.number().int().min(1),
        height: z.number().int().min(1),
        orientation: z.enum(["portrait", "landscape", "square"]),
        template_id: z.string().min(1).max(120),
        has_background_cutout: z.boolean(),
        layer_count: z.number().int().min(0),
        text_layer_count: z.number().int().min(0).optional(),
        layer_roles: z.array(z.string().max(64)).max(64).optional(),
        studio_lights_count: z.number().int().min(0),
        adjustment_masks_count: z.number().int().min(0),
      })
      .strict(),
    face_detection: z
      .object({
        detected: z.boolean(),
        face_count: z.number().int().min(0),
        primary_face_coverage_pct: z.number().finite().min(0).max(100).nullable(),
        face_center_x: z.number().finite().min(0).max(1).nullable().optional(),
        face_center_y: z.number().finite().min(0).max(1).nullable().optional(),
        retouch_enabled: z.boolean(),
      })
      .strict(),
  })
  .strict();

const AppContextInputSchema = z
  .object({
    current_adjustments: CurrentAdjustmentsSchema,
    photography_context: PhotographyContextSchema,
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
        assistant_role: z.literal("autonomous_photography_assistant"),
        v1_executable_tools: z.array(z.string()),
        modes: z.object({ set: z.string(), delta: z.string() }).strict(),
        vignette_direction: z
          .object({
            negative: z.string(),
            positive: z.string(),
            verified_in: z.string(),
          })
          .strict(),
        prohibited_in_v1: z.array(z.string()),
        decision_policy: z
          .object({
            qualitative_commands: z.string(),
            numeric_commands: z.string(),
            history_commands: z.string(),
            ambiguous_or_out_of_scope: z.string(),
            vision_honesty_rule: z.string(),
          })
          .strict(),
        intensity_scale: z
          .object({
            subtle: z.string(),
            moderate: z.string(),
            strong: z.string(),
          })
          .strict(),
        response_format: z
          .object({
            contract: z.literal("text.interpret_command"),
            return_only_json: z.literal(true),
            required_top_level_fields: z.array(z.string()),
            action_item_shape: z
              .object({
                required_fields: z.array(z.string()),
                forbidden_field_aliases: z.array(z.string()),
              })
              .strict(),
            allowed_action_names: z.array(z.enum(["apply_adjustments", "undo", "redo"])),
            executed_must_be: z.literal(false),
            strict_note: z.string(),
          })
          .strict(),
        examples: z.array(
          z
            .object({
              command: z.string(),
              response: z
                .object({
                  intent: z.string(),
                  needs_clarification: z.literal(false),
                  clarification_question: z.null(),
                  proposed_actions: z.array(
                    z
                      .object({
                        name: z.enum(["apply_adjustments", "undo", "redo"]),
                        arguments: z.record(z.string(), z.unknown()),
                      })
                      .strict()
                  ),
                  executed: z.literal(false),
                })
                .strict(),
            })
            .strict()
        ),
        rules: z.array(z.string()),
      })
      .strict(),
  })
  .strict();

const InterpretRequestSchema = z
  .object({
    command: z.string().trim().min(1, "Wpisz polecenie fotograficzne.").max(800),
    appContext: AppContextInputSchema,
    timeoutSeconds: z.number().int().min(5).max(ANDY_EXECUTION_SECONDS).optional(),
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
    if (err.httpStatus === 429 && err.retryAfterSeconds) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
    }
    return res.status(err.httpStatus).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.zodErrors ? { zodErrors: err.zodErrors } : {}),
        ...(err.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: err.retryAfterSeconds }
          : {}),
        ...(err.rateLimitKind !== undefined
          ? { rateLimitKind: err.rateLimitKind }
          : {}),
        ...(err.diagnosticReport !== undefined
          ? { diagnosticReport: err.diagnosticReport }
          : {}),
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

  // 1. Live Engine / RBAC / Routing readiness status (cached 20s + single-flight; never returns Bearer token)
  app.get("/api/andy/status", ...guard, async (req, res) => {
    try {
      const forceRefresh = req.query.force === "1" || req.query.force === "true";
      const status = await client.getStatus({ forceRefresh });
      return res.json(status);
    } catch (err) {
      return sendAndyError(res, err);
    }
  });

  // 2. Configure Engine URL / Bearer token / model / RAM diagnostics toggle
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
      const d = parsed.data;
      const isDiagnosticsOnly =
        d.diagnosticsEnabled !== undefined &&
        d.engineUrl === undefined &&
        d.token === undefined &&
        d.clearToken === undefined &&
        d.modelId === undefined;

      client.updateConfig(d);
      if (isDiagnosticsOnly) {
        return res.json(client.getStatusSnapshotWithoutEngineProbe());
      }
      const status = await client.getStatus({ forceRefresh: true });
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

  // 7. Retrieve last in-memory sanitized pre-Zod diagnostic report (only when diagnosticsEnabled=true)
  app.get("/api/andy/diagnostic", ...guard, async (_req, res) => {
    return res.json({
      ok: true,
      report: client.getLastDiagnosticReport(),
    });
  });

  return client;
}
