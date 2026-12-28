import assert from 'node:assert/strict';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_FACE_LANDMARKS,
  DEFAULT_LIGHTROOM,
  DEFAULT_RETOUCH,
} from '../src/data/presets';
import {
  buildCreativeExecutionPlan,
  CreativePlanStepSchema,
  routePhotographyTask,
} from '../src/shared/creativeAgentContract';
import {
  getCreativeAgentExecutableToolNames,
  getPhotographyToolSpec,
} from '../src/shared/photographyToolRegistry';
import { parseStrictPlannerResponse } from '../src/shared/aiProviderContract';
import {
  CommandExecutionError,
  LuminaCommandEngine,
} from '../src/engine/commandEngine';
import { createBrowserCreativeToolAdapter } from '../src/engine/creativeBrowserAdapter';
import {
  CreativePlanExecutor,
  CreativeToolAdapter,
  hasSubjectMaskOnLayers,
  mergeLightroomWithCreativeArgs,
  validateCreativePlan,
} from '../src/engine/planExecutor';
import { DEFAULT_MCP_BRIDGE_SETTINGS } from '../src/shared/mcpContract';
import {
  cloneEditorSnapshotStructural,
  inspectAiPlanUndoAvailability,
} from '../src/engine/snapshotClone';
import {
  BackgroundSettings,
  EditorSnapshot,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
  TextLayer,
} from '../src/types/editor';

interface InMemoryStudioHarness {
  projectId: string;
  activePhoto: SamplePhoto;
  stateRevision: number;
  history: EditorSnapshot[];
  historyIndex: number;
  working: EditorSnapshot;
  auditLog: string[];
  birefnetInvocationCount: number;
  failBackgroundStep: boolean;
  birefnetDelayMs: number;
  adapter: CreativeToolAdapter<EditorSnapshot>;
  commandEngine: LuminaCommandEngine;
}

function cloneSnap(s: EditorSnapshot): EditorSnapshot {
  return cloneEditorSnapshotStructural(s);
}

function createHarness(withExistingMask = false): InMemoryStudioHarness {
  const originalPhoto: SamplePhoto = {
    id: 'photo-test-1',
    name: 'Portret Studyjny Test',
    src: '/assets/original_source_portrait_immutable.jpg',
    category: 'Portret',
    cameraMeta: '85mm · f/1.8 · ISO 100',
  };

  const mainLayer: PhotoLayer = {
    id: 'layer-main',
    name: 'Portret',
    type: 'photo',
    role: 'main',
    imageSrc: originalPhoto.src,
    visible: true,
    locked: false,
    opacity: 100,
    blendMode: 'source-over',
    x: 480,
    y: 600,
    width: 960,
    height: 1200,
    rotation: 0,
    applyDevelop: true,
    applyRetouch: true,
    ...(withExistingMask
      ? { maskSrc: 'data:image/png;base64,PREEXISTING_MASK', maskEnabled: true }
      : {}),
  };

  const initialBg: BackgroundSettings = { ...DEFAULT_BACKGROUND };
  const initialLr: LightroomSettings = cloneSnap({
    templateId: 'original',
    canvasWidth: 960,
    canvasHeight: 1200,
    lightroom: DEFAULT_LIGHTROOM,
    retouch: DEFAULT_RETOUCH,
    background: initialBg,
    layers: [mainLayer],
    layerGroups: [],
    guides: [],
  }).lightroom;

  const initialSnap: EditorSnapshot = {
    templateId: 'original',
    canvasWidth: 960,
    canvasHeight: 1200,
    lightroom: initialLr,
    retouch: { ...DEFAULT_RETOUCH },
    background: initialBg,
    layers: [mainLayer],
    layerGroups: [],
    guides: [],
  };

  const harness: InMemoryStudioHarness = {
    projectId: 'proj-creative-1',
    activePhoto: originalPhoto,
    stateRevision: 1,
    history: [cloneSnap(initialSnap)],
    historyIndex: 0,
    working: cloneSnap(initialSnap),
    auditLog: [],
    birefnetInvocationCount: 0,
    failBackgroundStep: false,
    birefnetDelayMs: 0,
    adapter: null as unknown as CreativeToolAdapter<EditorSnapshot>,
    commandEngine: null as unknown as LuminaCommandEngine,
  };

  harness.adapter = {
    getProjectName: () => harness.activePhoto.name,
    hasActivePhoto: () => true,
    getLayers: () => harness.working.layers,
    hasExistingSubjectMask: () => hasSubjectMaskOnLayers(harness.working.layers),
    getStateGuard: () => ({
      projectId: harness.projectId,
      stateRevision: harness.stateRevision,
      historyIndex: harness.historyIndex,
    }),
    captureWorkingSnapshot: () => cloneSnap(harness.working),
    restoreWorkingSnapshot: (snap) => {
      harness.working = cloneSnap(snap);
      delete harness.working.aiStepMeta;
    },
    runBiRefNetSegmentation: async (_args, signal) => {
      harness.birefnetInvocationCount += 1;
      if (harness.birefnetDelayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, harness.birefnetDelayMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(
              new CommandExecutionError('CANCELLED', 'Segmentacja BiRefNet przerwana.')
            );
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Segmentacja anulowana.');
      }
      harness.working.layers = harness.working.layers.map((l) =>
        l.id === 'layer-main' && l.type === 'photo'
          ? {
              ...l,
              maskSrc: 'data:image/png;base64,GENERATED_BIREFNET_MASK',
              maskEnabled: true,
              useCutout: false,
            }
          : l
      );
      if (harness.working.background.mode === 'photo') {
        harness.working.background = {
          ...harness.working.background,
          mode: 'transparent',
        };
      }
      return {
        backend: 'webgpu',
        summary: 'Wygenerowano maskę BiRefNet (WebGPU symulacja testowa).',
      };
    },
    applyWorkingBackground: async (args, signal) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Anulowano podmianę tła.');
      }
      if (harness.failBackgroundStep) {
        throw new Error('Symulowany błąd renderowania tła w kroku 2');
      }
      harness.working.background = {
        ...harness.working.background,
        mode: args.mode,
        visible: true,
        solidColor: args.solidColor,
        gradientType: args.gradientType ?? harness.working.background.gradientType,
        gradientAngle: args.gradientAngle ?? harness.working.background.gradientAngle,
        gradientStops: args.gradientStops ?? harness.working.background.gradientStops,
        subjectOutlineWidth: args.subjectOutlineWidth,
        subjectOutlineColor: args.subjectOutlineColor,
        subjectShadowBlur: args.subjectShadowBlur,
        subjectShadowOpacity: args.subjectShadowOpacity,
        subjectShadowOffsetY: args.subjectShadowOffsetY,
      };
      return {
        summary: `Ustawiono tło ${args.solidColor}`,
      };
    },
    applyWorkingAdjustments: async (args, signal) => {
      if (signal?.aborted) {
        throw new CommandExecutionError('CANCELLED', 'Anulowano korekcję oświetlenia.');
      }
      harness.working.lightroom = mergeLightroomWithCreativeArgs(
        harness.working.lightroom,
        args
      );
      return {
        summary: args.reason || 'Dopasowano oświetlenie postaci.',
      };
    },
    renderWorkingPreview: async () =>
      `data:image/jpeg;base64,PREVIEW_${harness.working.background.mode}_${harness.working.background.solidColor}`,
    commitWorkingPreviewAsSingleUndo: async (info) => {
      const committed = cloneSnap(info.postPreviewSnapshot);
      harness.working = cloneSnap(info.postPreviewSnapshot);
      const nextStack = harness.history.slice(0, harness.historyIndex + 1);
      nextStack.push(committed);
      harness.history = nextStack;
      harness.historyIndex = nextStack.length - 1;
      harness.stateRevision += 1;
      harness.auditLog.push(info.plan.plan_id);
    },
    commitStepAsUndo: async (info) => {
      const committed = cloneSnap(info.postStepSnapshot);
      committed.aiStepMeta = { ...info.aiStepMeta };
      harness.working = cloneSnap(info.postStepSnapshot);
      delete harness.working.aiStepMeta;
      const nextStack = harness.history.slice(0, harness.historyIndex + 1);
      nextStack.push(committed);
      harness.history = nextStack;
      harness.historyIndex = nextStack.length - 1;
      harness.stateRevision += 1;
      harness.auditLog.push(`${info.plan.plan_id}:${info.step.step_id}`);
    },
  };

  // Wire real browser adapter composition methods (template, crop, text) into the harness
  const realBrowserAdapter = createBrowserCreativeToolAdapter({
    getRuntime: () => ({
      activeProjectId: harness.projectId,
      activePhoto: harness.activePhoto,
      activeTemplateId: harness.working.templateId,
      canvasWidth: harness.working.canvasWidth,
      canvasHeight: harness.working.canvasHeight,
      lightroom: harness.working.lightroom,
      retouch: harness.working.retouch,
      background: harness.working.background,
      layers: harness.working.layers,
      layerGroups: harness.working.layerGroups ?? [],
      guides: harness.working.guides ?? [],
      landmarks: DEFAULT_FACE_LANDMARKS,
      historyIndex: harness.historyIndex,
      stateRevision: harness.stateRevision,
    }),
    applyWorkingSnapshot: (snap) => {
      harness.working = cloneSnap(snap);
    },
    ensureImageLoaded: async () => ({ naturalWidth: 0, naturalHeight: 0 }) as HTMLImageElement,
    getRenderedCanvas: () => null,
    commitSingleUndoSnapshot: () => {},
  });
  harness.adapter.applyWorkingTemplateOrPreset = realBrowserAdapter.applyWorkingTemplateOrPreset;
  harness.adapter.applyWorkingCropAndFraming = realBrowserAdapter.applyWorkingCropAndFraming;
  harness.adapter.applyWorkingTextOverlay = realBrowserAdapter.applyWorkingTextOverlay;

  harness.commandEngine = new LuminaCommandEngine({
    getState: () => ({
      projectId: harness.projectId,
      projectName: harness.activePhoto.name,
      stateRevision: harness.stateRevision,
      activePhoto: harness.activePhoto,
      templateId: harness.working.templateId,
      canvasWidth: harness.working.canvasWidth,
      canvasHeight: harness.working.canvasHeight,
      lightroom: harness.working.lightroom,
      retouch: harness.working.retouch,
      background: harness.working.background,
      layers: harness.working.layers,
      canUndo: harness.historyIndex > 0,
      canRedo: harness.historyIndex < harness.history.length - 1,
      historyLength: harness.history.length,
      historyIndex: harness.historyIndex,
      renderedCanvas: null,
      histogram: { r: [], g: [], b: [], luma: [] },
    }),
    getMcpSettings: () => ({
      ...DEFAULT_MCP_BRIDGE_SETTINGS,
      approvedProjectIds: [harness.projectId],
    }),
    approveProject: () => {},
    setPreviewConsent: () => {},
    applyLightroomAtomic: (nextLr) => {
      harness.working.lightroom = nextLr;
      delete harness.working.aiStepMeta;
      const manualSnap = cloneSnap(harness.working);
      delete manualSnap.aiStepMeta;
      const nextStack = harness.history.slice(0, harness.historyIndex + 1);
      nextStack.push(manualSnap);
      harness.history = nextStack;
      harness.historyIndex = nextStack.length - 1;
      harness.stateRevision += 1;
    },
    performUndo: () => {
      if (harness.historyIndex <= 0) return false;
      harness.historyIndex -= 1;
      harness.working = cloneSnap(harness.history[harness.historyIndex]);
      delete harness.working.aiStepMeta;
      harness.stateRevision += 1;
      return true;
    },
    performRedo: () => {
      if (harness.historyIndex >= harness.history.length - 1) return false;
      harness.historyIndex += 1;
      harness.working = cloneSnap(harness.history[harness.historyIndex]);
      delete harness.working.aiStepMeta;
      harness.stateRevision += 1;
      return true;
    },
    requestUserApproval: async () => true,
    appendAuditEntry: (e) => {
      harness.auditLog.push(e.id);
    },
  });

  return harness;
}

async function runTests() {
  let passed = 0;
  const pass = (name: string) => {
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  // === Zadanie 1: Task Router + Registry checks (LUMINA-ANDY-04) ===
  const execTools = getCreativeAgentExecutableToolNames();
  assert.deepEqual(
    execTools.sort(),
    [
      'apply_adjustments',
      'background_replace',
      'birefnet_segmentation',
      'crop_and_framing',
      'redo',
      'templates_and_presets',
      'text_overlay',
      'undo',
    ].sort()
  );
  assert.equal(getPhotographyToolSpec('templates_and_presets')?.availableInCreativeAgentV3, true);
  assert.equal(getPhotographyToolSpec('templates_and_presets')?.implementedInBlueprintOnly, false);
  assert.equal(getPhotographyToolSpec('crop_and_framing')?.availableInCreativeAgentV3, true);
  assert.equal(getPhotographyToolSpec('crop_and_framing')?.implementedInBlueprintOnly, false);
  assert.equal(getPhotographyToolSpec('text_overlay')?.availableInCreativeAgentV3, true);
  assert.equal(getPhotographyToolSpec('text_overlay')?.implementedInBlueprintOnly, false);

  const detExposure = routePhotographyTask('Ustaw ekspozycję na -0,5 EV', {
    canUndo: false,
    canRedo: false,
    hasActivePhoto: true,
    hasExistingMask: false,
    currentLightroom: DEFAULT_LIGHTROOM,
    canvasWidth: 960,
    canvasHeight: 1200,
    templateId: 'original',
  });
  assert.equal(detExposure.route, 'deterministic');
  assert.equal(detExposure.estimatedQwenCalls, 0);
  assert.equal(detExposure.proposal.kind, 'adjustments');
  assert.equal(detExposure.proposal.compiledArgs.exposure, -0.5);

  const detUndo = routePhotographyTask('Cofnij ostatnią zmianę.', {
    canUndo: true,
    canRedo: false,
    hasActivePhoto: true,
    hasExistingMask: false,
    currentLightroom: DEFAULT_LIGHTROOM,
    canvasWidth: 960,
    canvasHeight: 1200,
    templateId: 'original',
  });
  assert.equal(detUndo.route, 'deterministic');
  assert.equal(detUndo.estimatedQwenCalls, 0);
  assert.equal(detUndo.proposal.kind, 'history');
  assert.equal(detUndo.proposal.tool, 'undo');

  const autoPhoto = routePhotographyTask('Ociepl zdjęcie', {
    canUndo: false,
    canRedo: false,
    hasActivePhoto: true,
    hasExistingMask: false,
    currentLightroom: DEFAULT_LIGHTROOM,
    canvasWidth: 960,
    canvasHeight: 1200,
    templateId: 'original',
  });
  assert.equal(autoPhoto.route, 'automatic-photo');
  assert.equal(autoPhoto.estimatedQwenCalls, 1);

  const creativeRoute = routePhotographyTask(
    'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
    {
      canUndo: false,
      canRedo: false,
      hasActivePhoto: true,
      hasExistingMask: false,
      currentLightroom: DEFAULT_LIGHTROOM,
      canvasWidth: 960,
      canvasHeight: 1200,
      templateId: 'original',
    }
  );
  assert.equal(creativeRoute.route, 'creative-plan');
  assert.equal(creativeRoute.intentKind, 'background-replace');
  assert.equal(creativeRoute.backgroundSpec.solidColor, '#1D4ED8');
  assert.equal(creativeRoute.wantsLightingMatch, true);

  // FIX-03: an unsolicited global color cast must not enter the background plan.
  for (const hasExistingMask of [false, true]) {
    const h = createHarness(hasExistingMask);
    const goal = 'Zamień tło na niebieskie.';
    const route = routePhotographyTask(goal, {
      canUndo: false, canRedo: false, hasActivePhoto: true, hasExistingMask,
      currentLightroom: h.working.lightroom, canvasWidth: 960, canvasHeight: 1200, templateId: 'original',
    });
    assert.equal(route.route, 'creative-plan');
    assert.equal(route.wantsLightingMatch, false);
    const original = structuredClone(h.working.lightroom);
    const plan = buildCreativeExecutionPlan({
      requestId: 'fix03-background-' + hasExistingMask, goal,
      backgroundSpec: route.backgroundSpec, intentKind: route.intentKind,
      wantsLightingMatch: route.wantsLightingMatch, currentLightroom: h.working.lightroom,
      hasExistingMask, plannerSource: 'qwen-assisted',
      qwenLightingArgs: { mode: 'delta', temperature: -15, tint: -20 },
    });
    assert.deepEqual(plan.steps.map(step => step.tool), ['birefnet_segmentation', 'background_replace']);
    const session = await new CreativePlanExecutor().executePreview(plan, h.adapter);
    assert.equal(session.report.status, 'preview-ready');
    assert.equal(h.working.background.solidColor, '#1D4ED8');
    assert.deepEqual(h.working.lightroom, original);
    assert.equal(h.birefnetInvocationCount, hasExistingMask ? 0 : 1);
  }

  const ytRoute = routePhotographyTask(
    'Zrób z tego miniaturę na YouTube',
    {
      canUndo: false,
      canRedo: false,
      hasActivePhoto: true,
      hasExistingMask: false,
      currentLightroom: DEFAULT_LIGHTROOM,
      canvasWidth: 960,
      canvasHeight: 1200,
      templateId: 'original',
    }
  );
  assert.equal(ytRoute.route, 'creative-plan');
  assert.equal(ytRoute.intentKind, 'youtube-thumbnail');
  assert.equal(ytRoute.estimatedQwenCalls, 1);
  assert.equal(ytRoute.requestedText, null);
  assert.equal(ytRoute.wantsNoText, false);

  const freeformRoute = routePhotographyTask(
    'Zrób z tego epicką okładkę magazynu motoryzacyjnego',
    {
      canUndo: false,
      canRedo: false,
      hasActivePhoto: true,
      hasExistingMask: false,
      currentLightroom: DEFAULT_LIGHTROOM,
      canvasWidth: 960,
      canvasHeight: 1200,
      templateId: 'original',
    }
  );
  assert.equal(freeformRoute.route, 'automatic-photo');
  assert.equal(freeformRoute.estimatedQwenCalls, 1);
  pass('Task Router + Registry: wszystkie 6 narzędzi Creative Studio aktywne, YouTube -> creative-plan, swobodne polecenia -> otwarty planer');

  // === Zadanie 2: Plan validation checks ===
  const invalidBgNoMask = validateCreativePlan(
    {
      plan_id: 'bad-1',
      request_id: 'req-bad-1',
      goal: 'Brak maski',
      route: 'creative-plan',
      planner_source: 'deterministic-router',
      requires_preview: true,
      estimated_qwen_calls: 0,
      steps: [
        {
          step_id: 's1',
          title: 'Podmiana tła bez segmentacji',
          tool: 'background_replace',
          arguments: {
            mode: 'solid',
            solidColor: '#1D4ED8',
            subjectOutlineWidth: 0,
            subjectOutlineColor: '#FFFFFF',
            subjectShadowBlur: 18,
            subjectShadowOpacity: 32,
            subjectShadowOffsetY: 10,
          },
          dependencies: [],
          preconditions: ['subject_mask_available'],
          expected_result: 'Powinno zostać zablokowane przez walidator',
        },
      ],
    },
    { hasActivePhoto: true, hasExistingMask: false, hasPhotoLayer: true }
  );
  assert.equal(invalidBgNoMask.valid, false);
  pass('Walidator planu blokuje background_replace bez istniejącej maski ani kroku BiRefNet');

  // === ZADANIE 7 TEST 1, 6, 7, 8, 9, 11: Pełna zamiana tła + 1 wspólny krok Undo + 1× Undo + Redo + nienaruszony oryginał + telemetria ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-1',
      intentKind: creativeRoute.intentKind,
      wantsLightingMatch: creativeRoute.wantsLightingMatch,
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'qwen-assisted',
    });

    const session = await executor.executePreview(plan, h.adapter, {
      expectedState: h.adapter.getStateGuard(),
      contextBuildMs: 4,
      qwenInferenceMs: 4200,
      qwenCallCount: 1,
      qwenDeviceUsed: 'ollama:cuda',
    });

    // Test 1: Working state has mask + blue background + lighting adjustment, history NOT touched yet
    assert.equal(h.birefnetInvocationCount, 1);
    assert.equal(session.report.status, 'preview-ready');
    assert.equal(session.report.steps[0].status, 'completed');
    assert.equal(session.report.steps[1].status, 'completed');
    assert.equal(session.report.steps[2].status, 'completed');
    assert.equal(h.working.background.mode, 'solid');
    assert.equal(h.working.background.solidColor, '#1D4ED8');
    assert.notEqual(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(h.history.length, 1);
    assert.equal(session.report.undoStepCreated, false);

    // Test 11: Telemetry populated accurately
    const m = session.report.metrics;
    assert.equal(m.contextBuildMs, 4);
    assert.equal(m.qwenInferenceMs, 4200);
    assert.equal(m.qwenCallCount, 1);
    assert.ok(m.planValidationMs >= 0);
    assert.ok(m.birefnetMs >= 0);
    assert.ok(m.previewRenderMs >= 0);
    assert.ok(m.totalMs >= 4204);
    assert.ok(m.vramInfo.includes('ollama:cuda'));
    assert.ok(m.vramInfo.includes('webgpu'));

    // Test 6: Commit produces EXACTLY 1 shared Undo step
    const committed = await executor.commitPreview(session, h.adapter);
    assert.equal(committed.status, 'committed');
    assert.equal(committed.undoStepCreated, true);
    assert.equal(h.history.length, 2);
    assert.equal(h.historyIndex, 1);

    // Test 9: Original photo src NEVER modified
    assert.equal(h.activePhoto.src, '/assets/original_source_portrait_immutable.jpg');
    assert.equal((h.working.layers[0] as PhotoLayer).imageSrc, h.activePhoto.src);

    // DUPLICATE_REQUEST blocked on re-commit
    await assert.rejects(
      () => executor.commitPreview(session, h.adapter),
      (e: unknown) => e instanceof CommandExecutionError && e.code === 'DUPLICATE_REQUEST'
    );

    // Test 7: Single Undo restores exact pre-plan state (mask removed, background 'photo', original lighting)
    await h.commandEngine.execute('undo', {}, {
      source: 'ui',
      actor: 'Test User',
      requestId: 'undo-test-1',
      skipApproval: true,
    });
    assert.equal(h.historyIndex, 0);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);
    assert.equal(h.working.background.mode, 'photo');
    assert.equal(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal((h.working.layers[0] as PhotoLayer).imageSrc, h.activePhoto.src);

    // Test 8: Single Redo restores entire approved plan (mask + #1D4ED8 bg + lighting)
    await h.commandEngine.execute('redo', {}, {
      source: 'ui',
      actor: 'Test User',
      requestId: 'redo-test-1',
      skipApproval: true,
    });
    assert.equal(h.historyIndex, 1);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), true);
    assert.equal(h.working.background.mode, 'solid');
    assert.equal(h.working.background.solidColor, '#1D4ED8');
    assert.notEqual(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal((h.working.layers[0] as PhotoLayer).imageSrc, h.activePhoto.src);

    pass('Testy 1, 6, 7, 8, 9, 11: pełny plan, 1 wspólny krok Undo, 1× Undo/Redo, nienaruszony oryginał, telemetria');
  }

  // === ZADANIE 7 TEST 2: Zamiana tła BEZ ponownej segmentacji gdy istnieje maska ===
  {
    const h = createHarness(true);
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-2-existing-mask',
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: true,
      plannerSource: 'deterministic-router',
    });

    const session = await executor.executePreview(plan, h.adapter);
    assert.equal(h.birefnetInvocationCount, 0);
    assert.equal(session.report.steps[0].status, 'skipped');
    assert.equal(session.report.steps[0].durationMs, 0);
    assert.equal(session.report.metrics.birefnetMs, 0);
    assert.equal(session.report.steps[1].status, 'completed');
    assert.equal(session.report.steps[2].status, 'completed');
    assert.equal(
      (h.working.layers[0] as PhotoLayer).maskSrc,
      'data:image/png;base64,PREEXISTING_MASK'
    );
    assert.equal(h.working.background.solidColor, '#1D4ED8');
    pass('Test 2: automatyczne pominięcie BiRefNet przy istniejącej masce obiektu');
  }

  // === ZADANIE 7 TEST 3: Anulowanie w trakcie segmentacji BiRefNet + rollback ===
  {
    const h = createHarness(false);
    h.birefnetDelayMs = 80;
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-3-abort',
      goal: 'Zamień tło na niebieskie',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);

    await assert.rejects(
      () => executor.executePreview(plan, h.adapter, { signal: ac.signal }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === 'CANCELLED'
    );
    assert.equal(h.history.length, 1);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);
    assert.equal(h.working.background.mode, 'photo');
    pass('Test 3: anulowanie (AbortSignal) w trakcie segmentacji BiRefNet z czystym rollbackiem');
  }

  // === ZADANIE 7 TEST 4: Błąd w kroku 2 (background_replace) + automatyczny rollback ===
  {
    const h = createHarness(false);
    h.failBackgroundStep = true;
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-4-step2-fail',
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });

    await assert.rejects(
      () => executor.executePreview(plan, h.adapter),
      (e: unknown) =>
        e instanceof CommandExecutionError &&
        Boolean((e.details as { rollbackPerformed?: boolean } | undefined)?.rollbackPerformed)
    );
    // Step 1 produced a mask on working snapshot, so rollback MUST have removed it!
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);
    assert.equal(h.working.background.mode, 'photo');
    assert.equal(h.history.length, 1);
    pass('Test 4: błąd w kroku 2 automatycznie cofa zmiany z kroku 1 (rollback stanu roboczego)');
  }

  // === ZADANIE 7 TEST 5: Odrzucenie podglądu roboczego bez zmiany projektu i historii ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-5-discard',
      goal: 'Zamień tło na niebieskie',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });

    const session = await executor.executePreview(plan, h.adapter);
    assert.equal(h.working.background.solidColor, '#1D4ED8');

    const discardReport = await executor.discardPreview(session, h.adapter);
    assert.equal(discardReport.status, 'discarded');
    assert.equal(discardReport.rollbackPerformed, true);
    assert.equal(discardReport.undoStepCreated, false);
    assert.equal(h.history.length, 1);
    assert.equal(h.historyIndex, 0);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);
    assert.equal(h.working.background.mode, 'photo');
    assert.equal(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    pass('Test 5: odrzucenie podglądu roboczego przywraca stan bez zmiany projektu i historii Undo');
  }

  // === ZADANIE 7 TEST 10 + STALE_STATE: Edytor ręczny działa normalnie bez Engine & chroni przed nadpisaniem ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-test-10-offline-stale',
      goal: 'Zamień tło na niebieskie',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });

    // Offline deterministic command via CommandEngine (0 Qwen calls, Engine offline)
    const det = routePhotographyTask('Ustaw ekspozycję na 0,5 EV', {
      canUndo: false,
      canRedo: false,
      hasActivePhoto: true,
      hasExistingMask: false,
      currentLightroom: h.working.lightroom,
      canvasWidth: 960,
      canvasHeight: 1200,
      templateId: 'original',
    });
    assert.equal(det.route, 'deterministic');
    if (det.proposal.kind === 'adjustments') {
      await h.commandEngine.execute('apply_adjustments', det.proposal.compiledArgs, {
        source: 'andy',
        actor: 'Offline Deterministic',
        requestId: 'offline-det-1',
      });
    }
    assert.equal(h.working.lightroom.exposure, 0.5);
    assert.equal(h.history.length, 2);

    // Execute creative preview, then simulate manual slider edit before commit -> STALE_STATE must trigger + rollback!
    const session = await executor.executePreview(plan, h.adapter, {
      expectedState: h.adapter.getStateGuard(),
    });
    // Manual edit happens externally while preview is open
    await h.commandEngine.execute('undo', {}, {
      source: 'ui',
      actor: 'Test User',
      requestId: 'undo-stale-test',
      skipApproval: true,
    });
    await assert.rejects(
      () => executor.commitPreview(session, h.adapter),
      (e: unknown) => e instanceof CommandExecutionError && e.code === 'STALE_STATE'
    );
    pass('Test 10 + STALE_STATE: edytor ręczny i deterministyczny działają offline, a STALE_STATE chroni zmiany ręczne');
  }

  // === LUMINA-ANDY-03-FIX-01: Zamrożony postPreviewSnapshot, terminalny COMMITTED, idempotencja i diagnostyka RAM ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const plan = buildCreativeExecutionPlan({
      requestId: 'req-fix01-frozen-terminal',
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      backgroundSpec: {
        mode: 'solid',
        solidColor: '#1D4ED8',
        labelPl: 'studyjny niebieski (#1D4ED8)',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });

    const session = await executor.executePreview(plan, h.adapter, {
      expectedState: h.adapter.getStateGuard(),
    });
    assert.equal(session.status, 'PREVIEW_READY');
    assert.ok(session.postPreviewSnapshot);
    assert.equal(session.postPreviewSnapshot.background.solidColor, '#1D4ED8');
    assert.equal(hasSubjectMaskOnLayers(session.postPreviewSnapshot.layers), true);

    // Even if working state was externally corrupted right before commit, frozen postPreviewSnapshot must win!
    h.working.background.solidColor = '#000000';
    const [r1, r2] = await Promise.all([
      executor.commitPreview(session, h.adapter, { idempotent: true }),
      executor.commitPreview(session, h.adapter, { idempotent: true }),
    ]);
    assert.equal(r1.status, 'committed');
    assert.equal(r2.status, 'committed');
    assert.equal(session.status, 'COMMITTED');
    assert.equal(h.history.length, 2, 'Podwójne kliknięcie nie może tworzyć 2 kroków Undo');
    assert.equal(h.history[1].background.solidColor, '#1D4ED8');
    assert.equal(hasSubjectMaskOnLayers(h.history[1].layers), true);

    // Terminal COMMITTED protection: discardPreview & markStaleWithoutRestore MUST NEVER rollback!
    const lateDiscard = await executor.discardPreview(session, h.adapter, { reason: 'late_cleanup' });
    assert.equal(lateDiscard.status, 'committed');
    assert.equal(lateDiscard.rollbackPerformed, false);
    executor.markStaleWithoutRestore(session, 'late_stale');
    assert.equal(session.status, 'COMMITTED');
    assert.equal(h.working.background.solidColor, '#1D4ED8');
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), true);

    // Diagnostics assertions (RAM-only, zero base64 image data)
    const diag = session.diagnostics;
    assert.equal(diag.sessionId, session.sessionId);
    assert.equal(diag.planId, plan.plan_id);
    assert.equal(diag.requestId, plan.request_id);
    assert.equal(diag.status, 'COMMITTED');
    assert.ok(diag.preSnapshotHash && diag.postSnapshotHash && diag.finalRuntimeHash);
    assert.notEqual(diag.preSnapshotHash, diag.postSnapshotHash);
    assert.equal(diag.finalRuntimeHash, diag.postSnapshotHash);
    assert.equal(diag.stateRevisionBefore, 1);
    assert.equal(diag.stateRevisionAfter, 2);
    assert.equal(diag.historyIndexBefore, 0);
    assert.equal(diag.historyIndexAfter, 1);
    assert.deepEqual(
      diag.transitions.map((t) => `${t.from}->${t.to}`),
      ['IDLE->EXECUTING', 'EXECUTING->PREVIEW_READY', 'PREVIEW_READY->COMMITTING', 'COMMITTING->COMMITTED']
    );
    assert.equal(JSON.stringify(diag).includes('data:image/'), false);

    pass('LUMINA-ANDY-03-FIX-01: zamrożony postPreviewSnapshot, terminalny COMMITTED, idempotencja i diagnostyka RAM');
  }

  // === LUMINA-ANDY-04 TEST A: Warianty kompozycji YouTube (brak zmyślonego tematu, z napisem, bez napisu, strony kadru) ===
  {
    const baseCtx = {
      canUndo: false,
      canRedo: false,
      hasActivePhoto: true,
      hasExistingMask: false,
      currentLightroom: DEFAULT_LIGHTROOM,
      canvasWidth: 960,
      canvasHeight: 1200,
      templateId: 'original',
    };

    const rNoTopic = routePhotographyTask('Zrób z tego miniaturę na YouTube', baseCtx);
    assert.equal(rNoTopic.route, 'creative-plan');
    const pNoTopic = buildCreativeExecutionPlan({
      requestId: 'yt-no-topic',
      goal: 'Zrób z tego miniaturę na YouTube',
      backgroundSpec: rNoTopic.backgroundSpec,
      currentLightroom: DEFAULT_LIGHTROOM,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
      intentKind: rNoTopic.intentKind,
      requestedText: rNoTopic.requestedText,
      wantsNoText: rNoTopic.wantsNoText,
    });
    assert.equal(
      pNoTopic.steps.some((s) => s.tool === 'text_overlay'),
      false,
      'Nie wolno wymyślać fałszywego tytułu filmu gdy użytkownik nie podał tematu!'
    );

    const rWithText = routePhotographyTask(
      'Zrób miniaturkę z napisem „Sztuczna inteligencja”',
      baseCtx
    );
    assert.equal(rWithText.route, 'creative-plan');
    assert.equal(rWithText.requestedText, 'Sztuczna inteligencja');
    const pWithText = buildCreativeExecutionPlan({
      requestId: 'yt-with-text',
      goal: 'Zrób miniaturkę z napisem „Sztuczna inteligencja”',
      backgroundSpec: rWithText.backgroundSpec,
      currentLightroom: DEFAULT_LIGHTROOM,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
      intentKind: rWithText.intentKind,
      requestedText: rWithText.requestedText,
      wantsNoText: rWithText.wantsNoText,
    });
    const textStep = pWithText.steps.find((s) => s.tool === 'text_overlay');
    assert.ok(textStep && textStep.tool === 'text_overlay');
    assert.equal(textStep.arguments.text, 'Sztuczna inteligencja');

    const rSides = routePhotographyTask(
      'Zrób miniaturkę na YouTube, umieść mnie po lewej stronie, a tekst po prawej z napisem „NOWY ODCINEK”',
      baseCtx
    );
    assert.equal(rSides.route, 'creative-plan');
    assert.equal(rSides.requestedSubjectSide, 'left');
    assert.equal(rSides.requestedTextSide, 'right');
    assert.equal(rSides.requestedText, 'NOWY ODCINEK');
    const pSides = buildCreativeExecutionPlan({
      requestId: 'yt-sides',
      goal: 'Umieść mnie po lewej stronie, a tekst po prawej',
      backgroundSpec: rSides.backgroundSpec,
      currentLightroom: DEFAULT_LIGHTROOM,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
      intentKind: rSides.intentKind,
      requestedText: rSides.requestedText,
      wantsNoText: rSides.wantsNoText,
      requestedSubjectSide: rSides.requestedSubjectSide,
      requestedTextSide: rSides.requestedTextSide,
    });
    const cropStep = pSides.steps.find((s) => s.tool === 'crop_and_framing');
    const rightTextStep = pSides.steps.find((s) => s.tool === 'text_overlay');
    assert.ok(cropStep && cropStep.tool === 'crop_and_framing');
    assert.equal(cropStep.arguments.subjectAnchor, 'left');
    assert.ok(rightTextStep && rightTextStep.tool === 'text_overlay');
    assert.ok(rightTextStep.arguments.xNormalized > 0.55);

    const rNoText = routePhotographyTask(
      'Przygotuj minimalistyczną miniaturę bez napisów',
      baseCtx
    );
    assert.equal(rNoText.route, 'creative-plan');
    assert.equal(rNoText.wantsNoText, true);
    const pNoText = buildCreativeExecutionPlan({
      requestId: 'yt-no-text',
      goal: 'Przygotuj minimalistyczną miniaturę bez napisów',
      backgroundSpec: rNoText.backgroundSpec,
      currentLightroom: DEFAULT_LIGHTROOM,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
      intentKind: rNoText.intentKind,
      requestedText: rNoText.requestedText,
      wantsNoText: rNoText.wantsNoText,
    });
    assert.equal(
      pNoText.steps.some((s) => s.tool === 'text_overlay'),
      false
    );

    pass('LUMINA-ANDY-04 Test A: warianty YouTube (bez zmyślonego tematu, z napisem, bez napisu, strony kadru)');
  }

  // === LUMINA-ANDY-04 TEST B: Pełny 6-krokowy pipeline YouTube w PlanExecutor + ochrona prawego dolnego rogu + edytowalne warstwy + 1× Undo/Redo ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const fullYtPlan = buildCreativeExecutionPlan({
      requestId: 'req-yt-full-6steps',
      goal: 'Zrób miniaturę YouTube z napisem „SZTUCZNA INTELIGENCJA”, postać po lewej, tekst po prawej',
      backgroundSpec: {
        mode: 'gradient',
        solidColor: '#0F172A',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        labelPl: 'gradient YouTube',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'ai-planner',
      requestedText: 'SZTUCZNA INTELIGENCJA',
      requestedSubjectSide: 'left',
      requestedTextSide: 'right',
      intentKind: 'youtube-thumbnail',
    });
    assert.equal(fullYtPlan.steps.length, 6);

    const session = await executor.executePreview(fullYtPlan, h.adapter, {
      expectedState: h.adapter.getStateGuard(),
      qwenInferenceMs: 1470,
      qwenCallCount: 1,
      qwenDeviceUsed: 'chatgpt:codex-mini',
    });

    assert.equal(session.status, 'PREVIEW_READY');
    assert.equal(h.working.templateId, 'yt-thumb');
    assert.equal(h.working.canvasWidth, 1280);
    assert.equal(h.working.canvasHeight, 720);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), true);
    assert.equal(h.working.background.mode, 'gradient');
    assert.equal(h.working.background.subjectOutlineWidth, 5);
    const mainPhoto = h.working.layers.find((l): l is PhotoLayer => l.type === 'photo');
    assert.ok(mainPhoto);
    assert.ok(mainPhoto.x < 640, 'Postać zakotwiczona po lewej stronie');
    assert.ok(mainPhoto.cropBox, 'Warstwa fotograficzna zachowuje niezniszczący cropBox');
    const textLayer = h.working.layers.find((l): l is TextLayer => l.type === 'text');
    assert.ok(textLayer, 'Musi powstać osobna edytowalna warstwa TextLayer');
    assert.equal(textLayer.text, 'SZTUCZNA INTELIGENCJA');
    assert.ok(textLayer.x > 640, 'Napis po prawej stronie');
    assert.ok(session.report.metrics.compositionMs >= 0);

    // Explicitly verify bottom-right YouTube badge (18% width x 14% height) collision avoidance
    await h.adapter.applyWorkingTextOverlay!({
      text: 'KOLIZJA TEST',
      fontFamily: 'Montserrat',
      fontSize: 64,
      fontWeight: 800,
      italic: false,
      uppercase: true,
      align: 'right',
      letterSpacing: 1,
      lineHeight: 1.08,
      color: '#FFFFFF',
      strokeWidth: 4,
      strokeColor: '#000000',
      shadowBlur: 12,
      shadowColor: '#000000',
      bgEnabled: false,
      bgColor: '#E11D48',
      bgRadius: 12,
      xNormalized: 0.90,
      yNormalized: 0.90,
      maxWidthNormalized: 0.35,
      safeMarginPct: 8,
      rotation: 0,
    });
    const badgeCheckedLayer = h.working.layers.filter((l): l is TextLayer => l.type === 'text').at(-1)!;
    const badgeOverlapsCorner =
      badgeCheckedLayer.x + badgeCheckedLayer.width / 2 > 1280 * 0.80 &&
      badgeCheckedLayer.y + badgeCheckedLayer.height / 2 > 720 * 0.82;
    assert.equal(badgeOverlapsCorner, false, 'Napis musi zostać odsunięty od znacznika czasu YouTube w prawym dolnym rogu');

    // Commit and test single Undo / Redo on frozen snapshot (before manual helper call above, discard or use clean commit)
    const committed = await executor.commitPreview(session, h.adapter);
    assert.equal(committed.status, 'committed');
    assert.equal(h.history.length, 2);
    assert.equal(h.working.canvasWidth, 1280);
    assert.equal(h.working.canvasHeight, 720);
    assert.equal(h.working.layers.filter((l) => l.type === 'text').length, 1);

    await h.commandEngine.execute('undo', {}, {
      source: 'ui',
      actor: 'Test User',
      requestId: 'yt-undo-1',
      skipApproval: true,
    });
    assert.equal(h.working.templateId, 'original');
    assert.equal(h.working.canvasWidth, 960);
    assert.equal(h.working.canvasHeight, 1200);
    assert.equal(h.working.layers.some((l) => l.type === 'text'), false);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);

    await h.commandEngine.execute('redo', {}, {
      source: 'ui',
      actor: 'Test User',
      requestId: 'yt-redo-1',
      skipApproval: true,
    });
    assert.equal(h.working.templateId, 'yt-thumb');
    assert.equal(h.working.canvasWidth, 1280);
    assert.equal(h.working.canvasHeight, 720);
    assert.equal(h.working.layers.some((l) => l.type === 'text'), true);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), true);

    pass('LUMINA-ANDY-04 Test B: pełny 6-krokowy pipeline YouTube, ochrona prawego dolnego rogu, edytowalny TextLayer, 1× Undo/Redo');
  }

  // === LUMINA-ANDY-04 TEST C: Ścisłe odrzucenie niezaimplementowanych narzędzi (Zod + parseStrictPlannerResponse) ===
  {
    const badToolStep = CreativePlanStepSchema.safeParse({
      step_id: 'bad-tool-1',
      title: 'Niezaimplementowana regeneracja',
      tool: 'photo_restoration',
      arguments: {},
      dependencies: [],
      preconditions: [],
      expected_result: 'Odrzucone',
    });
    assert.equal(badToolStep.success, false);

    const rejectedJson = parseStrictPlannerResponse(
      JSON.stringify({
        intent: 'Próba wywołania nieistniejącego narzędzia',
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [],
        creative_plan: {
          goal: 'Generowanie wideo',
          steps: [
            {
              step_id: 's1',
              title: 'Niedostępny krok',
              tool: 'gemini_generative_ai',
              arguments: { prompt: 'hello' },
              dependencies: [],
              preconditions: [],
              expected_result: 'Błąd Zod',
            },
          ],
        },
        executed: false,
      })
    );
    assert.equal(rejectedJson.ok, false);
    pass('LUMINA-ANDY-04 Test C: ścisłe odrzucenie niezaimplementowanych narzędzi przez Zod i parseStrictPlannerResponse');
  }

  // === LUMINA-ANDY-04-FIX-01 TEST D: Bezpośrednie wykonanie 6-krokowego planu YouTube -> 6 kroków Undo -> Ctrl+Z/Ctrl+Y krok po kroku + bezpieczne Cofnij cały plan AI ===
  {
    const h = createHarness(false);
    const executor = new CreativePlanExecutor();
    const ytDirectPlan = buildCreativeExecutionPlan({
      requestId: 'req-fix01-direct-yt-6',
      goal: 'Zrób miniaturę YouTube z napisem „DIRECT AI” po prawej i mną po lewej',
      backgroundSpec: {
        mode: 'gradient',
        solidColor: '#0F172A',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        labelPl: 'gradient YouTube',
      },
      currentLightroom: h.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'ai-planner',
      requestedText: 'DIRECT AI',
      requestedSubjectSide: 'left',
      requestedTextSide: 'right',
      intentKind: 'youtube-thumbnail',
    });
    assert.equal(ytDirectPlan.steps.length, 6);

    const directResult = await executor.executePlanDirect(ytDirectPlan, h.adapter, {
      expectedState: h.adapter.getStateGuard(),
      qwenInferenceMs: 1470,
      qwenCallCount: 1,
      qwenDeviceUsed: 'chatgpt:gpt-6.2-sol',
      providerId: 'chatgpt',
      modelId: 'gpt-6.2-sol',
    });

    assert.equal(directResult.report.status, 'committed');
    assert.equal(directResult.report.undoStepsCreated, 6);
    assert.equal(directResult.report.completedStepsCount, 6);
    assert.equal(directResult.report.providerId, 'chatgpt');
    assert.equal(directResult.report.modelId, 'gpt-6.2-sol');
    assert.equal(h.history.length, 7);
    assert.equal(h.historyIndex, 6);
    for (let i = 1; i <= 6; i += 1) {
      assert.equal(h.history[i].aiStepMeta?.source, 'andy-ai-plan');
      assert.equal(h.history[i].aiStepMeta?.planId, ytDirectPlan.plan_id);
      assert.equal(h.history[i].aiStepMeta?.stepIndex, i - 1);
      assert.equal(h.history[i].aiStepMeta?.providerId, 'chatgpt');
    }

    // Safe whole-plan undo availability right after plan
    const availBeforeManual = inspectAiPlanUndoAvailability(
      h.history,
      h.historyIndex,
      ytDirectPlan.plan_id
    );
    assert.equal(availBeforeManual.canUndoPlan, true);
    assert.equal(availBeforeManual.targetHistoryIndex, 0);
    assert.equal(availBeforeManual.contiguousStepsCount, 6);

    // 1st Undo reverses ONLY step 6 (text_overlay)
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u1', skipApproval: true });
    assert.equal(h.historyIndex, 5);
    assert.equal(h.working.layers.some((l) => l.type === 'text'), false);
    assert.notEqual(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(h.working.background.mode, 'gradient');
    assert.equal(h.working.templateId, 'yt-thumb');

    // 2nd Undo reverses ONLY step 5 (apply_adjustments)
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u2', skipApproval: true });
    assert.equal(h.historyIndex, 4);
    assert.equal(h.working.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(h.working.background.mode, 'gradient');

    // 3rd Undo reverses ONLY step 4 (crop_and_framing)
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u3', skipApproval: true });
    assert.equal(h.historyIndex, 3);
    assert.equal((h.working.layers[0] as PhotoLayer).cropBox, undefined);
    assert.equal(h.working.background.mode, 'gradient');

    // 4th Undo reverses ONLY step 3 (background_replace)
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u4', skipApproval: true });
    assert.equal(h.historyIndex, 2);
    assert.equal(h.working.background.mode, 'transparent');
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), true);

    // 5th Undo reverses ONLY step 2 (birefnet_segmentation)
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u5', skipApproval: true });
    assert.equal(h.historyIndex, 1);
    assert.equal(hasSubjectMaskOnLayers(h.working.layers), false);
    assert.equal(h.working.templateId, 'yt-thumb');

    // 6th Undo reverses step 1 (templates_and_presets) back to original
    await h.commandEngine.execute('undo', {}, { source: 'ui', actor: 'User', requestId: 'd-u6', skipApproval: true });
    assert.equal(h.historyIndex, 0);
    assert.equal(h.working.templateId, 'original');
    assert.equal(h.working.canvasWidth, 960);

    // 6 Redos restore every step in exact order
    for (let r = 1; r <= 6; r += 1) {
      await h.commandEngine.execute('redo', {}, { source: 'ui', actor: 'User', requestId: `d-r${r}`, skipApproval: true });
      assert.equal(h.historyIndex, r);
    }
    assert.equal(h.working.layers.some((l) => l.type === 'text'), true);
    assert.equal(h.working.templateId, 'yt-thumb');

    // Manual edit after plan must safely block whole-plan Undo
    await h.commandEngine.execute(
      'apply_adjustments',
      { mode: 'set', exposure: 0.4 },
      { source: 'ui', actor: 'User', requestId: 'd-manual-1', skipApproval: true }
    );
    const availAfterManual = inspectAiPlanUndoAvailability(
      h.history,
      h.historyIndex,
      ytDirectPlan.plan_id
    );
    assert.equal(availAfterManual.canUndoPlan, false);
    assert.ok(availAfterManual.blockedReason);

    pass('LUMINA-ANDY-04-FIX-01 Test D: 6-step executePlanDirect -> 6 wpisów Undo, cofanie/ponawianie krok po kroku i bezpieczne Cofnij cały plan AI');
  }

  // === LUMINA-ANDY-04-FIX-01 TEST E: Skipped BiRefNet i No-Op krok nie tworzą nadmiarowych wpisów Undo ===
  {
    const h = createHarness(true);
    const executor = new CreativePlanExecutor();
    const skipPlan = buildCreativeExecutionPlan({
      requestId: 'req-fix01-skip-noop',
      goal: 'Zamień tło na niebieskie bez zmian oświetlenia',
      backgroundSpec: { mode: 'solid', solidColor: '#1D4ED8', labelPl: 'niebieski' },
      currentLightroom: h.working.lightroom,
      hasExistingMask: true,
      plannerSource: 'deterministic-router',
    });
    // Keep only segment + background, then append an explicit no-op adjustment step
    skipPlan.steps = skipPlan.steps.filter(
      (s) => s.tool === 'birefnet_segmentation' || s.tool === 'background_replace'
    );
    skipPlan.steps.push({
      step_id: 'step-noop',
      title: 'Korekta bez zmian',
      tool: 'apply_adjustments',
      arguments: { mode: 'delta', exposure: 0, reason: 'Brak zmiany ekspozycji (no-op)' },
      dependencies: [skipPlan.steps[skipPlan.steps.length - 1].step_id],
      preconditions: ['valid_lightroom_bounds'],
      expected_result: 'Brak zmian stanu',
    });

    const res = await executor.executePlanDirect(skipPlan, h.adapter);
    assert.equal(res.report.status, 'committed');
    assert.equal(res.report.steps[0].status, 'skipped');
    assert.equal(res.report.steps[0].historyStepCreated, false);
    const noopStepRes = res.report.steps.find((s) => s.stepId === 'step-noop')!;
    assert.equal(noopStepRes.status, 'completed');
    assert.equal(noopStepRes.historyStepCreated, false);
    assert.equal(res.report.undoStepsCreated, 1, 'Tylko background_replace zmienił stan -> 1 wpis Undo');
    assert.equal(h.history.length, 2);

    pass('LUMINA-ANDY-04-FIX-01 Test E: kroki skipped i no-op nie tworzą nadmiarowych wpisów Undo');
  }

  // === LUMINA-ANDY-04-FIX-01 TEST F: Błąd w kroku 2 i AbortSignal w trakcie planu zachowują ukończone kroki i cofają tylko przerwany krok ===
  {
    // Mid-plan failure: step 1 (BiRefNet) commits, step 2 (background) fails -> step 1 preserved, step 2 rolled back
    const hErr = createHarness(false);
    hErr.failBackgroundStep = true;
    const execErr = new CreativePlanExecutor();
    const errPlan = buildCreativeExecutionPlan({
      requestId: 'req-fix01-mid-fail',
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie',
      backgroundSpec: { mode: 'solid', solidColor: '#1D4ED8', labelPl: 'niebieski' },
      currentLightroom: hErr.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
    });
    const errRes = await execErr.executePlanDirect(errPlan, hErr.adapter);
    assert.equal(errRes.report.status, 'failed');
    assert.equal(errRes.report.rollbackPerformed, true);
    assert.equal(errRes.report.undoStepsCreated, 1);
    assert.equal(errRes.report.steps[0].status, 'completed');
    assert.equal(errRes.report.steps[1].status, 'failed');
    assert.equal(errRes.report.steps[2].status, 'cancelled');
    assert.equal(hasSubjectMaskOnLayers(hErr.working.layers), true, 'Ukończony krok 1 (maska) pozostaje');
    assert.equal(hErr.working.background.mode, 'transparent', 'Nieudany krok 2 cofnięty do stanu sprzed kroku 2');
    assert.equal(hErr.history.length, 2);

    // AbortSignal during step 2 (BiRefNet delayed) after step 1 (template) committed
    const hAbort = createHarness(false);
    hAbort.birefnetDelayMs = 80;
    const execAbort = new CreativePlanExecutor();
    const abortPlan = buildCreativeExecutionPlan({
      requestId: 'req-fix01-mid-abort',
      goal: 'Miniaturka YouTube',
      backgroundSpec: { mode: 'solid', solidColor: '#0F172A', labelPl: 'ciemny' },
      currentLightroom: hAbort.working.lightroom,
      hasExistingMask: false,
      plannerSource: 'deterministic-router',
      intentKind: 'youtube-thumbnail',
      wantsNoText: true,
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const abortRes = await execAbort.executePlanDirect(abortPlan, hAbort.adapter, {
      signal: ac.signal,
    });
    assert.equal(abortRes.report.status, 'cancelled');
    assert.equal(abortRes.report.rollbackPerformed, true);
    assert.equal(abortRes.report.undoStepsCreated, 1);
    assert.equal(abortRes.report.steps[0].status, 'completed');
    assert.equal(abortRes.report.steps[1].status, 'cancelled');
    assert.equal(hAbort.working.templateId, 'yt-thumb', 'Ukończony krok 1 (szablon) zachowany');
    assert.equal(hasSubjectMaskOnLayers(hAbort.working.layers), false, 'Przerwany krok 2 wycofany czysto');
    assert.equal(hAbort.history.length, 2);

    pass('LUMINA-ANDY-04-FIX-01 Test F: błąd w środku planu i AbortSignal cofają wyłącznie bieżący krok i zachowują wcześniejsze kroki Undo');
  }

  console.log(`\nALL ${passed} LUMINA-ANDY-03 / LUMINA-ANDY-04 / FIX-01 CREATIVE AGENT TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('LUMINA-ANDY-03 / LUMINA-ANDY-04 CREATIVE AGENT TEST FAILED:', err);
  process.exit(1);
});
