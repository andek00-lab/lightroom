import {
  ADJUSTMENT_BOUNDS,
  ApplyAdjustmentsInput,
  ApplyAdjustmentsInputSchema,
  CommandErrorCode,
  CommandSource,
  EmptyInputSchema,
  GetImagePreviewInput,
  GetImagePreviewInputSchema,
  MCP_TOOL_NAMES,
  McpActiveProjectOutput,
  McpApplyAdjustmentsOutput,
  McpAuditEntry,
  McpBridgeSettings,
  McpCapabilitiesOutput,
  McpEditorSettingsOutput,
  McpHistogramOutput,
  McpHistoryActionOutput,
  McpImagePreviewOutput,
  McpPendingApproval,
  McpToolName,
  NumericAdjustmentKey,
} from '../shared/mcpContract';
import { DEFAULT_LIGHTROOM } from '../data/presets';
import {
  BackgroundSettings,
  EditorLayer,
  FaceLandmarks,
  FaceRetouchSettings,
  HistogramData,
  LightroomSettings,
  SamplePhoto,
} from '../types/editor';

export class CommandExecutionError extends Error {
  readonly code: CommandErrorCode;
  readonly details?: unknown;

  constructor(code: CommandErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'CommandExecutionError';
    this.code = code;
    this.details = details;
  }
}

export interface EditorRuntimeStateView {
  projectId: string;
  projectName: string;
  stateRevision?: number;
  activePhoto: SamplePhoto | null;
  templateId: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  canUndo: boolean;
  canRedo: boolean;
  historyLength: number;
  historyIndex: number;
  renderedCanvas: HTMLCanvasElement | null;
  histogram: HistogramData;
  landmarks?: FaceLandmarks;
}

export interface EditorCommandHost {
  getState: () => EditorRuntimeStateView;
  getMcpSettings: () => McpBridgeSettings;
  approveProject: (projectId: string) => void;
  setPreviewConsent: (allowed: boolean) => void;
  applyLightroomAtomic: (nextLightroom: LightroomSettings) => void;
  performUndo: () => boolean;
  performRedo: () => boolean;
  requestUserApproval: (
    pending: McpPendingApproval,
    signal?: AbortSignal
  ) => Promise<boolean>;
  appendAuditEntry: (entry: McpAuditEntry) => void;
  computeHistogramFromCanvas?: (canvas: HTMLCanvasElement) => HistogramData;
}

export interface ExpectedProjectStateGuard {
  projectId: string;
  stateRevision: number;
  historyIndex: number;
}

export interface CommandExecuteOptions {
  source: CommandSource;
  actor?: string;
  requestId?: string;
  expectedState?: ExpectedProjectStateGuard;
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
  skipApproval?: boolean;
}

export interface CommandResult<T = unknown> {
  ok: true;
  tool: McpToolName;
  result: T;
  durationMs: number;
  undoStepCreated: boolean;
}

const NUMERIC_KEYS = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];

function clampToBounds(key: NumericAdjustmentKey, val: number): number {
  const b = ADJUSTMENT_BOUNDS[key];
  const clamped = Math.max(b.min, Math.min(b.max, val));
  return b.step < 1 ? Math.round(clamped * 100) / 100 : Math.round(clamped);
}

export function extractEditableAdjustments(
  lr: LightroomSettings
): McpEditorSettingsOutput['adjustments'] {
  return {
    temperature: lr.temperature,
    tint: lr.tint,
    exposure: lr.exposure,
    contrast: lr.contrast,
    highlights: lr.highlights,
    shadows: lr.shadows,
    whites: lr.whites,
    blacks: lr.blacks,
    texture: lr.texture,
    clarity: lr.clarity,
    dehaze: lr.dehaze,
    vibrance: lr.vibrance,
    saturation: lr.saturation,
    desaturation: lr.desaturation,
    blackAndWhite: lr.blackAndWhite,
    sharpening: lr.sharpening,
    noiseReduction: lr.noiseReduction,
    vignette: lr.vignette,
    grain: lr.grain,
  };
}

function summarizeAdjustmentsInput(input: ApplyAdjustmentsInput): string[] {
  const lines: string[] = [];
  if (input.reset) {
    lines.push('Reset parametrów korekcji do wartości domyślnych');
  }
  const modeSuffix = input.mode === 'delta' ? ' (relatywnie)' : '';
  for (const key of NUMERIC_KEYS) {
    const v = input[key];
    if (typeof v === 'number') {
      const sign = input.mode === 'delta' && v > 0 ? '+' : '';
      lines.push(`${ADJUSTMENT_BOUNDS[key].label}: ${sign}${v}${modeSuffix}`);
    }
  }
  if (typeof input.blackAndWhite === 'boolean') {
    lines.push(`Czarno-białe: ${input.blackAndWhite ? 'Włączone' : 'Wyłączone'}`);
  }
  if (input.reason) {
    lines.push(`Powód: ${input.reason}`);
  }
  return lines;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CommandExecutionError('CANCELLED', 'Operacja została anulowana.');
  }
}

function computeHistogramStats(hist: HistogramData): {
  avgBrightnessPct: number;
  shadowClippingPct: number;
  highlightClippingPct: number;
} {
  let sum = 0;
  let total = 0;
  const n = hist.luma.length;
  for (let i = 0; i < n; i++) {
    const w = hist.luma[i] || 0;
    sum += w * (i / Math.max(1, n - 1));
    total += w;
  }
  const avgBrightnessPct = total > 0 ? Math.round((sum / total) * 1000) / 10 : 0;
  const shadowVal = total > 0 ? ((hist.luma[0] || 0) / total) * 100 : 0;
  const highlightVal = total > 0 ? ((hist.luma[n - 1] || 0) / total) * 100 : 0;
  return {
    avgBrightnessPct,
    shadowClippingPct: Math.round(shadowVal * 10) / 10,
    highlightClippingPct: Math.round(highlightVal * 10) / 10,
  };
}

export class LuminaCommandEngine {
  private readonly host: EditorCommandHost;
  private readonly executedAndyRequestIds = new Set<string>();

  constructor(host: EditorCommandHost) {
    this.host = host;
  }

  getState(): EditorRuntimeStateView {
    return this.host.getState();
  }

  private assertExpectedStateFresh(
    expectedState: ExpectedProjectStateGuard | undefined,
    st: EditorRuntimeStateView
  ): void {
    if (!expectedState) return;
    if (st.projectId !== expectedState.projectId) {
      throw new CommandExecutionError(
        'STALE_STATE',
        'Aktywny projekt został zmieniony w trakcie przetwarzania polecenia Andy AI. Ponów interpretację dla bieżącego projektu.'
      );
    }
    if (
      typeof st.stateRevision === 'number' &&
      st.stateRevision !== expectedState.stateRevision
    ) {
      throw new CommandExecutionError(
        'STALE_STATE',
        'Parametry zdjęcia zostały ręcznie zmienione przed zatwierdzeniem propozycji Andy AI. Ponów interpretację.'
      );
    }
    if (st.historyIndex !== expectedState.historyIndex) {
      throw new CommandExecutionError(
        'STALE_STATE',
        'Historia edycji (Undo/Redo) uległa zmianie przed zatwierdzeniem propozycji Andy AI. Ponów interpretację.'
      );
    }
  }

  private ensureAndyRequestNotExecuted(opts: CommandExecuteOptions): void {
    if (opts.source !== 'andy' || !opts.requestId) return;
    if (this.executedAndyRequestIds.has(opts.requestId)) {
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Żądanie ${opts.requestId} zostało już wcześniej wykonane.`
      );
    }
  }

  private markAndyRequestExecuted(opts: CommandExecuteOptions): void {
    if (opts.source !== 'andy' || !opts.requestId) return;
    this.executedAndyRequestIds.add(opts.requestId);
    if (this.executedAndyRequestIds.size > 500) {
      const oldest = this.executedAndyRequestIds.values().next().value;
      if (oldest) this.executedAndyRequestIds.delete(oldest);
    }
  }

  private recordAudit(
    tool: McpToolName,
    opts: CommandExecuteOptions,
    status: McpAuditEntry['status'],
    summary: string,
    startedAt: number,
    undoStepCreated: boolean,
    errorCode?: CommandErrorCode
  ): void {
    this.host.appendAuditEntry({
      id: `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      tool,
      source: opts.source,
      actor:
        opts.actor ||
        (opts.source === 'andy'
          ? 'Andy AI (Qwen)'
          : opts.source === 'mcp'
            ? 'Klient MCP'
            : 'Interfejs UI'),
      status,
      summary,
      undoStepCreated,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      errorCode,
    });
  }

  private async ensureMcpProjectAuthorized(
    tool: McpToolName,
    opts: CommandExecuteOptions
  ): Promise<void> {
    if (opts.source === 'andy') {
      const st = this.host.getState();
      if (!st.projectId) {
        throw new CommandExecutionError(
          'NO_ACTIVE_PROJECT',
          'Brak aktywnego projektu w edytorze.'
        );
      }
      this.ensureAndyRequestNotExecuted(opts);
      this.assertExpectedStateFresh(opts.expectedState, st);
      return;
    }
    if (opts.source !== 'mcp') return;
    const mcp = this.host.getMcpSettings();
    if (!mcp.enabled) {
      throw new CommandExecutionError(
        'MCP_DISABLED',
        'Integracja MCP jest wyłączona w Ustawieniach aplikacji Lumina.'
      );
    }

    if (tool === 'get_capabilities') {
      return;
    }

    const st = this.host.getState();
    if (!st.projectId) {
      throw new CommandExecutionError('NO_ACTIVE_PROJECT', 'Brak aktywnego projektu w edytorze.');
    }

    if (!mcp.approvedProjectIds.includes(st.projectId)) {
      if (opts.skipApproval) {
        throw new CommandExecutionError(
          'PROJECT_NOT_APPROVED',
          `Projekt „${st.projectName}” (${st.projectId}) nie został zatwierdzony dla klientów MCP.`
        );
      }
      const approved = await this.host.requestUserApproval(
        {
          id: `apr-${Date.now().toString(36)}`,
          tool,
          title: 'Autoryzacja dostępu do projektu MCP',
          description: `Klient AI (${opts.actor || 'MCP'}) prosi o dostęp do odczytu/edycji bieżącego projektu.`,
          projectId: st.projectId,
          projectName: st.projectName,
          kind: 'project-access',
          payloadSummary: [
            `Projekt: ${st.projectName}`,
            `Żądane narzędzie: ${tool}`,
            'Pliki źródłowe pozostają chronione przed nadpisaniem.',
          ],
          createdAt: Date.now(),
        },
        opts.signal
      );
      throwIfAborted(opts.signal);
      if (!approved) {
        throw new CommandExecutionError(
          'PROJECT_NOT_APPROVED',
          'Użytkownik odrzucił dostęp klienta MCP do aktywnego projektu.'
        );
      }
      this.host.approveProject(st.projectId);
    }
  }

  async execute(
    tool: McpToolName,
    rawArgs: unknown,
    opts: CommandExecuteOptions
  ): Promise<CommandResult> {
    const startedAt = performance.now();
    let undoStepCreated = false;

    try {
      throwIfAborted(opts.signal);
      opts.onProgress?.(5, 'Weryfikacja uprawnień');

      await this.ensureMcpProjectAuthorized(tool, opts);
      throwIfAborted(opts.signal);

      opts.onProgress?.(20, 'Walidacja parametrów');
      const normalizedArgs = rawArgs === undefined || rawArgs === null ? {} : rawArgs;

      let result: unknown;
      let summary = '';

      switch (tool) {
        case 'get_capabilities': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Nieprawidłowe argumenty dla get_capabilities.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          const mcp = this.host.getMcpSettings();
          const out: McpCapabilitiesOutput = {
            appName: 'PhotoClip Pro (Lumina Studio)',
            protocol: 'mcp',
            bridgeVersion: '1.0.0',
            tools: [...MCP_TOOL_NAMES],
            transports: mcp.httpTransportEnabled
              ? ['stdio', 'streamable-http']
              : ['stdio'],
            security: {
              enabledByDefault: false,
              loopbackOnly: true,
              sourceFilesProtected: true,
              singleUndoStepPerTransaction: true,
              projectApproved: mcp.approvedProjectIds.includes(st.projectId),
              imagePreviewConsented: mcp.allowImagePreview,
              requireWriteApproval: mcp.requireWriteApproval,
            },
            adjustmentBounds: ADJUSTMENT_BOUNDS,
          };
          result = out;
          summary = 'Odczytano możliwości i politykę bezpieczeństwa bridge';
          break;
        }

        case 'get_active_project': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Nieprawidłowe argumenty dla get_active_project.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          const out: McpActiveProjectOutput = {
            projectId: st.projectId,
            projectName: st.projectName,
            activePhotoId: st.activePhoto?.id ?? null,
            activePhotoName: st.activePhoto?.name ?? null,
            templateId: st.templateId,
            canvasWidth: st.canvasWidth,
            canvasHeight: st.canvasHeight,
            layerCount: st.layers.length,
            layers: st.layers.map((l) => ({
              id: l.id,
              name: l.name,
              type: l.type,
              visible: l.visible,
              locked: l.locked,
            })),
            history: {
              canUndo: st.canUndo,
              canRedo: st.canRedo,
              historyLength: st.historyLength,
              historyIndex: st.historyIndex,
            },
            sourceFilesProtected: true,
          };
          result = out;
          summary = `Odczytano stan projektu „${st.projectName}” (${st.canvasWidth}×${st.canvasHeight})`;
          break;
        }

        case 'get_editor_settings': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Nieprawidłowe argumenty dla get_editor_settings.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          const out: McpEditorSettingsOutput = {
            templateId: st.templateId,
            backgroundMode: st.background.mode,
            retouchEnabled: st.retouch.enabled,
            adjustments: extractEditableAdjustments(st.lightroom),
            studioLightsCount: st.lightroom.studioLights?.length ?? 0,
            adjustmentMasksCount: st.lightroom.adjustmentMasks?.length ?? 0,
          };
          result = out;
          summary = `Odczytano ustawienia wywoływania (Ekspozycja ${st.lightroom.exposure} EV)`;
          break;
        }

        case 'get_histogram': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Nieprawidłowe argumenty dla get_histogram.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          const hist =
            st.renderedCanvas && this.host.computeHistogramFromCanvas
              ? this.host.computeHistogramFromCanvas(st.renderedCanvas)
              : st.histogram;
          const stats = computeHistogramStats(hist);
          const out: McpHistogramOutput = {
            width: st.renderedCanvas?.width ?? st.canvasWidth,
            height: st.renderedCanvas?.height ?? st.canvasHeight,
            bins: hist.luma.length,
            ...stats,
            histogram: hist,
          };
          result = out;
          summary = `Odczytano histogram (${stats.avgBrightnessPct}% średniej jasności)`;
          break;
        }

        case 'get_image_preview': {
          const parsed = GetImagePreviewInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Nieprawidłowe parametry dla get_image_preview.',
              parsed.error.flatten()
            );
          }
          const mcp = this.host.getMcpSettings();
          if (opts.source === 'mcp' && !mcp.allowImagePreview) {
            if (opts.skipApproval) {
              throw new CommandExecutionError(
                'PREVIEW_CONSENT_REQUIRED',
                'Przesyłanie podglądu obrazu wymaga zgody użytkownika w Ustawieniach MCP.'
              );
            }
            const stPre = this.host.getState();
            const consented = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'get_image_preview',
                title: 'Zgoda na przesłanie podglądu zdjęcia',
                description:
                  'Klient MCP chce pobrać pomniejszony podgląd aktualnego płótna.',
                projectId: stPre.projectId,
                projectName: stPre.projectName,
                kind: 'image-preview',
                payloadSummary: [
                  `Maks. bok: ${parsed.data.maxDimension ?? 768} px`,
                  `Format: ${(parsed.data.format ?? 'jpeg').toUpperCase()}`,
                ],
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!consented) {
              throw new CommandExecutionError(
                'PREVIEW_CONSENT_REQUIRED',
                'Użytkownik nie wyraził zgody na przesłanie podglądu zdjęcia.'
              );
            }
            this.host.setPreviewConsent(true);
          }

          opts.onProgress?.(60, 'Renderowanie podglądu');
          const st = this.host.getState();
          const canvas = st.renderedCanvas;
          if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
            throw new CommandExecutionError(
              'NO_ACTIVE_PROJECT',
              'Brak wyrenderowanego płótna do wygenerowania podglądu.'
            );
          }

          const input: GetImagePreviewInput = parsed.data;
          const maxDim = input.maxDimension ?? 768;
          const format = input.format ?? 'jpeg';
          const quality = input.quality ?? 0.84;

          const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
          const tw = Math.max(1, Math.round(canvas.width * scale));
          const th = Math.max(1, Math.round(canvas.height * scale));

          const tmp = document.createElement('canvas');
          tmp.width = tw;
          tmp.height = th;
          const tctx = tmp.getContext('2d');
          if (!tctx) {
            throw new CommandExecutionError(
              'EXECUTION_ERROR',
              'Nie udało się utworzyć bufora podglądu Canvas 2D.'
            );
          }
          tctx.drawImage(canvas, 0, 0, tw, th);
          const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
          const dataUrl =
            format === 'png'
              ? tmp.toDataURL('image/png')
              : tmp.toDataURL('image/jpeg', quality);
          const commaIdx = dataUrl.indexOf(',');
          const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
          const approxBytes = Math.floor((dataBase64.length * 3) / 4);

          const out: McpImagePreviewOutput = {
            mimeType,
            width: tw,
            height: th,
            dataBase64,
            byteLength: approxBytes,
          };
          result = out;
          summary = `Przekazano podgląd ${tw}×${th} (${mimeType})`;
          break;
        }

        case 'apply_adjustments': {
          const parsed = ApplyAdjustmentsInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              parsed.error.issues[0]?.message || 'Nieprawidłowe parametry korekcji.',
              parsed.error.flatten()
            );
          }
          const input = parsed.data;
          if (opts.source === 'andy' && input.reset) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Reset całego zestawu korekcji nie jest dozwolony dla asystenta Andy w wersji 1.0.'
            );
          }

          const st = this.host.getState();
          const mcp = this.host.getMcpSettings();

          if (opts.source === 'andy') {
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, st);
            opts.onProgress?.(40, 'Oczekiwanie na zatwierdzenie użytkownika');
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'apply_adjustments',
                source: 'andy',
                requestId: opts.requestId,
                title: 'Zatwierdź propozycję Andy AI',
                description: `Asystent Andy (Qwen) proponuje korekcje w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: summarizeAdjustmentsInput(input),
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Propozycja Andy AI została odrzucona przez użytkownika.'
              );
            }
            // Re-verify freshness & requestId AFTER async user approval
            const latestState = this.host.getState();
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, latestState);
          } else if (opts.source === 'mcp' && mcp.requireWriteApproval && !opts.skipApproval) {
            opts.onProgress?.(40, 'Oczekiwanie na potwierdzenie użytkownika');
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'apply_adjustments',
                source: 'mcp',
                title: 'Zatwierdź zmiany korekcji AI',
                description: `Klient MCP chce zastosować korekcje w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: summarizeAdjustmentsInput(input),
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Zmiana została odrzucona przez użytkownika.'
              );
            }
          }

          opts.onProgress?.(75, 'Atomowe zapisywanie zmian');
          this.markAndyRequestExecuted(opts);
          const freshBeforeApply = this.host.getState();
          const mode: 'set' | 'delta' | 'reset' = input.reset
            ? 'reset'
            : input.mode ?? 'set';

          const baseLr: LightroomSettings = input.reset
            ? {
                ...DEFAULT_LIGHTROOM,
                studioLights: freshBeforeApply.lightroom.studioLights,
                adjustmentMasks: freshBeforeApply.lightroom.adjustmentMasks,
              }
            : { ...freshBeforeApply.lightroom };

          const appliedKeys: string[] = [];
          if (input.reset) {
            appliedKeys.push('reset');
          }

          for (const key of NUMERIC_KEYS) {
            const incoming = input[key];
            if (typeof incoming === 'number') {
              const rawNext =
                mode === 'delta' ? (baseLr[key] as number) + incoming : incoming;
              (baseLr[key] as number) = clampToBounds(key, rawNext);
              appliedKeys.push(key);
            }
          }
          if (typeof input.blackAndWhite === 'boolean') {
            baseLr.blackAndWhite = input.blackAndWhite;
            appliedKeys.push('blackAndWhite');
          }

          this.host.applyLightroomAtomic(baseLr);
          undoStepCreated = true;

          const updated = this.host.getState();
          const out: McpApplyAdjustmentsOutput = {
            appliedKeys,
            mode,
            undoStepCreated: true,
            adjustments: extractEditableAdjustments(baseLr),
            history: {
              canUndo: updated.canUndo,
              canRedo: updated.canRedo,
              historyLength: updated.historyLength,
              historyIndex: updated.historyIndex,
            },
          };
          result = out;
          summary = `Zastosowano korekcje (${appliedKeys.join(', ')}) [1 krok Undo]`;
          break;
        }

        case 'undo': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Narzędzie undo nie przyjmuje argumentów.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          if (!st.canUndo) {
            throw new CommandExecutionError(
              'NO_UNDO_AVAILABLE',
              'Brak wcześniejszych kroków w historii do cofnięcia.'
            );
          }
          const mcp = this.host.getMcpSettings();
          if (opts.source === 'andy') {
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, st);
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'undo',
                source: 'andy',
                requestId: opts.requestId,
                title: 'Potwierdź cofnięcie (Undo) — Andy AI',
                description: `Asystent Andy proponuje cofnięcie ostatniego kroku w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: ['Cofnięcie ostatniej operacji w historii Undo/Redo'],
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Operacja undo została odrzucona przez użytkownika.'
              );
            }
            const latestState = this.host.getState();
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, latestState);
          } else if (opts.source === 'mcp' && mcp.requireWriteApproval && !opts.skipApproval) {
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'undo',
                source: 'mcp',
                title: 'Potwierdź cofnięcie (Undo)',
                description: `Klient MCP chce cofnąć ostatni krok w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: ['Cofnięcie ostatniej operacji w historii Undo/Redo'],
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Operacja undo została odrzucona przez użytkownika.'
              );
            }
          }

          this.markAndyRequestExecuted(opts);
          const ok = this.host.performUndo();
          if (!ok) {
            throw new CommandExecutionError(
              'NO_UNDO_AVAILABLE',
              'Nie udało się cofnąć operacji.'
            );
          }
          const after = this.host.getState();
          const out: McpHistoryActionOutput = {
            action: 'undo',
            executed: true,
            history: {
              canUndo: after.canUndo,
              canRedo: after.canRedo,
              historyLength: after.historyLength,
              historyIndex: after.historyIndex,
            },
            adjustments: extractEditableAdjustments(after.lightroom),
          };
          result = out;
          summary = `Cofnięto operację (indeks historii ${after.historyIndex}/${Math.max(0, after.historyLength - 1)})`;
          break;
        }

        case 'redo': {
          const parsed = EmptyInputSchema.safeParse(normalizedArgs);
          if (!parsed.success) {
            throw new CommandExecutionError(
              'VALIDATION_ERROR',
              'Narzędzie redo nie przyjmuje argumentów.',
              parsed.error.flatten()
            );
          }
          const st = this.host.getState();
          if (!st.canRedo) {
            throw new CommandExecutionError(
              'NO_REDO_AVAILABLE',
              'Brak kroków do ponowienia w historii.'
            );
          }
          const mcp = this.host.getMcpSettings();
          if (opts.source === 'andy') {
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, st);
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'redo',
                source: 'andy',
                requestId: opts.requestId,
                title: 'Potwierdź ponowienie (Redo) — Andy AI',
                description: `Asystent Andy proponuje ponowienie cofniętego kroku w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: ['Ponowienie kroku w historii Undo/Redo'],
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Operacja redo została odrzucona przez użytkownika.'
              );
            }
            const latestState = this.host.getState();
            this.ensureAndyRequestNotExecuted(opts);
            this.assertExpectedStateFresh(opts.expectedState, latestState);
          } else if (opts.source === 'mcp' && mcp.requireWriteApproval && !opts.skipApproval) {
            const approved = await this.host.requestUserApproval(
              {
                id: `apr-${Date.now().toString(36)}`,
                tool: 'redo',
                source: 'mcp',
                title: 'Potwierdź ponowienie (Redo)',
                description: `Klient MCP chce ponowić cofnięty krok w projekcie „${st.projectName}”.`,
                projectId: st.projectId,
                projectName: st.projectName,
                kind: 'mutation',
                payloadSummary: ['Ponowienie kroku w historii Undo/Redo'],
                createdAt: Date.now(),
              },
              opts.signal
            );
            throwIfAborted(opts.signal);
            if (!approved) {
              throw new CommandExecutionError(
                'USER_REJECTED',
                'Operacja redo została odrzucona przez użytkownika.'
              );
            }
          }

          this.markAndyRequestExecuted(opts);
          const ok = this.host.performRedo();
          if (!ok) {
            throw new CommandExecutionError(
              'NO_REDO_AVAILABLE',
              'Nie udało się ponowić operacji.'
            );
          }
          const after = this.host.getState();
          const out: McpHistoryActionOutput = {
            action: 'redo',
            executed: true,
            history: {
              canUndo: after.canUndo,
              canRedo: after.canRedo,
              historyLength: after.historyLength,
              historyIndex: after.historyIndex,
            },
            adjustments: extractEditableAdjustments(after.lightroom),
          };
          result = out;
          summary = `Ponowiono operację (indeks historii ${after.historyIndex}/${Math.max(0, after.historyLength - 1)})`;
          break;
        }

        default: {
          throw new CommandExecutionError(
            'VALIDATION_ERROR',
            `Nieznane lub nieobsługiwane polecenie: ${String(tool)}`
          );
        }
      }

      opts.onProgress?.(100, 'Zakończono');
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      if (opts.source === 'mcp' || opts.source === 'andy') {
        this.recordAudit(tool, opts, 'success', summary, startedAt, undoStepCreated);
      }

      return {
        ok: true,
        tool,
        result,
        durationMs,
        undoStepCreated,
      };
    } catch (err) {
      const cmdErr =
        err instanceof CommandExecutionError
          ? err
          : new CommandExecutionError(
              'EXECUTION_ERROR',
              err instanceof Error ? err.message : 'Nieznany błąd wykonania polecenia.'
            );
      if (opts.source === 'mcp' || opts.source === 'andy') {
        const auditStatus: McpAuditEntry['status'] =
          cmdErr.code === 'CANCELLED'
            ? 'cancelled'
            : cmdErr.code === 'USER_REJECTED' ||
              cmdErr.code === 'PROJECT_NOT_APPROVED' ||
              cmdErr.code === 'PREVIEW_CONSENT_REQUIRED' ||
              cmdErr.code === 'MCP_DISABLED' ||
              cmdErr.code === 'STALE_STATE' ||
              cmdErr.code === 'DUPLICATE_REQUEST'
            ? 'rejected'
            : 'error';
        this.recordAudit(
          tool,
          opts,
          auditStatus,
          cmdErr.message,
          startedAt,
          false,
          cmdErr.code
        );
      }
      throw cmdErr;
    }
  }
}
