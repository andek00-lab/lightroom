import {
  AIProviderId,
  AIProviderTiming,
  AIProvidersStatusResponse,
  CloudImageConsentState,
} from '../shared/aiProviderContract';
import {
  AndyCompiledProposal,
  AndyDiagnosticReport,
  AndyInterpretAppContext,
  AndyWorkflowPhase,
  compileAndyProposal,
} from '../shared/andyEngineContract';
import {
  CreativeExecutionPlan,
  CreativeStudioBlueprint,
  TaskRouterContext,
  TaskRouterResult,
  buildCreativeExecutionPlan,
} from '../shared/creativeAgentContract';
import { LightroomSettings } from '../types/editor';
import {
  AIProviderPlanExecutionOutput,
  AIProviderRouter,
} from './aiProviderRegistry';

export type CreativePlanServiceOutcome =
  | {
      kind: 'blueprint';
      routeResult: Extract<TaskRouterResult, { route: 'creative-studio-blueprint' }>;
      blueprint: CreativeStudioBlueprint;
      timing: AIProviderTiming;
      providerId: AIProviderId;
    }
  | {
      kind: 'deterministic';
      routeResult: Extract<TaskRouterResult, { route: 'deterministic' }>;
      proposal: AndyCompiledProposal;
      timing: AIProviderTiming;
      providerId: AIProviderId;
    }
  | {
      kind: 'creative-plan';
      routeResult: Extract<TaskRouterResult, { route: 'creative-plan' }>;
      plan: CreativeExecutionPlan;
      providerOutput: AIProviderPlanExecutionOutput | null;
      timing: AIProviderTiming;
      providerId: AIProviderId;
      modelId: string;
      imageAttached: boolean;
      diagnosticReport: AndyDiagnosticReport | null;
    }
  | {
      kind: 'automatic-photo';
      routeResult: Extract<TaskRouterResult, { route: 'automatic-photo' }>;
      compiled: AndyCompiledProposal;
      providerOutput: AIProviderPlanExecutionOutput;
      timing: AIProviderTiming;
      providerId: AIProviderId;
      modelId: string;
      imageAttached: boolean;
      diagnosticReport: AndyDiagnosticReport | null;
    };

export class CreativePlanService {
  constructor(private readonly router: AIProviderRouter) {}

  async generateActionablePlan(params: {
    requestId: string;
    command: string;
    selectedProviderId: AIProviderId;
    selectedModelId?: string;
    statusSnapshot: AIProvidersStatusResponse | null;
    routerContext: TaskRouterContext;
    hasExistingMask: boolean;
    buildAppContext: () => AndyInterpretAppContext;
    currentLightroom: LightroomSettings;
    historyState: { canUndo: boolean; canRedo: boolean };
    wantImagePreview: boolean;
    cloudImageConsentByProvider: CloudImageConsentState;
    previewDataUrl?: string;
    signal?: AbortSignal;
    onJobUpdate?: (update: {
      jobId: string | null;
      phase: AndyWorkflowPhase;
      queuePosition: number | null;
    }) => void;
    onRateLimitNotice?: (message: string, retryAfterSeconds: number) => void;
  }): Promise<CreativePlanServiceOutcome> {
    const totalStart = performance.now();
    const ctxStart = performance.now();

    const decision = this.router.resolvePlanRoute({
      command: params.command,
      routerContext: params.routerContext,
      selectedProviderId: params.selectedProviderId,
      statusSnapshot: params.statusSnapshot,
      wantImagePreview: params.wantImagePreview,
      cloudImageConsentByProvider: params.cloudImageConsentByProvider,
    });

    if (decision.taskRoute.route === 'creative-studio-blueprint') {
      const ctxMs = Math.round(performance.now() - ctxStart);
      return {
        kind: 'blueprint',
        routeResult: decision.taskRoute,
        blueprint: decision.taskRoute.blueprint,
        providerId: params.selectedProviderId,
        timing: {
          contextBuildMs: ctxMs,
          inferenceMs: 0,
          planValidationMs: 0,
          planExecutionMs: 0,
          totalMs: Math.round(performance.now() - totalStart),
        },
      };
    }

    if (decision.taskRoute.route === 'deterministic') {
      const ctxMs = Math.round(performance.now() - ctxStart);
      return {
        kind: 'deterministic',
        routeResult: decision.taskRoute,
        proposal: decision.taskRoute.proposal,
        providerId: params.selectedProviderId,
        timing: {
          contextBuildMs: ctxMs,
          inferenceMs: 0,
          planValidationMs: 0,
          planExecutionMs: 0,
          totalMs: Math.round(performance.now() - totalStart),
        },
      };
    }

    if (!decision.providerAvailable || !decision.selectedProvider) {
      if (decision.taskRoute.route === 'creative-plan') {
        const ctxMs = Math.round(performance.now() - ctxStart);
        const valStart = performance.now();
        const localPlan = buildCreativeExecutionPlan({
          requestId: params.requestId,
          goal: params.command,
          backgroundSpec: decision.taskRoute.backgroundSpec,
          currentLightroom: params.currentLightroom,
          hasExistingMask: params.hasExistingMask,
          plannerSource: 'deterministic-router',
          wantsWarmTone: decision.taskRoute.wantsWarmTone,
          wantsCoolTone: decision.taskRoute.wantsCoolTone,
        });
        const valMs = Math.round(performance.now() - valStart);
        return {
          kind: 'creative-plan',
          routeResult: decision.taskRoute,
          plan: localPlan,
          providerOutput: null,
          providerId: params.selectedProviderId,
          modelId: 'deterministic-router',
          imageAttached: false,
          diagnosticReport: null,
          timing: {
            contextBuildMs: ctxMs,
            inferenceMs: 0,
            planValidationMs: valMs,
            planExecutionMs: 0,
            totalMs: Math.round(performance.now() - totalStart),
          },
        };
      }
      throw new Error(
        decision.unavailableReason ||
          'Wybrany dostawca AI jest niedostępny (brak automatycznego przełączania dostawcy).'
      );
    }

    const appContext = params.buildAppContext();
    const contextBuildMs = Math.round(performance.now() - ctxStart);

    const effectiveCommand =
      decision.taskRoute.route === 'creative-plan'
        ? `Zadanie wieloetapowe Lumina: aplikacja wykona osobno segmentację postaci i podmianę tła na ${decision.taskRoute.backgroundSpec.labelPl}. Zaproponuj wyłącznie jedną akcję apply_adjustments (mode="delta" lub "set"), aby dopasować oświetlenie, cienie i balans bieli postaci do nowego tła. Polecenie użytkownika: "${params.command}"`
        : params.command;

    const providerResult = await decision.selectedProvider.planCommand({
      requestId: params.requestId,
      command: effectiveCommand,
      appContext,
      modelId: params.selectedModelId,
      includeImagePreview: decision.imagePreviewAllowed,
      cloudImageConsentGranted: decision.imagePreviewAllowed,
      previewDataUrl: decision.imagePreviewAllowed ? params.previewDataUrl : undefined,
      timeoutSeconds: 90,
      signal: params.signal,
      onJobUpdate: params.onJobUpdate,
      onRateLimitNotice: params.onRateLimitNotice,
    });

    const valStart = performance.now();
    const compiled = compileAndyProposal(
      providerResult.output,
      params.currentLightroom,
      params.historyState
    );

    if (decision.taskRoute.route === 'creative-plan') {
      const lightingArgs = compiled.kind === 'adjustments' ? compiled.compiledArgs : null;
      const creativePlan = buildCreativeExecutionPlan({
        requestId: providerResult.requestId,
        goal: params.command,
        backgroundSpec: decision.taskRoute.backgroundSpec,
        currentLightroom: params.currentLightroom,
        hasExistingMask: params.hasExistingMask,
        plannerSource: 'qwen-assisted',
        qwenLightingArgs: lightingArgs,
        wantsWarmTone: decision.taskRoute.wantsWarmTone,
        wantsCoolTone: decision.taskRoute.wantsCoolTone,
      });
      const planValidationMs = Math.max(
        providerResult.planValidationMs,
        Math.round(performance.now() - valStart)
      );
      return {
        kind: 'creative-plan',
        routeResult: decision.taskRoute,
        plan: creativePlan,
        providerOutput: providerResult,
        providerId: providerResult.providerId,
        modelId: providerResult.modelId,
        imageAttached: providerResult.imageAttached,
        diagnosticReport: providerResult.diagnosticReport ?? null,
        timing: {
          contextBuildMs,
          inferenceMs: providerResult.inferenceMs,
          planValidationMs,
          planExecutionMs: 0,
          totalMs: Math.round(performance.now() - totalStart),
        },
      };
    }

    const planValidationMs = Math.max(
      providerResult.planValidationMs,
      Math.round(performance.now() - valStart)
    );

    return {
      kind: 'automatic-photo',
      routeResult: decision.taskRoute,
      compiled,
      providerOutput: providerResult,
      providerId: providerResult.providerId,
      modelId: providerResult.modelId,
      imageAttached: providerResult.imageAttached,
      diagnosticReport: providerResult.diagnosticReport ?? null,
      timing: {
        contextBuildMs,
        inferenceMs: providerResult.inferenceMs,
        planValidationMs,
        planExecutionMs: 0,
        totalMs: Math.round(performance.now() - totalStart),
      },
    };
  }
}
