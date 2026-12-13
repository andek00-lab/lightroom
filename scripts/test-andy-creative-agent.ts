import assert from 'node:assert/strict';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_LIGHTROOM,
  DEFAULT_RETOUCH,
} from '../src/data/presets';
import {
  buildCreativeExecutionPlan,
  routePhotographyTask,
} from '../src/shared/creativeAgentContract';
import {
  getCreativeAgentExecutableToolNames,
  getPhotographyToolSpec,
} from '../src/shared/photographyToolRegistry';
import {
  CommandExecutionError,
  LuminaCommandEngine,
} from '../src/engine/commandEngine';
import {
  CreativePlanExecutor,
  CreativeToolAdapter,
  hasSubjectMaskOnLayers,
  mergeLightroomWithCreativeArgs,
  validateCreativePlan,
} from '../src/engine/planExecutor';
import { DEFAULT_MCP_BRIDGE_SETTINGS } from '../src/shared/mcpContract';
import {
  BackgroundSettings,
  EditorLayer,
  EditorSnapshot,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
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
  return JSON.parse(JSON.stringify(s)) as EditorSnapshot;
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
  };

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
      const nextStack = harness.history.slice(0, harness.historyIndex + 1);
      nextStack.push(cloneSnap(harness.working));
      harness.history = nextStack;
      harness.historyIndex = nextStack.length - 1;
      harness.stateRevision += 1;
    },
    performUndo: () => {
      if (harness.historyIndex <= 0) return false;
      harness.historyIndex -= 1;
      harness.working = cloneSnap(harness.history[harness.historyIndex]);
      harness.stateRevision += 1;
      return true;
    },
    performRedo: () => {
      if (harness.historyIndex >= harness.history.length - 1) return false;
      harness.historyIndex += 1;
      harness.working = cloneSnap(harness.history[harness.historyIndex]);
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

  // === Zadanie 1: Task Router + Registry checks ===
  const execTools = getCreativeAgentExecutableToolNames();
  assert.deepEqual(
    execTools.sort(),
    ['apply_adjustments', 'background_replace', 'birefnet_segmentation', 'redo', 'undo'].sort()
  );
  assert.equal(getPhotographyToolSpec('templates_and_presets')?.availableInCreativeAgentV3, false);
  assert.equal(getPhotographyToolSpec('templates_and_presets')?.implementedInBlueprintOnly, true);
  assert.equal(getPhotographyToolSpec('crop_and_framing')?.availableInCreativeAgentV3, false);
  assert.equal(getPhotographyToolSpec('text_overlay')?.availableInCreativeAgentV3, false);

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
  assert.equal(creativeRoute.backgroundSpec.solidColor, '#1D4ED8');
  assert.equal(creativeRoute.wantsLightingMatch, true);

  const ytBlueprintRoute = routePhotographyTask(
    'Zrób miniaturkę YouTube z mojego zdjęcia',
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
  assert.equal(ytBlueprintRoute.route, 'creative-studio-blueprint');
  assert.equal(ytBlueprintRoute.estimatedQwenCalls, 0);
  assert.equal(ytBlueprintRoute.blueprint.targetFormat.width, 1280);
  assert.equal(ytBlueprintRoute.blueprint.targetFormat.height, 720);
  assert.deepEqual(ytBlueprintRoute.blueprint.missingExecutableTools, [
    'templates_and_presets',
    'crop_and_framing',
    'text_overlay',
  ]);
  pass('Task Router rozróżnia deterministic (0 Qwen), automatic-photo (1 Qwen), creative-plan i creative-studio-blueprint');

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

  console.log(`\nALL ${passed} LUMINA-ANDY-03 CREATIVE AGENT TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('LUMINA-ANDY-03 CREATIVE AGENT TEST FAILED:', err);
  process.exit(1);
});
