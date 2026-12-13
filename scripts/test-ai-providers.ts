import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_LIGHTROOM,
  DEFAULT_RETOUCH,
} from '../src/data/presets';
import { attachMcpBridgeHub } from '../server/mcpBridgeHub';
import { AndyEngineClient } from '../server/andyEngineClient';
import { attachAndyEngineRoutes } from '../server/andyEngineRoutes';
import { attachAIProviderRoutes } from '../server/aiProviderRoutes';
import { GeminiPlannerClient } from '../server/geminiPlannerClient';
import { SiwcAuthClient } from '../server/siwcAuthClient';
import {
  CHATGPT_SIWC_REQUIRED_SCOPE,
  parseStrictInterpretJson,
} from '../src/shared/aiProviderContract';
import {
  AndyInterpretOutput,
  buildAndyInterpretAppContext,
  compileAndyProposal,
} from '../src/shared/andyEngineContract';
import { buildCreativeExecutionPlan } from '../src/shared/creativeAgentContract';
import { DEFAULT_MCP_BRIDGE_SETTINGS } from '../src/shared/mcpContract';
import { LuminaCommandEngine } from '../src/engine/commandEngine';
import {
  CreativePlanExecutor,
  CreativeToolAdapter,
  hasSubjectMaskOnLayers,
  mergeLightroomWithCreativeArgs,
} from '../src/engine/planExecutor';
import {
  AIProviderRegistry,
  AIProviderRouter,
} from '../src/engine/aiProviderRegistry';
import { CreativePlanService } from '../src/engine/creativePlanService';
import {
  EditorSnapshot,
  HistogramData,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
} from '../src/types/editor';

interface MockOpenAiState {
  lastAuthParams: URLSearchParams | null;
  lastTokenRequest: URLSearchParams | null;
  lastResponsesPayload: Record<string, unknown> | null;
  issuedScope: string;
  force429OnResponses: boolean;
  hangResponsesMs: number;
  refreshCount: number;
}

async function startMockOpenAiServer(state: MockOpenAiState) {
  const srv = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/oauth/authorize') {
      state.lastAuthParams = reqUrl.searchParams;
      const redirectUri = reqUrl.searchParams.get('redirect_uri')!;
      const oauthState = reqUrl.searchParams.get('state')!;
      const cb = new URL(redirectUri);
      cb.searchParams.set('code', 'mock_auth_code_123');
      cb.searchParams.set('state', oauthState);
      res.writeHead(302, { Location: cb.toString() });
      res.end();
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/oauth/token') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      state.lastTokenRequest = form;
      const grantType = form.get('grant_type');
      if (grantType === 'refresh_token') {
        state.refreshCount += 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: grantType === 'refresh_token' ? 'mock_chatgpt_access_refreshed' : 'mock_chatgpt_access_initial',
          refresh_token: 'mock_chatgpt_refresh_secret',
          id_token: 'mock_chatgpt_id_token_secret',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: state.issuedScope,
          client_id: 'oaiapp_mock_registered_client_001',
        })
      );
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'gpt-5.4-mini', object: 'model' },
            { id: 'gpt-5.4', object: 'model' },
            { id: 'whisper-1', object: 'model' },
          ],
        })
      );
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/responses') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      state.lastResponsesPayload = JSON.parse(
        Buffer.concat(chunks).toString('utf8')
      ) as Record<string, unknown>;

      if (state.hangResponsesMs > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, state.hangResponsesMs);
          req.on('close', () => {
            clearTimeout(t);
            resolve();
          });
        });
        if (res.destroyed || req.aborted) return;
      }

      if (state.force429OnResponses) {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '45',
        });
        res.end(
          JSON.stringify({
            error: {
              message: 'ChatGPT subscription usage limit reached',
              type: 'insufficient_quota',
            },
          })
        );
        return;
      }

      const validModelJson = JSON.stringify({
        intent: 'Dopasowanie oświetlenia postaci do niebieskiego tła',
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: 'apply_adjustments',
            arguments: {
              mode: 'delta',
              exposure: 0.25,
              shadows: 22,
              temperature: -4,
              clarity: 8,
              reason: 'Harmonia tonów skóry i ekspozycji z nowym niebieskim tłem',
            },
          },
        ],
        executed: false,
      });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      const half = Math.floor(validModelJson.length / 2);
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: validModelJson.slice(0, half),
        })}\n\n`
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: validModelJson.slice(half),
        })}\n\n`
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed',
          response: { output_text: validModelJson },
        })}\n\n`
      );
      res.end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

function makeTestHistogram(): HistogramData {
  const bins = new Array<number>(64).fill(10);
  bins[32] = 120;
  return { luma: bins, r: bins, g: bins, b: bins };
}

function makeTestAppContext() {
  return buildAndyInterpretAppContext({
    lightroom: { ...DEFAULT_LIGHTROOM },
    canUndo: false,
    canRedo: false,
    historyIndex: 0,
    historyLength: 1,
    histogram: makeTestHistogram(),
  });
}

function makeInMemoryEditorHarness() {
  const samplePhoto: SamplePhoto = {
    id: 'photo-1',
    name: 'Test.jpg',
    src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    category: 'Test',
    cameraMeta: '50mm · f/2.0 · ISO 100',
  };

  const photoLayer: PhotoLayer = {
    id: 'layer-main-photo',
    type: 'photo',
    role: 'main',
    name: 'Zdjęcie testowe',
    imageSrc: samplePhoto.src,
    visible: true,
    locked: false,
    opacity: 100,
    x: 400,
    y: 300,
    width: 800,
    height: 600,
    rotation: 0,
    blendMode: 'source-over',
    applyDevelop: true,
    applyRetouch: true,
  };

  let snap: EditorSnapshot = {
    templateId: 'original',
    canvasWidth: 800,
    canvasHeight: 600,
    lightroom: JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM)) as LightroomSettings,
    retouch: { ...DEFAULT_RETOUCH },
    background: { ...DEFAULT_BACKGROUND },
    layers: [photoLayer],
    layerGroups: [],
    guides: [],
  };

  let history: EditorSnapshot[] = [JSON.parse(JSON.stringify(snap))];
  let historyIdx = 0;
  let stateRevision = 1;

  const commitSnap = (next: EditorSnapshot) => {
    const cloned = JSON.parse(JSON.stringify(next)) as EditorSnapshot;
    history = history.slice(0, historyIdx + 1);
    history.push(cloned);
    historyIdx = history.length - 1;
    snap = JSON.parse(JSON.stringify(cloned)) as EditorSnapshot;
    stateRevision += 1;
  };

  const engine = new LuminaCommandEngine({
    getState: () => ({
      projectId: 'proj-test-providers',
      projectName: 'Test Providers',
      activePhoto: samplePhoto,
      templateId: snap.templateId,
      canvasWidth: snap.canvasWidth,
      canvasHeight: snap.canvasHeight,
      lightroom: snap.lightroom,
      retouch: snap.retouch,
      background: snap.background,
      layers: snap.layers,
      canUndo: historyIdx > 0,
      canRedo: historyIdx < history.length - 1,
      historyIndex: historyIdx,
      historyLength: history.length,
      stateRevision,
      histogram: makeTestHistogram(),
      renderedCanvas: null,
    }),
    getMcpSettings: () => ({
      ...DEFAULT_MCP_BRIDGE_SETTINGS,
      approvedProjectIds: ['proj-test-providers'],
    }),
    approveProject: () => {},
    setPreviewConsent: () => {},
    applyLightroomAtomic: (nextLightroom) => {
      const next = JSON.parse(JSON.stringify(snap)) as EditorSnapshot;
      next.lightroom = nextLightroom;
      commitSnap(next);
    },
    performUndo: () => {
      if (historyIdx <= 0) return false;
      historyIdx -= 1;
      snap = JSON.parse(JSON.stringify(history[historyIdx])) as EditorSnapshot;
      stateRevision += 1;
      return true;
    },
    performRedo: () => {
      if (historyIdx >= history.length - 1) return false;
      historyIdx += 1;
      snap = JSON.parse(JSON.stringify(history[historyIdx])) as EditorSnapshot;
      stateRevision += 1;
      return true;
    },
    requestUserApproval: async () => true,
    appendAuditEntry: () => {},
  });

  const adapter: CreativeToolAdapter<EditorSnapshot> = {
    getProjectName: () => samplePhoto.name,
    hasActivePhoto: () => true,
    getLayers: () => snap.layers,
    hasExistingSubjectMask: () => hasSubjectMaskOnLayers(snap.layers),
    getStateGuard: () => ({
      projectId: 'proj-test-providers',
      stateRevision,
      historyIndex: historyIdx,
    }),
    captureWorkingSnapshot: () => JSON.parse(JSON.stringify(snap)) as EditorSnapshot,
    restoreWorkingSnapshot: (s) => {
      snap = JSON.parse(JSON.stringify(s)) as EditorSnapshot;
    },
    runBiRefNetSegmentation: async (args) => {
      const target = snap.layers[0] as PhotoLayer;
      if (args.reuseExistingMask && target.maskSrc && target.maskEnabled) {
        return { summary: 'Pominięto — użyto istniejącej maski.' };
      }
      target.maskSrc = 'data:image/png;base64,MOCK_MASK';
      target.maskEnabled = true;
      return { backend: 'webgpu', summary: 'Wygenerowano maskę BiRefNet (mock).' };
    },
    applyWorkingBackground: async (args) => {
      snap.background = {
        ...snap.background,
        mode: args.mode,
        solidColor: args.solidColor,
        visible: args.mode !== 'transparent',
      };
      return { summary: `Zmieniono tło na ${args.solidColor}` };
    },
    applyWorkingAdjustments: async (args) => {
      snap.lightroom = mergeLightroomWithCreativeArgs(snap.lightroom, args);
      return { summary: 'Zastosowano korekcję oświetlenia' };
    },
    renderWorkingPreview: async () => 'data:image/jpeg;base64,MOCK_PREVIEW',
    commitWorkingPreviewAsSingleUndo: async (info) => {
      commitSnap(info.postPreviewSnapshot);
    },
  };

  return {
    engine,
    adapter,
    getSnapshot: () => snap,
    getHistoryIndex: () => historyIdx,
    getHistoryLength: () => history.length,
  };
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-providers-test-'));
  const siwcAuthPath = path.join(tmpDir, 'siwc-auth.json');
  const andyAuthPath = path.join(tmpDir, 'andy-auth.json');

  const mockOpenAiState: MockOpenAiState = {
    lastAuthParams: null,
    lastTokenRequest: null,
    lastResponsesPayload: null,
    issuedScope: `openid profile email offline_access resource.invoke ${CHATGPT_SIWC_REQUIRED_SCOPE}`,
    force429OnResponses: false,
    hangResponsesMs: 0,
    refreshCount: 0,
  };

  const mockOpenAi = await startMockOpenAiServer(mockOpenAiState);

  const siwcClient = new SiwcAuthClient({
    authFilePath: siwcAuthPath,
    authorizeEndpoint: `${mockOpenAi.baseUrl}/oauth/authorize`,
    tokenEndpoint: `${mockOpenAi.baseUrl}/oauth/token`,
    modelsEndpoint: `${mockOpenAi.baseUrl}/v1/models`,
    responsesEndpoint: `${mockOpenAi.baseUrl}/v1/responses`,
    allowTestLoopbackEndpoints: true,
    openBrowserImpl: async (authUrl) => {
      // Simulate real browser redirect hitting authorize endpoint -> loopback callback
      const r1 = await fetch(authUrl, { redirect: 'manual' });
      const loc = r1.headers.get('location');
      assert.ok(loc, 'Authorize endpoint powinien przekierować na callback 127.0.0.1');
      const r2 = await fetch(loc);
      assert.equal(r2.status, 200);
      return true;
    },
  });

  const geminiClient = new GeminiPlannerClient({
    generateContentOverride: async () => ({
      text: JSON.stringify({
        intent: 'Ciepłe zbalansowanie kolorystyki zdjęcia przez Gemini',
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: 'apply_adjustments',
            arguments: {
              mode: 'delta',
              temperature: 12,
              shadows: 18,
              reason: 'Lekkie ocieplenie tonów',
            },
          },
        ],
        executed: false,
      }),
    }),
  });

  const andyClient = new AndyEngineClient({ authFilePath: andyAuthPath });
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  let boundPort = 0;
  const mcpHub = attachMcpBridgeHub(app, {
    getPort: () => boundPort,
    getAppRoot: () => tmpDir,
  });
  attachAndyEngineRoutes(app, {
    uiAuthMiddlewares: mcpHub.uiAuthMiddlewares,
    client: andyClient,
  });
  attachAIProviderRoutes(app, {
    uiAuthMiddlewares: mcpHub.uiAuthMiddlewares,
    andyClient,
    siwcClient,
    geminiClient,
  });

  const appServer = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  boundPort = (appServer.address() as { port: number }).port;
  const baseApi = `http://127.0.0.1:${boundPort}`;
  const uiToken = mcpHub.getUiToken();

  const apiCall = async <T = unknown>(
    routePath: string,
    method: 'GET' | 'POST',
    body?: unknown
  ): Promise<{ status: number; json: T }> => {
    const resp = await fetch(`${baseApi}${routePath}`, {
      method,
      headers: {
        'X-Lumina-UI': '1',
        Authorization: `Bearer ${uiToken}`,
        Origin: baseApi,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await resp.text();
    return {
      status: resp.status,
      json: (text ? JSON.parse(text) : {}) as T,
    };
  };

  try {
    // TEST 1: Official SIWC PKCE OAuth + dynamic registration -> issued oaiapp_ client_id
    console.log('1/12 Test SIWC OAuth PKCE + dynamic client registration...');
    const startRes = await apiCall<{ ok: boolean; status: { chatgpt: { authState: string; clientId: string; extAgentHostId: string; hasRequiredTokenScope: boolean } } }>(
      '/api/providers/chatgpt/auth/start',
      'POST',
      { openBrowser: true }
    );
    assert.equal(startRes.status, 200);
    assert.equal(mockOpenAiState.lastAuthParams?.get('code_challenge_method'), 'S256');
    assert.equal(mockOpenAiState.lastAuthParams?.get('client_id'), 'dynamic_agent_client');
    assert.ok(mockOpenAiState.lastAuthParams?.get('ext_agent_host_id')?.startsWith('urn:uuid:'));

    const pollRes = await apiCall<{ completed: boolean; status: { activeProvider: string; switchSuggestionPending: boolean; chatgpt: { authState: string; clientId: string; hasRequiredTokenScope: boolean } } }>(
      '/api/providers/chatgpt/auth/poll',
      'GET'
    );
    assert.equal(pollRes.status, 200);
    assert.equal(pollRes.json.completed, true);
    assert.equal(pollRes.json.status.chatgpt.authState, 'authenticated');
    assert.equal(pollRes.json.status.chatgpt.clientId, 'oaiapp_mock_registered_client_001');
    assert.notEqual(pollRes.json.status.chatgpt.clientId, 'dynamic_agent_client');
    assert.equal(pollRes.json.status.chatgpt.hasRequiredTokenScope, true);

    // TEST 6: No auto-switch without user consent!
    console.log('2/12 Test braku wymuszonego przełączenia dostawcy bez zgody użytkownika...');
    assert.equal(pollRes.json.status.activeProvider, 'andy-local');
    assert.equal(pollRes.json.status.switchSuggestionPending, true);

    // Explicit user selection -> switches to ChatGPT
    const selectRes = await apiCall<{ activeProvider: string; switchSuggestionPending: boolean }>(
      '/api/providers/select',
      'POST',
      { providerId: 'chatgpt' }
    );
    assert.equal(selectRes.status, 200);
    assert.equal(selectRes.json.activeProvider, 'chatgpt');
    assert.equal(selectRes.json.switchSuggestionPending, false);

    // TEST 3: Model discovery from GET /v1/models
    console.log('3/12 Test pobierania modeli przez GET /v1/models...');
    const modelsRes = await apiCall<{ ok: boolean; models: Array<{ id: string }> }>(
      '/api/providers/chatgpt/models',
      'POST',
      {}
    );
    assert.equal(modelsRes.status, 200);
    assert.ok(modelsRes.json.models.some((m) => m.id === 'gpt-5.4-mini'));
    assert.ok(!modelsRes.json.models.some((m) => m.id === 'whisper-1'));

    // TEST 4: Zero token leakage to HTTP status or plaintext auth file
    console.log('4/12 Test braku wycieku tokenów w API oraz w pliku na dysku...');
    const statusText = JSON.stringify(pollRes.json);
    assert.ok(!statusText.includes('mock_chatgpt_access_initial'));
    assert.ok(!statusText.includes('mock_chatgpt_refresh_secret'));
    const diskRaw = fs.readFileSync(siwcAuthPath, 'utf8');
    assert.ok(!diskRaw.includes('mock_chatgpt_access_initial'));
    assert.ok(!diskRaw.includes('mock_chatgpt_refresh_secret'));
    assert.ok(diskRaw.includes('encryptedPayload'));

    // TEST 8: Privacy default (histogram+metadata ONLY) + explicit cloud consent guard
    console.log('5/12 Test prywatności fotografii i blokady obrazu bez zgody...');
    const dummyPreview = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const blockedImg = await apiCall<{ ok: false; error: { code: string } }>(
      '/api/providers/plan',
      'POST',
      {
        providerId: 'chatgpt',
        command: 'Ociepl zdjęcie',
        appContext: makeTestAppContext() as unknown as Record<string, unknown>,
        includeImagePreview: true,
        cloudImageConsentGranted: false,
        previewDataUrl: dummyPreview,
      }
    );
    assert.equal(blockedImg.status, 403);
    assert.equal(blockedImg.json.error.code, 'CLOUD_IMAGE_CONSENT_REQUIRED');

    // Without image: succeeds with imageAttached=false and store=false, stream=true
    const textOnlyPlan = await apiCall<{
      ok: true;
      providerId: string;
      imageAttached: boolean;
      fallbackUsed: false;
      output: AndyInterpretOutput;
      inferenceMs: number;
      planValidationMs: number;
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(textOnlyPlan.status, 200);
    assert.equal(textOnlyPlan.json.providerId, 'chatgpt');
    assert.equal(textOnlyPlan.json.imageAttached, false);
    assert.equal(textOnlyPlan.json.fallbackUsed, false);
    assert.equal(mockOpenAiState.lastResponsesPayload?.store, false);
    assert.equal(mockOpenAiState.lastResponsesPayload?.stream, true);
    assert.equal(
      Object.prototype.hasOwnProperty.call(mockOpenAiState.lastResponsesPayload || {}, 'temperature'),
      false
    );

    // Grant consent explicitly -> imageAttached=true works
    await apiCall('/api/providers/privacy', 'POST', {
      providerId: 'chatgpt',
      allowCloudImagePreview: true,
    });
    const imgPlan = await apiCall<{ ok: true; imageAttached: boolean }>(
      '/api/providers/plan',
      'POST',
      {
        providerId: 'chatgpt',
        command: 'Dopasuj światło',
        appContext: makeTestAppContext() as unknown as Record<string, unknown>,
        includeImagePreview: true,
        cloudImageConsentGranted: true,
        previewDataUrl: dummyPreview,
      }
    );
    assert.equal(imgPlan.status, 200);
    assert.equal(imgPlan.json.imageAttached, true);

    // TEST 5: Multi-step creative execution ("Zamień tło na niebieskie i dopasuj oświetlenie postaci") -> Preview -> Commit -> Undo -> Redo
    console.log('6/12 Test wykonania planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo...');
    const harness = makeInMemoryEditorHarness();
    const compiledFromChatGpt = compileAndyProposal(
      textOnlyPlan.json.output,
      harness.getSnapshot().lightroom,
      { canUndo: false, canRedo: false }
    );
    assert.equal(compiledFromChatGpt.kind, 'adjustments');
    const creativePlan = buildCreativeExecutionPlan({
      requestId: 'req-cg-test-1',
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      backgroundSpec: { mode: 'solid', solidColor: '#1D4ED8', labelPl: 'niebieski (#1D4ED8)' },
      currentLightroom: harness.getSnapshot().lightroom,
      hasExistingMask: false,
      plannerSource: 'qwen-assisted',
      qwenLightingArgs: compiledFromChatGpt.compiledArgs,
    });
    const executor = new CreativePlanExecutor();
    const session = await executor.executePreview(creativePlan, harness.adapter, {
      expectedState: harness.adapter.getStateGuard(),
      contextBuildMs: 4,
      qwenInferenceMs: textOnlyPlan.json.inferenceMs,
      qwenCallCount: 1,
    });
    assert.equal(session.status, 'PREVIEW_READY');
    assert.equal(harness.getHistoryLength(), 1); // Preview must not commit Undo step yet
    const committed = await executor.commitPreview(session, harness.adapter);
    assert.equal(committed.status, 'committed');
    assert.equal(harness.getHistoryLength(), 2);
    assert.equal(harness.getSnapshot().background.solidColor, '#1D4ED8');
    assert.equal(harness.getSnapshot().lightroom.exposure, 0.25);

    await harness.engine.execute('undo', {}, { source: 'andy', actor: 'Test Undo', requestId: 'u1' });
    assert.equal(harness.getSnapshot().background.mode, 'photo');
    assert.equal(harness.getSnapshot().lightroom.exposure, 0);

    await harness.engine.execute('redo', {}, { source: 'andy', actor: 'Test Redo', requestId: 'r1' });
    assert.equal(harness.getSnapshot().background.solidColor, '#1D4ED8');
    assert.equal(harness.getSnapshot().lightroom.exposure, 0.25);

    // TEST 7: HTTP 429 Quota exhaustion -> Zero paid fallback
    console.log('7/12 Test wyczerpania kwoty ChatGPT (429) i braku auto-fallbacku...');
    mockOpenAiState.force429OnResponses = true;
    const quotaFail = await apiCall<{ ok: false; error: { code: string; quotaExhausted?: boolean } }>(
      '/api/providers/plan',
      'POST',
      {
        providerId: 'chatgpt',
        command: 'Ociepl zdjęcie',
        appContext: makeTestAppContext() as unknown as Record<string, unknown>,
        includeImagePreview: false,
        cloudImageConsentGranted: false,
      }
    );
    assert.equal(quotaFail.status, 429);
    assert.equal(quotaFail.json.error.code, 'CHATGPT_QUOTA_EXHAUSTED');
    assert.equal(quotaFail.json.error.quotaExhausted, true);
    mockOpenAiState.force429OnResponses = false;

    // TEST 9: Gemini Free-Tier planner readiness & no-key protection
    console.log('8/12 Test adaptera Gemini (mock + brak klucza bez fallbacku)...');
    const geminiPlan = await apiCall<{ ok: true; providerId: string; modelId: string }>(
      '/api/providers/plan',
      'POST',
      {
        providerId: 'gemini',
        command: 'Ociepl zdjęcie',
        appContext: makeTestAppContext() as unknown as Record<string, unknown>,
        includeImagePreview: false,
        cloudImageConsentGranted: false,
      }
    );
    assert.equal(geminiPlan.status, 200);
    assert.equal(geminiPlan.json.providerId, 'gemini');
    assert.equal(geminiPlan.json.modelId, 'gemini-3.5-flash-lite');

    // Unconfigured Gemini client without key must return 503 GEMINI_SERVER_KEY_MISSING cleanly
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const bareGemini = new GeminiPlannerClient();
    await assert.rejects(
      () =>
        bareGemini.generatePlan({
          command: 'Ociepl zdjęcie',
          appContext: makeTestAppContext() as unknown as Record<string, unknown>,
          includeImagePreview: false,
        }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'GEMINI_SERVER_KEY_MISSING'
    );
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;

    // TEST 10 & 12: Offline deterministic path via CreativePlanService & separated timings
    console.log('9/12 Test ścieżki deterministycznej i rozdzielonych pomiarów czasu...');
    const registry = new AIProviderRegistry();
    const router = new AIProviderRouter(registry);
    const service = new CreativePlanService(router);
    const detOutcome = await service.generateActionablePlan({
      requestId: 'det-time-test',
      command: 'Ustaw ekspozycję na 0.5 EV',
      selectedProviderId: 'andy-local',
      statusSnapshot: null,
      routerContext: {
        canUndo: true,
        canRedo: false,
        hasActivePhoto: true,
        hasExistingMask: false,
        currentLightroom: { ...DEFAULT_LIGHTROOM },
        canvasWidth: 800,
        canvasHeight: 600,
        templateId: 'original',
      },
      hasExistingMask: false,
      buildAppContext: makeTestAppContext,
      currentLightroom: { ...DEFAULT_LIGHTROOM },
      historyState: { canUndo: true, canRedo: false },
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(detOutcome.kind, 'deterministic');
    assert.equal(detOutcome.timing.inferenceMs, 0);
    assert.ok(detOutcome.timing.totalMs >= 0);

    // TEST 11: Real AbortController cancellation on /api/providers/plan/:requestId/cancel
    console.log('10/12 Test anulowania strumienia SSE przez AbortController...');
    mockOpenAiState.hangResponsesMs = 4000;
    const cancelReqId = `cancel-${crypto.randomUUID()}`;
    const pendingReq = apiCall<{ ok: boolean }>(
      '/api/providers/plan',
      'POST',
      {
        requestId: cancelReqId,
        providerId: 'chatgpt',
        command: 'Ociepl zdjęcie',
        appContext: makeTestAppContext() as unknown as Record<string, unknown>,
        includeImagePreview: false,
        cloudImageConsentGranted: false,
      }
    ).catch((e) => ({ status: 499, json: { err: String(e) } }));
    await new Promise((r) => setTimeout(r, 120));
    const cancelAck = await apiCall<{ ok: true; cancelled: boolean }>(
      `/api/providers/plan/${cancelReqId}/cancel`,
      'POST',
      {}
    );
    assert.equal(cancelAck.status, 200);
    assert.equal(cancelAck.json.cancelled, true);
    await pendingReq;
    mockOpenAiState.hangResponsesMs = 0;

    // TEST 2: Missing required chatgpt.tokens.use.direct scope blocks inference with HTTP 403
    console.log('11/12 Test blokady inferencji przy braku zakresu chatgpt.tokens.use.direct...');
    const restrictedSiwc = new SiwcAuthClient({
      authFilePath: path.join(tmpDir, 'siwc-restricted.json'),
      authorizeEndpoint: `${mockOpenAi.baseUrl}/oauth/authorize`,
      tokenEndpoint: `${mockOpenAi.baseUrl}/oauth/token`,
      modelsEndpoint: `${mockOpenAi.baseUrl}/v1/models`,
      responsesEndpoint: `${mockOpenAi.baseUrl}/v1/responses`,
      allowTestLoopbackEndpoints: true,
      openBrowserImpl: async (authUrl) => {
        const r1 = await fetch(authUrl, { redirect: 'manual' });
        await fetch(r1.headers.get('location')!);
        return true;
      },
    });
    mockOpenAiState.issuedScope = 'openid profile email offline_access';
    await restrictedSiwc.startAuthFlow({ openBrowser: true });
    assert.equal(restrictedSiwc.getPublicStatus().hasRequiredTokenScope, false);
    await assert.rejects(
      () =>
        restrictedSiwc.generatePlan({
          command: 'Ociepl zdjęcie',
          appContext: makeTestAppContext() as unknown as Record<string, unknown>,
          includeImagePreview: false,
        }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'SIWC_MISSING_REQUIRED_SCOPE'
    );

    // Extra sanity check on parseStrictInterpretJson fence stripping
    console.log('12/12 Test walidacji parseStrictInterpretJson oraz wylogowania SIWC...');
    const parsedFence = parseStrictInterpretJson(
      '```json\n{"intent":"Test","needs_clarification":false,"clarification_question":null,"proposed_actions":[{"name":"undo","arguments":{}}],"executed":false}\n```'
    );
    assert.equal(parsedFence.ok, true);

    const logoutRes = await apiCall<{ ok: true; status: { chatgpt: { authState: string } } }>(
      '/api/providers/chatgpt/auth/logout',
      'POST',
      {}
    );
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.json.status.chatgpt.authState, 'signed-out');

    console.log('\nWSZYSTKIE 12 TESTÓW WIELOMODELOWYCH ZAKOŃCZONE SUKCESEM (MOCK PASS + INTEGRATION PASS).');
  } finally {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await mockOpenAi.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAIL:', err);
  process.exit(1);
});
