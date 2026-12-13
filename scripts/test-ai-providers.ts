import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_FACE_LANDMARKS,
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
  AIProviderPlanResponse,
  AIProvidersStatusResponse,
  CHATGPT_SIWC_REQUIRED_SCOPE,
  parseStrictInterpretJson,
  parseStrictPlannerResponse,
} from '../src/shared/aiProviderContract';
import {
  AndyInterpretOutput,
  buildAndyInterpretAppContext,
  compileAndyProposal,
} from '../src/shared/andyEngineContract';
import { buildCreativeExecutionPlan } from '../src/shared/creativeAgentContract';
import { DEFAULT_MCP_BRIDGE_SETTINGS } from '../src/shared/mcpContract';
import { LuminaCommandEngine } from '../src/engine/commandEngine';
import { createBrowserCreativeToolAdapter } from '../src/engine/creativeBrowserAdapter';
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
  TextLayer,
} from '../src/types/editor';

interface MockIdTokenOverrides {
  iss?: string;
  aud?: string;
  nonce?: string;
  exp?: number;
  tamperSignature?: boolean;
  kid?: string;
}

interface MockOpenAiState {
  lastAuthParams: URLSearchParams | null;
  allAuthClientIds: string[];
  lastTokenRequest: URLSearchParams | null;
  lastResponsesPayload: Record<string, unknown> | null;
  allResponsesPayloads: Array<Record<string, unknown>>;
  responsesRequestCount: number;
  issuedScope: string;
  force429OnResponses: boolean;
  forceModelNotFound: boolean;
  forceResponsesParamsError: boolean;
  omitResponseCompleted: boolean;
  forceResponseIncomplete: boolean;
  forceInvalidJsonInPlan: boolean;
  hangResponsesMs: number;
  refreshCount: number;
  revocationCount: number;
  callbackOmitClientId: boolean;
  callbackClientIdOverride: string | null;
  callbackOverrideState: string | null;
  forceTokenInvalidGrant: boolean;
  omitIdToken: boolean;
  idTokenOverrides: MockIdTokenOverrides | null;
  modelsStatusOverride: number | null;
  modelsResponseOverride: unknown | undefined;
  customPlanText: string | null;
}

function createMockRsaJwks() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const kid = 'mock-openai-siwc-kid-1';
  const publicJwk = {
    ...jwk,
    kid,
    use: 'sig',
    alg: 'RS256',
  };

  const signIdToken = (claims: Record<string, unknown>, overrides?: MockIdTokenOverrides | null) => {
    const header = {
      alg: 'RS256',
      typ: 'JWT',
      kid: overrides?.kid ?? kid,
    };
    const finalClaims: Record<string, unknown> = {
      ...claims,
      ...(overrides?.iss !== undefined ? { iss: overrides.iss } : {}),
      ...(overrides?.aud !== undefined ? { aud: overrides.aud } : {}),
      ...(overrides?.nonce !== undefined ? { nonce: overrides.nonce } : {}),
      ...(overrides?.exp !== undefined ? { exp: overrides.exp } : {}),
    };
    const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(finalClaims), 'utf8').toString('base64url');
    const signingInput = `${h}.${p}`;
    const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey);
    if (overrides?.tamperSignature) {
      sig[0] = sig[0] ^ 0xff;
    }
    return `${signingInput}.${sig.toString('base64url')}`;
  };

  return { publicJwk, signIdToken };
}

async function startMockOpenAiServer(state: MockOpenAiState) {
  const { publicJwk, signIdToken } = createMockRsaJwks();
  const pendingNoncesByCode = new Map<string, string>();
  const ISSUED_CLIENT_ID = 'oaiapp_mock_registered_client_001';

  const srv = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/.well-known/jwks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/oauth/authorize') {
      state.lastAuthParams = reqUrl.searchParams;
      const reqClientId = reqUrl.searchParams.get('client_id') || '';
      state.allAuthClientIds.push(reqClientId);
      const redirectUri = reqUrl.searchParams.get('redirect_uri')!;
      const oauthState = state.callbackOverrideState ?? reqUrl.searchParams.get('state')!;
      const nonce = reqUrl.searchParams.get('nonce') || '';
      const code = `mock_auth_code_${crypto.randomBytes(6).toString('hex')}`;
      pendingNoncesByCode.set(code, nonce);

      const cb = new URL(redirectUri);
      cb.searchParams.set('code', code);
      cb.searchParams.set('state', oauthState);
      // Official SIWC contract: dynamic registration returns issued client_id in callback query
      if (!state.callbackOmitClientId) {
        const cbClientId =
          state.callbackClientIdOverride ??
          (reqClientId === 'dynamic_agent_client' ? ISSUED_CLIENT_ID : reqClientId);
        if (cbClientId) {
          cb.searchParams.set('client_id', cbClientId);
        }
      }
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
      const clientId = form.get('client_id') || '';

      // Official contract: token endpoint MUST reject placeholder dynamic_agent_client
      if (!clientId || clientId === 'dynamic_agent_client') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_client',
            error_description: 'dynamic_agent_client cannot be used at token endpoint',
          })
        );
        return;
      }

      if (grantType === 'authorization_code' && state.forceTokenInvalidGrant) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Authorization code expired',
          })
        );
        return;
      }

      if (grantType === 'refresh_token') {
        state.refreshCount += 1;
      }

      const code = form.get('code') || '';
      const expectedNonce = pendingNoncesByCode.get(code) ?? '';
      const nowSec = Math.floor(Date.now() / 1000);
      const idToken = state.omitIdToken
        ? undefined
        : signIdToken(
            {
              iss: 'https://auth.openai.com',
              sub: 'user_siwc_mock_sub_01',
              aud: clientId,
              iat: nowSec,
              exp: nowSec + 3600,
              ...(grantType === 'authorization_code' ? { nonce: expectedNonce } : {}),
            },
            state.idTokenOverrides
          );

      // Official contract: token response does NOT return client_id
      const tokenPayload: Record<string, unknown> = {
        access_token:
          grantType === 'refresh_token'
            ? 'mock_chatgpt_access_refreshed'
            : 'mock_chatgpt_access_initial',
        refresh_token:
          grantType === 'refresh_token'
            ? 'mock_chatgpt_refresh_rotated'
            : 'mock_chatgpt_refresh_secret',
        ...(idToken ? { id_token: idToken } : {}),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: state.issuedScope,
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(tokenPayload));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/oauth/revoke') {
      state.revocationCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/v1/models') {
      if (state.modelsStatusOverride !== null) {
        res.writeHead(state.modelsStatusOverride, {
          'Content-Type': 'application/json',
          'x-request-id': 'req_mock_models_err',
        });
        res.end(JSON.stringify(state.modelsResponseOverride ?? { error: { message: 'Models error' } }));
        return;
      }

      const body =
        state.modelsResponseOverride !== undefined
          ? state.modelsResponseOverride
          : {
              // Official SIWC /v1/models format: models[] with slug, display_name, visibility
              // Intentionally non-alphabetical & non-gpt slug to prove server order preservation and no prefix filtering
              models: [
                {
                  slug: 'codex-mini-latest',
                  display_name: 'Codex Mini',
                  visibility: 'list',
                  supported_reasoning_levels: [],
                },
                {
                  slug: 'hidden-internal-checkpoint',
                  display_name: 'Hidden Internal',
                  visibility: 'hide',
                },
                {
                  slug: 'alpha-model',
                  display_name: 'Alpha Studio Model',
                  visibility: 'list',
                },
              ],
            };

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-request-id': 'req_mock_models_ok',
      });
      res.end(JSON.stringify(body));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/responses') {
      state.responsesRequestCount += 1;
      const reqId = `req_mock_resp_${state.responsesRequestCount}`;
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const parsedPayload = JSON.parse(
        Buffer.concat(chunks).toString('utf8')
      ) as Record<string, unknown>;
      state.lastResponsesPayload = parsedPayload;
      state.allResponsesPayloads.push(parsedPayload);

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
          'x-request-id': reqId,
        });
        res.end(
          JSON.stringify({
            error: {
              message: 'ChatGPT subscription usage limit reached',
              type: 'insufficient_quota',
              code: 'subscription_sharing_usage_limit_exceeded',
            },
          })
        );
        return;
      }

      if (state.forceModelNotFound) {
        res.writeHead(400, {
          'Content-Type': 'application/json',
          'x-request-id': reqId,
        });
        res.end(
          JSON.stringify({
            error: {
              message: 'The model is not supported when using Codex with a ChatGPT account.',
              type: 'invalid_request_error',
              code: 'model_not_found',
              param: 'model',
            },
          })
        );
        return;
      }

      if (state.forceResponsesParamsError) {
        res.writeHead(400, {
          'Content-Type': 'application/json',
          'x-request-id': reqId,
        });
        res.end(
          JSON.stringify({
            error: {
              message: 'Unsupported parameter temperature',
              type: 'invalid_request_error',
              code: 'subscription_sharing_unsupported_capability',
              param: 'temperature',
            },
          })
        );
        return;
      }

      const inputArr = Array.isArray(parsedPayload.input) ? parsedPayload.input : [];
      const firstItem =
        inputArr.length > 0 && inputArr[0] && typeof inputArr[0] === 'object'
          ? (inputArr[0] as Record<string, unknown>)
          : null;
      const isMinimalTest =
        inputArr.length === 1 && firstItem?.content === 'Odpowiedz dokładnie: LUMINA_OK';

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

      const responseText = isMinimalTest
        ? 'LUMINA_OK'
        : state.forceInvalidJsonInPlan
          ? 'TO NIE JEST POPRAWNY JSON'
          : state.customPlanText ?? validModelJson;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'x-request-id': reqId,
      });

      if (state.forceResponseIncomplete) {
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: 'response.output_text.delta',
            delta: responseText.slice(0, 4),
          })}\n\n`
        );
        res.write(
          `event: response.incomplete\ndata: ${JSON.stringify({
            type: 'response.incomplete',
            response: { id: reqId, status: 'incomplete' },
          })}\n\n`
        );
        res.end();
        return;
      }

      const half = Math.max(1, Math.floor(responseText.length / 2));
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: responseText.slice(0, half),
        })}\n\n`
      );
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: responseText.slice(half),
        })}\n\n`
      );
      if (!state.omitResponseCompleted) {
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: 'response.completed',
            response: { id: reqId, status: 'completed', output_text: responseText },
          })}\n\n`
        );
      }
      res.end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    signIdToken,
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

  const browserComposition = createBrowserCreativeToolAdapter({
    getRuntime: () => ({
      activeProjectId: 'proj-test-providers',
      activePhoto: samplePhoto,
      activeTemplateId: snap.templateId,
      canvasWidth: snap.canvasWidth,
      canvasHeight: snap.canvasHeight,
      lightroom: snap.lightroom,
      retouch: snap.retouch,
      background: snap.background,
      layers: snap.layers,
      layerGroups: snap.layerGroups ?? [],
      guides: snap.guides ?? [],
      landmarks: DEFAULT_FACE_LANDMARKS,
      historyIndex: historyIdx,
      stateRevision,
    }),
    applyWorkingSnapshot: (next) => {
      snap = JSON.parse(JSON.stringify(next)) as EditorSnapshot;
    },
    ensureImageLoaded: async () => ({ naturalWidth: 0, naturalHeight: 0 }) as HTMLImageElement,
    getRenderedCanvas: () => null,
    commitSingleUndoSnapshot: () => {},
  });
  adapter.applyWorkingTemplateOrPreset = browserComposition.applyWorkingTemplateOrPreset;
  adapter.applyWorkingCropAndFraming = browserComposition.applyWorkingCropAndFraming;
  adapter.applyWorkingTextOverlay = browserComposition.applyWorkingTextOverlay;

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
    allAuthClientIds: [],
    lastTokenRequest: null,
    lastResponsesPayload: null,
    allResponsesPayloads: [],
    responsesRequestCount: 0,
    issuedScope: `openid profile email offline_access resource.invoke ${CHATGPT_SIWC_REQUIRED_SCOPE}`,
    force429OnResponses: false,
    forceModelNotFound: false,
    forceResponsesParamsError: false,
    omitResponseCompleted: false,
    forceResponseIncomplete: false,
    forceInvalidJsonInPlan: false,
    hangResponsesMs: 0,
    refreshCount: 0,
    revocationCount: 0,
    callbackOmitClientId: false,
    callbackClientIdOverride: null,
    callbackOverrideState: null,
    forceTokenInvalidGrant: false,
    omitIdToken: false,
    idTokenOverrides: null,
    modelsStatusOverride: null,
    modelsResponseOverride: undefined,
    customPlanText: null,
  };

  const mockOpenAi = await startMockOpenAiServer(mockOpenAiState);

  const createTestSiwcClient = (authFile: string, openBrowserOverride?: (url: string) => Promise<boolean>) =>
    new SiwcAuthClient({
      authFilePath: authFile,
      authorizeEndpoint: `${mockOpenAi.baseUrl}/oauth/authorize`,
      tokenEndpoint: `${mockOpenAi.baseUrl}/oauth/token`,
      jwksEndpoint: `${mockOpenAi.baseUrl}/.well-known/jwks.json`,
      revocationEndpoint: `${mockOpenAi.baseUrl}/oauth/revoke`,
      expectedIssuer: 'https://auth.openai.com',
      modelsEndpoint: `${mockOpenAi.baseUrl}/v1/models`,
      responsesEndpoint: `${mockOpenAi.baseUrl}/v1/responses`,
      allowTestLoopbackEndpoints: true,
      openBrowserImpl:
        openBrowserOverride ??
        (async (authUrl) => {
          const r1 = await fetch(authUrl, { redirect: 'manual' });
          const loc = r1.headers.get('location');
          assert.ok(loc, 'Authorize endpoint powinien przekierować na callback 127.0.0.1');
          await fetch(loc);
          return true;
        }),
    });

  const siwcClient = createTestSiwcClient(siwcAuthPath);

  let customGeminiPlanText: string | null = null;
  const geminiClient = new GeminiPlannerClient({
    generateContentOverride: async () => ({
      text:
        customGeminiPlanText ??
        JSON.stringify({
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

  const TOTAL_TESTS = 31;

  try {
    // 1. Official SIWC PKCE + nonce + callback-issued client_id + token response WITHOUT client_id + RS256 JWKS ID token
    console.log(`1/${TOTAL_TESTS} Test oficjalnego przepływu SIWC (callback client_id, brak client_id w /token, OIDC JWKS)...`);
    const startRes = await apiCall<{
      ok: boolean;
      status: { chatgpt: { authState: string; clientId: string | null; extAgentHostId: string } };
    }>('/api/providers/chatgpt/auth/start', 'POST', { openBrowser: true });
    assert.equal(startRes.status, 200);
    assert.equal(mockOpenAiState.lastAuthParams?.get('code_challenge_method'), 'S256');
    assert.equal(mockOpenAiState.lastAuthParams?.get('client_id'), 'dynamic_agent_client');
    assert.ok(Boolean(mockOpenAiState.lastAuthParams?.get('nonce')), 'Autoryzacja musi wysyłać nonce OIDC');
    assert.ok(mockOpenAiState.lastAuthParams?.get('ext_agent_host_id')?.startsWith('urn:uuid:'));
    assert.equal(mockOpenAiState.lastTokenRequest?.get('client_id'), 'oaiapp_mock_registered_client_001');

    const pollRes = await apiCall<{
      completed: boolean;
      status: {
        activeProvider: string;
        switchSuggestionPending: boolean;
        chatgpt: {
          authState: string;
          clientId: string;
          oidcVerified: boolean;
          oidcIssuer: string | null;
          hasRequiredTokenScope: boolean;
          usageSettingsUrl: string;
          selectedModelId: string | null;
          modelsCatalogStatus: string;
          models: Array<{
            id: string;
            label: string;
            displayName?: string;
            visibility?: string;
            supportsImageInput: boolean | null;
            supportsStructuredOutput: boolean | null;
            contextWindowTokens: number | null;
          }>;
        };
      };
    }>('/api/providers/chatgpt/auth/poll', 'GET');
    assert.equal(pollRes.status, 200);
    assert.equal(pollRes.json.completed, true);
    assert.equal(pollRes.json.status.chatgpt.authState, 'authenticated');
    assert.equal(pollRes.json.status.chatgpt.clientId, 'oaiapp_mock_registered_client_001');
    assert.equal(pollRes.json.status.chatgpt.oidcVerified, true);
    assert.equal(pollRes.json.status.chatgpt.oidcIssuer, 'https://auth.openai.com');
    assert.equal(pollRes.json.status.chatgpt.hasRequiredTokenScope, true);
    assert.equal(pollRes.json.status.chatgpt.usageSettingsUrl, 'https://chatgpt.com/settings/usage');
    // No forced fallback model on fresh login
    assert.equal(pollRes.json.status.chatgpt.selectedModelId, null);

    // 2. [FIX-02 #1/#2/#3] Official models[] contract: slug, display_name, visibility==="list", server order, no invented caps
    console.log(`2/${TOTAL_TESTS} [FIX-02] Test parsowania SIWC models[], visibility==="list" i kolejności serwera...`);
    const modelsRes = await apiCall<{
      ok: boolean;
      catalogStatus: string;
      models: Array<{
        id: string;
        label: string;
        displayName?: string;
        visibility?: string;
        supportsImageInput: boolean | null;
        supportsStructuredOutput: boolean | null;
        contextWindowTokens: number | null;
      }>;
    }>('/api/providers/chatgpt/models', 'POST', {});
    assert.equal(modelsRes.status, 200);
    assert.equal(modelsRes.json.catalogStatus, 'ok');
    assert.deepEqual(
      modelsRes.json.models.map((m) => m.id),
      ['codex-mini-latest', 'alpha-model'],
      'Kolejność z serwera musi być zachowana i bez filtrowania po prefiksie!'
    );
    assert.equal(modelsRes.json.models[0].label, 'Codex Mini');
    assert.equal(modelsRes.json.models[0].displayName, 'Codex Mini');
    assert.equal(modelsRes.json.models[0].visibility, 'list');
    assert.equal(modelsRes.json.models[0].supportsImageInput, null);
    assert.equal(modelsRes.json.models[0].supportsStructuredOutput, null);
    assert.equal(modelsRes.json.models[0].contextWindowTokens, null);

    // 3. No auto-switch without user consent; explicit selection of real model from catalog
    console.log(`3/${TOTAL_TESTS} Test braku wymuszonego przełączenia dostawcy i jawnego wyboru modelu z katalogu...`);
    assert.equal(pollRes.json.status.activeProvider, 'andy-local');
    assert.equal(pollRes.json.status.switchSuggestionPending, true);

    // Selecting a model NOT in catalog must fail with HTTP 400
    const badSelect = await apiCall<{ ok: false; error: { code: string } }>(
      '/api/providers/select',
      'POST',
      { providerId: 'chatgpt', modelId: 'gpt-5.4-mini' }
    );
    assert.equal(badSelect.status, 400);
    assert.equal(badSelect.json.error.code, 'SIWC_MODEL_NOT_IN_CATALOG');

    const selectRes = await apiCall<{
      activeProvider: string;
      switchSuggestionPending: boolean;
      chatgpt: { selectedModelId: string | null };
    }>('/api/providers/select', 'POST', {
      providerId: 'chatgpt',
      modelId: 'codex-mini-latest',
    });
    assert.equal(selectRes.status, 200);
    assert.equal(selectRes.json.activeProvider, 'chatgpt');
    assert.equal(selectRes.json.switchSuggestionPending, false);
    assert.equal(selectRes.json.chatgpt.selectedModelId, 'codex-mini-latest');

    // 4. [FIX-02 #4/#5/#6] Empty catalog, invalid catalog ({ data: [] }), and zero hardcoded fallback list
    console.log(`4/${TOTAL_TESTS} [FIX-02] Test pustego/błędnego katalogu modeli oraz braku fallbacku na listę ręczną...`);
    const catalogTestClient = createTestSiwcClient(path.join(tmpDir, 'siwc-catalog-edge.json'));
    await catalogTestClient.startAuthFlow({ openBrowser: true });

    // 4a. Empty catalog (all models visibility: "hide")
    mockOpenAiState.modelsResponseOverride = {
      models: [{ slug: 'internal-only', display_name: 'Internal', visibility: 'hide' }],
    };
    const emptyModels = await catalogTestClient.fetchModels();
    assert.equal(emptyModels.length, 0);
    assert.equal(catalogTestClient.getPublicStatus().modelsCatalogStatus, 'empty');
    assert.equal(catalogTestClient.getPublicStatus().selectedModelId, null);
    await assert.rejects(
      () =>
        catalogTestClient.generatePlan({
          command: 'Ociepl zdjęcie',
          appContext: makeTestAppContext() as unknown as Record<string, unknown>,
          includeImagePreview: false,
        }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'SIWC_MODELS_CATALOG_EMPTY'
    );

    // 4b. Old /v1/models OpenAI Platform shape { object: 'list', data: [{ id: 'gpt-5.4-mini' }] } -> INVALID!
    mockOpenAiState.modelsResponseOverride = {
      object: 'list',
      data: [{ id: 'gpt-5.4-mini', object: 'model' }],
    };
    const invalidModels = await catalogTestClient.fetchModels();
    assert.equal(invalidModels.length, 0);
    assert.equal(catalogTestClient.getPublicStatus().modelsCatalogStatus, 'invalid');
    assert.equal(catalogTestClient.getPublicStatus().selectedModelId, null);
    assert.ok(
      catalogTestClient.getPublicStatus().modelsCatalogError?.includes('models[]'),
      'Musi wskazać brak tablicy models[]'
    );
    await assert.rejects(
      () =>
        catalogTestClient.generatePlan({
          command: 'Ociepl zdjęcie',
          appContext: makeTestAppContext() as unknown as Record<string, unknown>,
          includeImagePreview: false,
        }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'SIWC_MODELS_CATALOG_INVALID'
    );

    // 4c. Missing slug on visibility === 'list' -> INVALID!
    mockOpenAiState.modelsResponseOverride = {
      models: [{ slug: '', display_name: 'Broken', visibility: 'list' }],
    };
    const brokenSlugModels = await catalogTestClient.fetchModels();
    assert.equal(brokenSlugModels.length, 0);
    assert.equal(catalogTestClient.getPublicStatus().modelsCatalogStatus, 'invalid');
    mockOpenAiState.modelsResponseOverride = undefined;

    // 5. [FIX-02 #7] Saved unsupported model migration (preserves existing valid tokens, invalidates stale model)
    console.log(`5/${TOTAL_TESTS} [FIX-02] Test migracji zapisanego nieobsługiwanego modelu (bez utraty sesji OAuth)...`);
    const migFile = path.join(tmpDir, 'siwc-migration.json');
    const migClient1 = createTestSiwcClient(migFile);
    await migClient1.startAuthFlow({ openBrowser: true });
    // Simulate legacy persisted selectedModelId='gpt-5.4-mini' written before FIX-02
    const legacyDisk = JSON.parse(fs.readFileSync(migFile, 'utf8')) as Record<string, unknown>;
    legacyDisk.selectedModelId = 'gpt-5.4-mini';
    fs.writeFileSync(migFile, JSON.stringify(legacyDisk, null, 2));

    const migClientReloaded = createTestSiwcClient(migFile);
    assert.equal(migClientReloaded.getPublicStatus().authState, 'authenticated');
    await migClientReloaded.fetchModels();
    const migStatus = migClientReloaded.getPublicStatus();
    assert.equal(migStatus.authState, 'authenticated', 'Istniejące tokeny muszą pozostać ważne bez ponownego logowania');
    assert.equal(migStatus.selectedModelId, null, 'Nieobsługiwany model gpt-5.4-mini musi zostać unieważniony');
    assert.equal(migStatus.migratedInvalidModelId, 'gpt-5.4-mini');
    await assert.rejects(
      () =>
        migClientReloaded.generatePlan({
          command: 'Ociepl zdjęcie',
          appContext: makeTestAppContext() as unknown as Record<string, unknown>,
          includeImagePreview: false,
        }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'SIWC_MODEL_NOT_SELECTED'
    );
    // Once user selects a model from the real catalog, migration warning clears and inference works
    migClientReloaded.setSelectedModelId('alpha-model');
    assert.equal(migClientReloaded.getPublicStatus().migratedInvalidModelId, null);

    // 6. Token refresh (with rotated id_token OIDC verification)
    console.log(`6/${TOTAL_TESTS} Test odświeżania tokenów (refresh_token) z weryfikacją id_token...`);
    const refreshedTokens = await siwcClient.refreshAccessTokenIfNeeded(true);
    assert.equal(mockOpenAiState.refreshCount, 1);
    assert.equal(mockOpenAiState.lastTokenRequest?.get('grant_type'), 'refresh_token');
    assert.equal(mockOpenAiState.lastTokenRequest?.get('client_id'), 'oaiapp_mock_registered_client_001');
    assert.equal(refreshedTokens.accessToken, 'mock_chatgpt_access_refreshed');

    // 7. Zero secret leakage in HTTP status or encrypted file
    console.log(`7/${TOTAL_TESTS} Test braku wycieku sekretów i tokenów w API oraz na dysku...`);
    const statusText = JSON.stringify(pollRes.json);
    assert.ok(!statusText.includes('mock_chatgpt_access_initial'));
    assert.ok(!statusText.includes('mock_chatgpt_refresh_secret'));
    const diskRaw = fs.readFileSync(siwcAuthPath, 'utf8');
    assert.ok(!diskRaw.includes('mock_chatgpt_access_initial'));
    assert.ok(!diskRaw.includes('mock_chatgpt_access_refreshed'));
    assert.ok(!diskRaw.includes('mock_chatgpt_refresh_secret'));
    assert.ok(!diskRaw.includes('mock_chatgpt_refresh_rotated'));
    assert.ok(diskRaw.includes('encryptedPayload'));

    // 8. [FIX-02 #9/#12] Independent 2-stage diagnostic test ("Test połączenia i inferencji ChatGPT") + safe diagnostic report
    console.log(`8/${TOTAL_TESTS} [FIX-02] Test dwuetapowej diagnostyki (LUMINA_OK -> plan JSON) i bezpiecznego raportu...`);
    mockOpenAiState.allResponsesPayloads = [];
    mockOpenAiState.responsesRequestCount = 0;
    const diagPass = await apiCall<{
      ok: boolean;
      report: {
        ok: boolean;
        selectedModel: string;
        httpStatus: number;
        errorCategory: string;
        requestId: string | null;
        requestFieldNames: string[];
        responseCompletedReceived: boolean;
        inferenceMs: number;
        catalogStatus: string;
        availableModels: Array<{ slug: string; display_name: string; visibility: string }>;
        minimalInferenceStage: {
          executed: boolean;
          ok: boolean;
          requestFieldNames: string[];
          responseCompletedReceived: boolean;
          outputPreview: string | null;
        };
        structuredPlanStage: {
          executed: boolean;
          ok: boolean;
          requestFieldNames: string[];
          responseCompletedReceived: boolean;
        };
      };
    }>('/api/providers/chatgpt/diagnostic-test', 'POST', {});
    assert.equal(diagPass.status, 200);
    assert.equal(diagPass.json.ok, true);
    assert.equal(diagPass.json.report.selectedModel, 'codex-mini-latest');
    assert.equal(diagPass.json.report.errorCategory, 'none');
    assert.equal(diagPass.json.report.responseCompletedReceived, true);
    assert.equal(diagPass.json.report.minimalInferenceStage.ok, true);
    assert.equal(diagPass.json.report.minimalInferenceStage.outputPreview, 'LUMINA_OK');
    assert.deepEqual(diagPass.json.report.minimalInferenceStage.requestFieldNames, [
      'model',
      'input',
      'store',
      'stream',
    ]);
    assert.equal(diagPass.json.report.structuredPlanStage.executed, true);
    assert.equal(diagPass.json.report.structuredPlanStage.ok, true);
    assert.deepEqual(diagPass.json.report.structuredPlanStage.requestFieldNames, [
      'model',
      'instructions',
      'input',
      'store',
      'stream',
    ]);
    // Verify safe redacted diagnostic report has zero tokens, clientId, extAgentHostId, or prompt secrets
    const diagStr = JSON.stringify(diagPass.json.report);
    assert.ok(!diagStr.includes('mock_chatgpt_access'));
    assert.ok(!diagStr.includes('mock_chatgpt_refresh'));
    assert.ok(!diagStr.includes('oaiapp_mock_registered_client_001'));
    assert.ok(!diagStr.includes('user_siwc_mock_sub_01'));
    assert.ok(!diagStr.includes('urn:uuid:'));
    assert.equal(mockOpenAiState.responsesRequestCount, 2);

    // 9. [FIX-02 #8/#11] HTTP 400 model_not_found -> categorized as 'model', ZERO automatic retries on another model!
    console.log(`9/${TOTAL_TESTS} [FIX-02] Test HTTP 400 model_not_found bez automatycznego retry i z kategoryzacją błędu...`);
    mockOpenAiState.forceModelNotFound = true;
    mockOpenAiState.responsesRequestCount = 0;
    const diagModelFail = await apiCall<{
      ok: boolean;
      report: {
        ok: boolean;
        httpStatus: number;
        errorCategory: string;
        errorCode: string;
        errorMessage: string;
        requestId: string | null;
        minimalInferenceStage: { executed: boolean; ok: boolean; errorCategory: string };
        structuredPlanStage: { executed: boolean; errorCode: string | null };
      };
    }>('/api/providers/chatgpt/diagnostic-test', 'POST', {});
    assert.equal(diagModelFail.status, 200);
    assert.equal(diagModelFail.json.ok, false);
    assert.equal(diagModelFail.json.report.httpStatus, 400);
    assert.equal(diagModelFail.json.report.errorCategory, 'model');
    assert.equal(diagModelFail.json.report.errorCode, 'model_not_found');
    assert.equal(diagModelFail.json.report.requestId, 'req_mock_resp_1');
    assert.equal(diagModelFail.json.report.minimalInferenceStage.executed, true);
    assert.equal(diagModelFail.json.report.minimalInferenceStage.ok, false);
    // Stage 2 MUST NOT execute when Stage 1 fails, and NO retry on another model!
    assert.equal(diagModelFail.json.report.structuredPlanStage.executed, false);
    assert.equal(diagModelFail.json.report.structuredPlanStage.errorCode, 'SKIPPED_AFTER_MINIMAL_FAIL');
    assert.equal(mockOpenAiState.responsesRequestCount, 1, 'Zabronione jest automatyczne ponawianie na innym modelu!');

    // Also verify /api/providers/plan propagates HTTP 400 + errorCategory='model' without retries
    mockOpenAiState.responsesRequestCount = 0;
    const planModelFail = await apiCall<{
      ok: false;
      error: { code: string; errorCategory: string; upstreamErrorCode: string };
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(planModelFail.status, 400);
    assert.equal(planModelFail.json.error.code, 'CHATGPT_MODEL_NOT_SUPPORTED');
    assert.equal(planModelFail.json.error.errorCategory, 'model');
    assert.equal(planModelFail.json.error.upstreamErrorCode, 'model_not_found');
    assert.equal(mockOpenAiState.responsesRequestCount, 1);
    mockOpenAiState.forceModelNotFound = false;

    // 10. [FIX-02] Separation of request_params error category
    console.log(`10/${TOTAL_TESTS} [FIX-02] Test rozróżnienia błędu request_params od błędu modelu...`);
    mockOpenAiState.forceResponsesParamsError = true;
    const paramsFail = await apiCall<{
      ok: false;
      error: { code: string; errorCategory: string };
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(paramsFail.status, 400);
    assert.equal(paramsFail.json.error.code, 'CHATGPT_REQUEST_PARAMS_ERROR');
    assert.equal(paramsFail.json.error.errorCategory, 'request_params');
    mockOpenAiState.forceResponsesParamsError = false;

    // 11. [FIX-02 #10] SSE stream MUST emit response.completed; closing early or response.incomplete fails cleanly
    console.log(`11/${TOTAL_TESTS} [FIX-02] Test wymagalności zdarzenia SSE response.completed oraz response.incomplete...`);
    mockOpenAiState.omitResponseCompleted = true;
    const noCompletedFail = await apiCall<{
      ok: false;
      error: { code: string; errorCategory: string };
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(noCompletedFail.status, 502);
    assert.equal(noCompletedFail.json.error.code, 'CHATGPT_STREAM_NO_COMPLETED');
    assert.equal(noCompletedFail.json.error.errorCategory, 'network_stream');
    mockOpenAiState.omitResponseCompleted = false;

    mockOpenAiState.forceResponseIncomplete = true;
    const incompleteFail = await apiCall<{
      ok: false;
      error: { code: string; errorCategory: string };
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(incompleteFail.status, 502);
    assert.equal(incompleteFail.json.error.code, 'CHATGPT_RESPONSE_INCOMPLETE');
    mockOpenAiState.forceResponseIncomplete = false;

    // 12. [FIX-02] JSON parse error category in Stage 2 (when Stage 1 LUMINA_OK passes, Stage 2 fails JSON)
    console.log(`12/${TOTAL_TESTS} [FIX-02] Test kategoryzacji błędu json_parse w etapie 2 diagnostyki...`);
    mockOpenAiState.forceInvalidJsonInPlan = true;
    const diagJsonFail = await apiCall<{
      ok: boolean;
      report: {
        ok: boolean;
        errorCategory: string;
        errorCode: string;
        minimalInferenceStage: { ok: boolean };
        structuredPlanStage: { executed: boolean; ok: boolean; errorCategory: string };
      };
    }>('/api/providers/chatgpt/diagnostic-test', 'POST', {});
    assert.equal(diagJsonFail.status, 200);
    assert.equal(diagJsonFail.json.ok, false);
    assert.equal(diagJsonFail.json.report.minimalInferenceStage.ok, true);
    assert.equal(diagJsonFail.json.report.structuredPlanStage.executed, true);
    assert.equal(diagJsonFail.json.report.structuredPlanStage.ok, false);
    assert.equal(diagJsonFail.json.report.structuredPlanStage.errorCategory, 'json_parse');
    assert.equal(diagJsonFail.json.report.errorCategory, 'json_parse');
    mockOpenAiState.forceInvalidJsonInPlan = false;

    // 13. Photography privacy guard + strict Responses payload keys (no text.format, no temperature, no system role)
    console.log(`13/${TOTAL_TESTS} Test prywatności fotografii i ścisłego payloadu Responses API...`);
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

    const textOnlyPlan = await apiCall<{
      ok: true;
      providerId: string;
      modelId: string;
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
    assert.equal(textOnlyPlan.json.modelId, 'codex-mini-latest');
    assert.equal(textOnlyPlan.json.imageAttached, false);
    assert.equal(textOnlyPlan.json.fallbackUsed, false);
    assert.equal(mockOpenAiState.lastResponsesPayload?.store, false);
    assert.equal(mockOpenAiState.lastResponsesPayload?.stream, true);
    assert.deepEqual(Object.keys(mockOpenAiState.lastResponsesPayload || {}).sort(), [
      'input',
      'instructions',
      'model',
      'store',
      'stream',
    ]);
    const sentInput = mockOpenAiState.lastResponsesPayload?.input as Array<{ role?: string }>;
    assert.ok(Array.isArray(sentInput) && sentInput.every((m) => m.role !== 'system'));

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

    // 14. CreativePlanExecutor -> Preview -> Commit -> Undo -> Redo
    console.log(`14/${TOTAL_TESTS} Test wykonania planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo...`);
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
    assert.equal(harness.getHistoryLength(), 1);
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

    // 15. HTTP 429 quota exhaustion -> no auto fallback
    console.log(`15/${TOTAL_TESTS} Test wyczerpania kwoty ChatGPT (429) i braku auto-fallbacku...`);
    mockOpenAiState.force429OnResponses = true;
    const quotaFail = await apiCall<{
      ok: false;
      error: { code: string; quotaExhausted?: boolean; errorCategory?: string };
    }>('/api/providers/plan', 'POST', {
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    });
    assert.equal(quotaFail.status, 429);
    assert.equal(quotaFail.json.error.code, 'CHATGPT_QUOTA_EXHAUSTED');
    assert.equal(quotaFail.json.error.quotaExhausted, true);
    assert.equal(quotaFail.json.error.errorCategory, 'quota_limit');
    mockOpenAiState.force429OnResponses = false;

    // 16. Gemini mock + missing key 503
    console.log(`16/${TOTAL_TESTS} Test adaptera Gemini (mock + brak klucza bez fallbacku)...`);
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

    // 17. Deterministic route + separated timings + Router blocking invalid/unselected ChatGPT catalog
    console.log(`17/${TOTAL_TESTS} Test ścieżki deterministycznej, pomiarów czasu i blokady Routera dla niegotowego katalogu ChatGPT...`);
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

    const statusSnap = await apiCall<AIProvidersStatusResponse>('/api/providers/status', 'GET');
    assert.equal(statusSnap.status, 200);
    registry.register({
      id: 'chatgpt',
      getCapabilities: (snap) => snap?.providers?.chatgpt ?? null,
      planCommand: async () => {
        throw new Error('Not used in blocked route test');
      },
    });
    const invalidCatalogSnap: AIProvidersStatusResponse = {
      ...statusSnap.json,
      chatgpt: {
        ...statusSnap.json.chatgpt,
        selectedModelId: null,
        migratedInvalidModelId: 'gpt-5.4-mini',
      },
      providers: {
        ...statusSnap.json.providers,
        chatgpt: {
          ...statusSnap.json.providers.chatgpt,
          available: false,
          quotaState: {
            ...statusSnap.json.providers.chatgpt.quotaState,
            exhausted: false,
          },
        },
      },
    };
    const blockedRoute = router.resolvePlanRoute({
      command: 'Ociepl zdjęcie',
      routerContext: {
        canUndo: false,
        canRedo: false,
        hasActivePhoto: true,
        hasExistingMask: false,
        currentLightroom: { ...DEFAULT_LIGHTROOM },
        canvasWidth: 800,
        canvasHeight: 600,
        templateId: 'original',
      },
      selectedProviderId: 'chatgpt',
      statusSnapshot: invalidCatalogSnap,
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(blockedRoute.providerAvailable, false);
    assert.ok(blockedRoute.unavailableReason?.includes('gpt-5.4-mini'));

    // 18. AbortController cancellation
    console.log(`18/${TOTAL_TESTS} Test anulowania strumienia SSE przez AbortController...`);
    mockOpenAiState.hangResponsesMs = 4000;
    const cancelReqId = `cancel-${crypto.randomUUID()}`;
    const pendingReq = apiCall<{ ok: boolean }>('/api/providers/plan', 'POST', {
      requestId: cancelReqId,
      providerId: 'chatgpt',
      command: 'Ociepl zdjęcie',
      appContext: makeTestAppContext() as unknown as Record<string, unknown>,
      includeImagePreview: false,
      cloudImageConsentGranted: false,
    }).catch((e) => ({ status: 499, json: { err: String(e) } }));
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

    // 19. Reject token exchange with dynamic_agent_client (both direct guard and callback)
    console.log(`19/${TOTAL_TESTS} Test odrzucenia wymiany kodu z dynamic_agent_client...`);
    const guardClient = createTestSiwcClient(path.join(tmpDir, 'siwc-guard-dyn.json'));
    await assert.rejects(
      () =>
        guardClient.exchangeAuthorizationCode({
          code: 'any_code',
          codeVerifier: 'any_verifier',
          redirectUri: 'http://127.0.0.1:12345/auth/callback',
          issuedClientId: 'dynamic_agent_client',
          expectedNonce: 'any_nonce',
        }),
      (e: unknown) =>
        e instanceof Error && (e as { code?: string }).code === 'SIWC_DYNAMIC_CLIENT_ID_FORBIDDEN_AT_TOKEN'
    );
    mockOpenAiState.callbackClientIdOverride = 'dynamic_agent_client';
    await guardClient.startAuthFlow({ openBrowser: true });
    assert.equal(guardClient.getPublicStatus().authState, 'signed-out');
    assert.equal(guardClient.getPublicStatus().clientId, null);
    assert.ok(guardClient.getPublicStatus().lastError?.includes('dynamic_agent_client'));
    mockOpenAiState.callbackClientIdOverride = null;

    // 20. Reject callback missing client_id after dynamic registration
    console.log(`20/${TOTAL_TESTS} Test odrzucenia callbacku bez wydanego client_id...`);
    mockOpenAiState.callbackOmitClientId = true;
    await guardClient.startAuthFlow({ openBrowser: true });
    assert.equal(guardClient.getPublicStatus().authState, 'signed-out');
    assert.equal(guardClient.getPublicStatus().clientId, null);
    assert.ok(guardClient.getPublicStatus().lastError?.includes('client_id'));
    mockOpenAiState.callbackOmitClientId = false;

    // 21. Preserve issued client_id when one-time authorization code expires + valid re-login
    console.log(`21/${TOTAL_TESTS} Test zachowania wydanego client_id po wygaśnięciu kodu i ponownego logowania...`);
    const persistRegPath = path.join(tmpDir, 'siwc-persist-reg.json');
    const regClient = createTestSiwcClient(persistRegPath);
    mockOpenAiState.forceTokenInvalidGrant = true;
    mockOpenAiState.allAuthClientIds = [];
    await regClient.startAuthFlow({ openBrowser: true });
    assert.equal(regClient.getPublicStatus().authState, 'signed-out');
    assert.equal(regClient.getPublicStatus().clientId, 'oaiapp_mock_registered_client_001');
    assert.ok(regClient.getPublicStatus().lastError);

    mockOpenAiState.forceTokenInvalidGrant = false;
    const regClientReloaded = createTestSiwcClient(persistRegPath);
    assert.equal(regClientReloaded.getPublicStatus().clientId, 'oaiapp_mock_registered_client_001');
    mockOpenAiState.allAuthClientIds = [];
    await regClientReloaded.startAuthFlow({ openBrowser: true });
    assert.deepEqual(mockOpenAiState.allAuthClientIds, ['oaiapp_mock_registered_client_001']);
    assert.equal(regClientReloaded.getPublicStatus().authState, 'authenticated');
    assert.equal(regClientReloaded.getPublicStatus().oidcVerified, true);

    // 22. Invalid OAuth state (CSRF protection)
    console.log(`22/${TOTAL_TESTS} Test odrzucenia niepoprawnego state OAuth (CSRF)...`);
    const csrfClient = createTestSiwcClient(path.join(tmpDir, 'siwc-csrf.json'));
    mockOpenAiState.callbackOverrideState = 'tampered_wrong_state';
    await csrfClient.startAuthFlow({ openBrowser: true });
    assert.equal(csrfClient.getPublicStatus().authState, 'signed-out');
    assert.ok(csrfClient.getPublicStatus().lastError?.includes('state'));
    mockOpenAiState.callbackOverrideState = null;

    // 23. Missing id_token + invalid nonce
    console.log(`23/${TOTAL_TESTS} Test wymagalności id_token oraz odrzucenia niepoprawnego nonce...`);
    const idTokenCheckClient = createTestSiwcClient(path.join(tmpDir, 'siwc-idcheck.json'));
    mockOpenAiState.omitIdToken = true;
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.equal(idTokenCheckClient.getPublicStatus().oidcVerified, false);
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('id_token'));
    mockOpenAiState.omitIdToken = false;

    mockOpenAiState.idTokenOverrides = { nonce: 'wrong_nonce_value' };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('nonce'));

    // 24. Invalid JWT signature (tampered JWKS signature) & expired exp
    console.log(`24/${TOTAL_TESTS} Test odrzucenia niepoprawnego podpisu JWT i wygasłego exp...`);
    mockOpenAiState.idTokenOverrides = { tamperSignature: true };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('podpisu'));

    mockOpenAiState.idTokenOverrides = { exp: Math.floor(Date.now() / 1000) - 3600 };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('wygasł'));

    // 25. Invalid issuer & invalid audience
    console.log(`25/${TOTAL_TESTS} Test odrzucenia niepoprawnego issuer oraz audience w id_token...`);
    mockOpenAiState.idTokenOverrides = { iss: 'https://evil-issuer.example.com' };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('issuer'));

    mockOpenAiState.idTokenOverrides = { aud: 'oaiapp_different_audience_999' };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('audience'));
    mockOpenAiState.idTokenOverrides = null;

    // 26. Missing required chatgpt.tokens.use.direct scope
    console.log(`26/${TOTAL_TESTS} Test braku zakresu chatgpt.tokens.use.direct...`);
    const restrictedSiwc = createTestSiwcClient(path.join(tmpDir, 'siwc-restricted.json'));
    mockOpenAiState.issuedScope = 'openid profile email offline_access';
    await restrictedSiwc.startAuthFlow({ openBrowser: true });
    assert.equal(restrictedSiwc.getPublicStatus().oidcVerified, true);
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

    // 27. [LUMINA-ANDY-04] Open Creative Planning (ChatGPT SIWC, 1 call) dla dowolnego polecenia spoza podpowiedzi
    console.log(`27/${TOTAL_TESTS} [ANDY-04] Test otwartego planera kreatywnego ChatGPT w 1 wywołaniu (plakat i grafika reklamowa)...`);
    const openRegistry = new AIProviderRegistry();
    openRegistry.register({
      id: 'chatgpt',
      getCapabilities: (snap) => snap?.providers?.chatgpt ?? null,
      planCommand: async (input) => {
        const res = await apiCall<AIProviderPlanResponse>('/api/providers/plan', 'POST', {
          requestId: input.requestId,
          providerId: 'chatgpt',
          modelId: input.modelId,
          command: input.command,
          appContext: input.appContext as unknown as Record<string, unknown>,
          includeImagePreview: input.includeImagePreview,
          cloudImageConsentGranted: input.cloudImageConsentGranted,
        });
        assert.equal(res.status, 200);
        return {
          requestId: res.json.requestId,
          providerId: 'chatgpt',
          modelId: res.json.modelId,
          output: res.json.output,
          creativePlan: res.json.creativePlan ?? null,
          imageAttached: res.json.imageAttached,
          inferenceMs: res.json.inferenceMs,
          planValidationMs: res.json.planValidationMs,
          deviceUsed: 'OpenAI ChatGPT (SIWC)',
          fallbackUsed: false,
        };
      },
    });
    openRegistry.register({
      id: 'gemini',
      getCapabilities: (snap) => snap?.providers?.gemini ?? null,
      planCommand: async (input) => {
        const res = await apiCall<AIProviderPlanResponse>('/api/providers/plan', 'POST', {
          requestId: input.requestId,
          providerId: 'gemini',
          modelId: input.modelId,
          command: input.command,
          appContext: input.appContext as unknown as Record<string, unknown>,
          includeImagePreview: input.includeImagePreview,
          cloudImageConsentGranted: input.cloudImageConsentGranted,
        });
        assert.equal(res.status, 200);
        return {
          requestId: res.json.requestId,
          providerId: 'gemini',
          modelId: res.json.modelId,
          output: res.json.output,
          creativePlan: res.json.creativePlan ?? null,
          imageAttached: res.json.imageAttached,
          inferenceMs: res.json.inferenceMs,
          planValidationMs: res.json.planValidationMs,
          deviceUsed: 'Google Gemini (Server Proxy)',
          fallbackUsed: false,
        };
      },
    });

    // Clear temporary quota-exhausted flag left by Test 15 via a passing diagnostic check
    await apiCall('/api/providers/chatgpt/diagnostic-test', 'POST', {});
    const liveStatus = await apiCall<AIProvidersStatusResponse>('/api/providers/status', 'GET');
    assert.equal(liveStatus.json.providers.chatgpt.available, true);
    assert.equal(liveStatus.json.providers.gemini.available, true);

    const openRouter = new AIProviderRouter(openRegistry);
    const openService = new CreativePlanService(openRouter);

    // Freeform creative prompt -> ChatGPT composes multi-step poster plan in 1 call
    mockOpenAiState.responsesRequestCount = 0;
    mockOpenAiState.customPlanText = JSON.stringify({
      intent: 'Elegancki plakat 4:5 z odseparowaną postacią i tytułem',
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [],
      creative_plan: {
        goal: 'Elegancki plakat studyjny 1080×1350',
        target_format_summary: '1080×1350 (4:5 Plakat)',
        steps: [
          {
            step_id: 'p1',
            title: 'Format plakatu 4:5',
            tool: 'templates_and_presets',
            arguments: { templateId: 'fb-ig-portrait', width: 1080, height: 1350, safeZone: 'fb-ads' },
            dependencies: [],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Płótno 1080×1350.',
          },
          {
            step_id: 'p2',
            title: 'Segmentacja BiRefNet',
            tool: 'birefnet_segmentation',
            arguments: { targetRole: 'main', reuseExistingMask: true },
            dependencies: ['p1'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Maska postaci.',
          },
          {
            step_id: 'p3',
            title: 'Ciemne tło gradientowe',
            tool: 'background_replace',
            arguments: {
              mode: 'gradient',
              solidColor: '#0F172A',
              gradientType: 'linear',
              gradientAngle: 160,
              gradientStops: ['#0F172A', '#312E81'],
              subjectOutlineWidth: 0,
              subjectShadowBlur: 24,
              subjectShadowOpacity: 40,
            },
            dependencies: ['p2'],
            preconditions: ['subject_mask_available'],
            expected_result: 'Tło gradientowe.',
          },
          {
            step_id: 'p4',
            title: 'Kadrowanie centralne',
            tool: 'crop_and_framing',
            arguments: {
              targetRole: 'main',
              targetAspect: '4:5',
              subjectAnchor: 'center',
              preserveFaceHeadroom: true,
            },
            dependencies: ['p3'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Postać wyśrodkowana.',
          },
          {
            step_id: 'p5',
            title: 'Styl kinowy',
            tool: 'apply_adjustments',
            arguments: { mode: 'delta', contrast: 14, clarity: 10, shadows: 12 },
            dependencies: ['p4'],
            preconditions: ['valid_lightroom_bounds'],
            expected_result: 'Kontrast plakatowy.',
          },
          {
            step_id: 'p6',
            title: 'Nagłówek plakatu',
            tool: 'text_overlay',
            arguments: {
              text: 'PREMIERA',
              fontFamily: 'Bebas Neue',
              fontSize: 96,
              fontWeight: 700,
              uppercase: true,
              align: 'center',
              xNormalized: 0.5,
              yNormalized: 0.16,
              safeMarginPct: 8,
            },
            dependencies: ['p5'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Edytowalna warstwa TextLayer.',
          },
        ],
      },
      executed: false,
    });

    const posterHarness = makeInMemoryEditorHarness();
    const posterOutcome = await openService.generateActionablePlan({
      requestId: 'open-poster-1',
      command: 'Zrób elegancki plakat z tym zdjęciem',
      selectedProviderId: 'chatgpt',
      statusSnapshot: liveStatus.json,
      routerContext: {
        canUndo: false,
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
      historyState: { canUndo: false, canRedo: false },
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(mockOpenAiState.responsesRequestCount, 1, 'Cały plakat zaplanowany w 1 wywołaniu AI!');
    assert.equal(posterOutcome.kind, 'creative-plan');
    if (posterOutcome.kind === 'creative-plan') {
      assert.equal(posterOutcome.plan.planner_source, 'ai-planner');
      assert.equal(posterOutcome.plan.steps.length, 6);
      assert.equal(posterOutcome.imageAttached, false);
      // Verify prompt includes creative_studio_catalog and image_attached=false honesty rule
      const instructionsText = String(mockOpenAiState.lastResponsesPayload?.instructions || '');
      assert.ok(instructionsText.includes('creative_plan'));
      assert.ok(instructionsText.includes('image_attached=false'));

      const execSession = await executor.executePreview(posterOutcome.plan, posterHarness.adapter, {
        expectedState: posterHarness.adapter.getStateGuard(),
        qwenInferenceMs: posterOutcome.timing.inferenceMs,
        qwenCallCount: 1,
      });
      await executor.commitPreview(execSession, posterHarness.adapter);
      assert.equal(posterHarness.getSnapshot().templateId, 'fb-ig-portrait');
      assert.equal(posterHarness.getSnapshot().canvasWidth, 1080);
      assert.equal(posterHarness.getSnapshot().canvasHeight, 1350);
      assert.equal(hasSubjectMaskOnLayers(posterHarness.getSnapshot().layers), true);
      const addedTxt = posterHarness.getSnapshot().layers.find((l): l is TextLayer => l.type === 'text');
      assert.ok(addedTxt && addedTxt.text === 'PREMIERA');
    }
    mockOpenAiState.customPlanText = null;

    // 28. [LUMINA-ANDY-04] Open Creative Planning via Gemini (zdjęcie profilowe na jasnym tle w 1 wywołaniu)
    console.log(`28/${TOTAL_TESTS} [ANDY-04] Test otwartego planera Gemini dla zdjęcia profilowego na jasnym tle...`);
    customGeminiPlanText = JSON.stringify({
      intent: 'Profesjonalne zdjęcie profilowe 1:1 na jasnym tle',
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [],
      creative_plan: {
        goal: 'Zdjęcie profilowe 1080×1080',
        target_format_summary: '1080×1080 (1:1 Profilowe)',
        steps: [
          {
            step_id: 'g1',
            title: 'Kadr kwadratowy 1:1',
            tool: 'templates_and_presets',
            arguments: { templateId: 'fb-ads-square', width: 1080, height: 1080, safeZone: 'fb-ads' },
            dependencies: [],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Płótno 1080×1080.',
          },
          {
            step_id: 'g2',
            title: 'Segmentacja postaci',
            tool: 'birefnet_segmentation',
            arguments: { targetRole: 'main', reuseExistingMask: true },
            dependencies: ['g1'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Maska postaci.',
          },
          {
            step_id: 'g3',
            title: 'Jasne tło studyjne',
            tool: 'background_replace',
            arguments: { mode: 'solid', solidColor: '#F4F4F5' },
            dependencies: ['g2'],
            preconditions: ['subject_mask_available'],
            expected_result: 'Jasne czyste tło.',
          },
          {
            step_id: 'g4',
            title: 'Zbliżenie portretowe',
            tool: 'crop_and_framing',
            arguments: { targetRole: 'main', targetAspect: '1:1', subjectAnchor: 'center', preserveFaceHeadroom: true },
            dependencies: ['g3'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Wyśrodkowana sylwetka.',
          },
          {
            step_id: 'g5',
            title: 'Naturalne światło studyjne',
            tool: 'apply_adjustments',
            arguments: { mode: 'delta', exposure: 0.1, shadows: 16, highlights: -8 },
            dependencies: ['g4'],
            preconditions: ['valid_lightroom_bounds'],
            expected_result: 'Miękkie światło.',
          },
        ],
      },
      executed: false,
    });
    const gemHarness = makeInMemoryEditorHarness();
    const gemOutcome = await openService.generateActionablePlan({
      requestId: 'open-gemini-profile-1',
      command: 'Zrób zdjęcie profilowe na jasnym tle',
      selectedProviderId: 'gemini',
      statusSnapshot: liveStatus.json,
      routerContext: {
        canUndo: false,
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
      historyState: { canUndo: false, canRedo: false },
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(gemOutcome.kind, 'creative-plan');
    if (gemOutcome.kind === 'creative-plan') {
      const s = await executor.executePreview(gemOutcome.plan, gemHarness.adapter, {
        expectedState: gemHarness.adapter.getStateGuard(),
      });
      await executor.commitPreview(s, gemHarness.adapter);
      assert.equal(gemHarness.getSnapshot().canvasWidth, 1080);
      assert.equal(gemHarness.getSnapshot().canvasHeight, 1080);
      assert.equal(gemHarness.getSnapshot().background.solidColor, '#F4F4F5');
    }
    customGeminiPlanText = null;

    // 29. [LUMINA-ANDY-04] Strict rejection of unimplemented tools + honest unsupported-feature clarification
    console.log(`29/${TOTAL_TESTS} [ANDY-04] Test odrzucenia niezaimplementowanego narzędzia oraz uczciwej odpowiedzi dla funkcji spoza zakresu...`);
    const invalidPlannerJson = parseStrictPlannerResponse(
      JSON.stringify({
        intent: 'Dorysowanie tła generatywnie',
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [],
        creative_plan: {
          goal: 'Inpainting AI',
          steps: [
            {
              step_id: 'bad-1',
              title: 'Inpainting',
              tool: 'photo_restoration',
              arguments: {},
              dependencies: [],
              preconditions: [],
              expected_result: 'Nie powinno przejść',
            },
          ],
        },
        executed: false,
      })
    );
    assert.equal(invalidPlannerJson.ok, false);

    mockOpenAiState.customPlanText = JSON.stringify({
      intent: 'Prośba o montaż wideo spoza zakresu narzędzi',
      needs_clarification: true,
      clarification_question:
        'Obecnie silnik nie obsługuje montażu wideo ani animacji klatek — mogę natomiast przygotować statyczną miniaturę 16:9 lub plakat.',
      proposed_actions: [],
      executed: false,
    });
    const honestClarification = await openService.generateActionablePlan({
      requestId: 'open-unsupported-video',
      command: 'Zmontuj z tego 10-sekundowy film z muzyką',
      selectedProviderId: 'chatgpt',
      statusSnapshot: liveStatus.json,
      routerContext: {
        canUndo: false,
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
      historyState: { canUndo: false, canRedo: false },
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(honestClarification.kind, 'automatic-photo');
    if (honestClarification.kind === 'automatic-photo') {
      assert.equal(honestClarification.compiled.kind, 'clarification');
      assert.ok(honestClarification.compiled.question.includes('wideo'));
    }
    mockOpenAiState.customPlanText = null;

    // 30. [LUMINA-ANDY-04] YouTube thumbnail ("Zrób z tego miniaturę na YouTube") end-to-end 1-call + Undo/Redo
    console.log(`30/${TOTAL_TESTS} [ANDY-04] Test polecenia „Zrób z tego miniaturę na YouTube” end-to-end w 1 wywołaniu...`);
    mockOpenAiState.responsesRequestCount = 0;
    mockOpenAiState.customPlanText = JSON.stringify({
      intent: 'Miniatura YouTube 1280x720 z wyciętą postacią po lewej i wyrazistym kontrastem',
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [],
      creative_plan: {
        goal: 'Miniatura na YouTube 1280×720',
        target_format_summary: '1280×720 (16:9 YouTube)',
        steps: [
          {
            step_id: 'yt1',
            title: 'Format miniatury YouTube 1280x720',
            tool: 'templates_and_presets',
            arguments: { templateId: 'yt-thumb', width: 1280, height: 720, safeZone: 'youtube' },
            dependencies: [],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Płótno 1280x720.',
          },
          {
            step_id: 'yt2',
            title: 'Wycięcie postaci BiRefNet',
            tool: 'birefnet_segmentation',
            arguments: { targetRole: 'main', reuseExistingMask: true },
            dependencies: ['yt1'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Maska postaci.',
          },
          {
            step_id: 'yt3',
            title: 'Kontrastowe tło gradientowe + obrys',
            tool: 'background_replace',
            arguments: {
              mode: 'gradient',
              solidColor: '#0F172A',
              gradientType: 'linear',
              gradientAngle: 135,
              gradientStops: ['#0F172A', '#1D4ED8'],
              subjectOutlineWidth: 5,
              subjectOutlineColor: '#FFFFFF',
            },
            dependencies: ['yt2'],
            preconditions: ['subject_mask_available'],
            expected_result: 'Dynamiczne tło YouTube.',
          },
          {
            step_id: 'yt4',
            title: 'Kadrowanie po lewej stronie',
            tool: 'crop_and_framing',
            arguments: { targetRole: 'main', targetAspect: '16:9', subjectAnchor: 'left', preserveFaceHeadroom: true },
            dependencies: ['yt3'],
            preconditions: ['active_photo_loaded'],
            expected_result: 'Postać po lewej.',
          },
          {
            step_id: 'yt5',
            title: 'Korekcja kontrastu i wyrazistości',
            tool: 'apply_adjustments',
            arguments: { mode: 'delta', contrast: 16, clarity: 12, vibrance: 14 },
            dependencies: ['yt4'],
            preconditions: ['valid_lightroom_bounds'],
            expected_result: 'Czytelna miniatura.',
          },
        ],
      },
      executed: false,
    });
    const ytHarness = makeInMemoryEditorHarness();
    const ytOutcome = await openService.generateActionablePlan({
      requestId: 'open-yt-1',
      command: 'Zrób z tego miniaturę na YouTube',
      selectedProviderId: 'chatgpt',
      statusSnapshot: liveStatus.json,
      routerContext: {
        canUndo: false,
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
      historyState: { canUndo: false, canRedo: false },
      wantImagePreview: false,
      cloudImageConsentByProvider: { chatgpt: false, gemini: false },
    });
    assert.equal(mockOpenAiState.responsesRequestCount, 1);
    assert.equal(ytOutcome.kind, 'creative-plan');
    if (ytOutcome.kind === 'creative-plan') {
      const s = await executor.executePreview(ytOutcome.plan, ytHarness.adapter, {
        expectedState: ytHarness.adapter.getStateGuard(),
      });
      await executor.commitPreview(s, ytHarness.adapter);
      assert.equal(ytHarness.getSnapshot().templateId, 'yt-thumb');
      assert.equal(ytHarness.getSnapshot().canvasWidth, 1280);
      assert.equal(ytHarness.getSnapshot().canvasHeight, 720);
      assert.equal(ytHarness.getHistoryLength(), 2);

      await ytHarness.engine.execute('undo', {}, { source: 'andy', actor: 'YT Undo', requestId: 'yt-u1' });
      assert.equal(ytHarness.getSnapshot().templateId, 'original');
      assert.equal(ytHarness.getSnapshot().canvasWidth, 800);

      await ytHarness.engine.execute('redo', {}, { source: 'andy', actor: 'YT Redo', requestId: 'yt-r1' });
      assert.equal(ytHarness.getSnapshot().templateId, 'yt-thumb');
      assert.equal(ytHarness.getSnapshot().canvasWidth, 1280);
    }
    mockOpenAiState.customPlanText = null;

    // 31. parseStrictInterpretJson + logout preserving issued client_id & revoking token
    console.log(`31/${TOTAL_TESTS} Test parseStrictInterpretJson oraz wylogowania (logout + oauth/revoke)...`);
    const parsedFence = parseStrictInterpretJson(
      '```json\n{"intent":"Test","needs_clarification":false,"clarification_question":null,"proposed_actions":[{"name":"undo","arguments":{}}],"executed":false}\n```'
    );
    assert.equal(parsedFence.ok, true);

    const logoutRes = await apiCall<{ ok: true; status: { chatgpt: { authState: string; clientId: string | null } } }>(
      '/api/providers/chatgpt/auth/logout',
      'POST',
      {}
    );
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.json.status.chatgpt.authState, 'signed-out');
    assert.equal(logoutRes.json.status.chatgpt.clientId, 'oaiapp_mock_registered_client_001');

    console.log(
      `\nWSZYSTKIE ${TOTAL_TESTS}/${TOTAL_TESTS} TESTÓW ZGODNOŚCI SIWC + FIX-02 + LUMINA-ANDY-04 ZAKOŃCZONE SUKCESEM (MOCK PASS + INTEGRATION PASS).`
    );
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
