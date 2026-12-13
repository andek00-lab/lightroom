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
  issuedScope: string;
  force429OnResponses: boolean;
  hangResponsesMs: number;
  refreshCount: number;
  revocationCount: number;
  callbackOmitClientId: boolean;
  callbackClientIdOverride: string | null;
  callbackOverrideState: string | null;
  forceTokenInvalidGrant: boolean;
  omitIdToken: boolean;
  idTokenOverrides: MockIdTokenOverrides | null;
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
    issuedScope: `openid profile email offline_access resource.invoke ${CHATGPT_SIWC_REQUIRED_SCOPE}`,
    force429OnResponses: false,
    hangResponsesMs: 0,
    refreshCount: 0,
    revocationCount: 0,
    callbackOmitClientId: false,
    callbackClientIdOverride: null,
    callbackOverrideState: null,
    forceTokenInvalidGrant: false,
    omitIdToken: false,
    idTokenOverrides: null,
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
    // 1. Official SIWC PKCE + nonce + callback-issued client_id + token response WITHOUT client_id + RS256 JWKS ID token
    console.log('1/18 Test oficjalnego przepływu SIWC (callback client_id, brak client_id w /token, OIDC JWKS)...');
    const startRes = await apiCall<{
      ok: boolean;
      status: { chatgpt: { authState: string; clientId: string | null; extAgentHostId: string } };
    }>('/api/providers/chatgpt/auth/start', 'POST', { openBrowser: true });
    assert.equal(startRes.status, 200);
    assert.equal(mockOpenAiState.lastAuthParams?.get('code_challenge_method'), 'S256');
    assert.equal(mockOpenAiState.lastAuthParams?.get('client_id'), 'dynamic_agent_client');
    assert.ok(Boolean(mockOpenAiState.lastAuthParams?.get('nonce')), 'Autoryzacja musi wysyłać nonce OIDC');
    assert.ok(mockOpenAiState.lastAuthParams?.get('ext_agent_host_id')?.startsWith('urn:uuid:'));
    // Token endpoint must have received the issued client_id (NEVER dynamic_agent_client)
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

    // 2. No auto-switch without user consent + explicit select
    console.log('2/18 Test braku wymuszonego przełączenia dostawcy bez zgody użytkownika...');
    assert.equal(pollRes.json.status.activeProvider, 'andy-local');
    assert.equal(pollRes.json.status.switchSuggestionPending, true);

    const selectRes = await apiCall<{ activeProvider: string; switchSuggestionPending: boolean }>(
      '/api/providers/select',
      'POST',
      { providerId: 'chatgpt' }
    );
    assert.equal(selectRes.status, 200);
    assert.equal(selectRes.json.activeProvider, 'chatgpt');
    assert.equal(selectRes.json.switchSuggestionPending, false);

    // 3. Model discovery GET /v1/models
    console.log('3/18 Test pobierania modeli przez GET /v1/models...');
    const modelsRes = await apiCall<{ ok: boolean; models: Array<{ id: string }> }>(
      '/api/providers/chatgpt/models',
      'POST',
      {}
    );
    assert.equal(modelsRes.status, 200);
    assert.ok(modelsRes.json.models.some((m) => m.id === 'gpt-5.4-mini'));
    assert.ok(!modelsRes.json.models.some((m) => m.id === 'whisper-1'));

    // 4. Token refresh (with rotated id_token OIDC verification)
    console.log('4/18 Test odświeżania tokenów (refresh_token) z weryfikacją id_token...');
    const refreshedTokens = await siwcClient.refreshAccessTokenIfNeeded(true);
    assert.equal(mockOpenAiState.refreshCount, 1);
    assert.equal(mockOpenAiState.lastTokenRequest?.get('grant_type'), 'refresh_token');
    assert.equal(mockOpenAiState.lastTokenRequest?.get('client_id'), 'oaiapp_mock_registered_client_001');
    assert.equal(refreshedTokens.accessToken, 'mock_chatgpt_access_refreshed');

    // 5. Zero secret leakage in HTTP status or encrypted file
    console.log('5/18 Test braku wycieku sekretów i tokenów w API oraz na dysku...');
    const statusText = JSON.stringify(pollRes.json);
    assert.ok(!statusText.includes('mock_chatgpt_access_initial'));
    assert.ok(!statusText.includes('mock_chatgpt_refresh_secret'));
    const diskRaw = fs.readFileSync(siwcAuthPath, 'utf8');
    assert.ok(!diskRaw.includes('mock_chatgpt_access_initial'));
    assert.ok(!diskRaw.includes('mock_chatgpt_access_refreshed'));
    assert.ok(!diskRaw.includes('mock_chatgpt_refresh_secret'));
    assert.ok(!diskRaw.includes('mock_chatgpt_refresh_rotated'));
    assert.ok(diskRaw.includes('encryptedPayload'));

    // 6. Photography privacy guard
    console.log('6/18 Test prywatności fotografii i blokady obrazu bez zgody...');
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

    // 7. CreativePlanExecutor -> Preview -> Commit -> Undo -> Redo
    console.log('7/18 Test wykonania planu wieloetapowego ChatGPT -> Preview -> Commit -> Undo -> Redo...');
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

    // 8. HTTP 429 quota exhaustion -> no auto fallback
    console.log('8/18 Test wyczerpania kwoty ChatGPT (429) i braku auto-fallbacku...');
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

    // 9. Gemini mock + missing key 503
    console.log('9/18 Test adaptera Gemini (mock + brak klucza bez fallbacku)...');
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

    // 10. Deterministic route + separated timings
    console.log('10/18 Test ścieżki deterministycznej i rozdzielonych pomiarów czasu...');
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

    // 11. AbortController cancellation
    console.log('11/18 Test anulowania strumienia SSE przez AbortController...');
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

    // 12. Reject token exchange with dynamic_agent_client (both direct guard and callback)
    console.log('12/18 Test odrzucenia wymiany kodu z dynamic_agent_client...');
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

    mockOpenAiState.callbackOmitClientId = true;
    await guardClient.startAuthFlow({ openBrowser: true });
    assert.equal(guardClient.getPublicStatus().authState, 'signed-out');
    assert.equal(guardClient.getPublicStatus().clientId, null);
    assert.ok(guardClient.getPublicStatus().lastError?.includes('client_id'));
    mockOpenAiState.callbackOmitClientId = false;

    // 13. Preserve issued client_id when one-time authorization code expires + valid re-login
    console.log('13/18 Test zachowania wydanego client_id po wygaśnięciu kodu i ponownego logowania...');
    const persistRegPath = path.join(tmpDir, 'siwc-persist-reg.json');
    const regClient = createTestSiwcClient(persistRegPath);
    mockOpenAiState.forceTokenInvalidGrant = true;
    mockOpenAiState.allAuthClientIds = [];
    await regClient.startAuthFlow({ openBrowser: true });
    assert.equal(regClient.getPublicStatus().authState, 'signed-out');
    assert.equal(
      regClient.getPublicStatus().clientId,
      'oaiapp_mock_registered_client_001',
      'Wydany client_id z callbacku musi zostać zachowany mimo wygaśnięcia kodu!'
    );
    assert.ok(regClient.getPublicStatus().lastError);

    // Reload from disk + re-login MUST use persisted issued client_id (not dynamic_agent_client)
    mockOpenAiState.forceTokenInvalidGrant = false;
    const regClientReloaded = createTestSiwcClient(persistRegPath);
    assert.equal(regClientReloaded.getPublicStatus().clientId, 'oaiapp_mock_registered_client_001');
    mockOpenAiState.allAuthClientIds = [];
    await regClientReloaded.startAuthFlow({ openBrowser: true });
    assert.deepEqual(mockOpenAiState.allAuthClientIds, ['oaiapp_mock_registered_client_001']);
    assert.equal(regClientReloaded.getPublicStatus().authState, 'authenticated');
    assert.equal(regClientReloaded.getPublicStatus().oidcVerified, true);

    // 14. Invalid OAuth state (CSRF protection)
    console.log('14/18 Test odrzucenia niepoprawnego state OAuth (CSRF)...');
    const csrfClient = createTestSiwcClient(path.join(tmpDir, 'siwc-csrf.json'));
    mockOpenAiState.callbackOverrideState = 'tampered_wrong_state';
    await csrfClient.startAuthFlow({ openBrowser: true });
    assert.equal(csrfClient.getPublicStatus().authState, 'signed-out');
    assert.ok(csrfClient.getPublicStatus().lastError?.includes('state'));
    mockOpenAiState.callbackOverrideState = null;

    // 15. Missing id_token (bare access_token must NOT confirm identity) + invalid nonce
    console.log('15/18 Test wymagalności id_token oraz odrzucenia niepoprawnego nonce...');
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

    // 16. Invalid JWT signature (tampered JWKS signature) & expired exp
    console.log('16/18 Test odrzucenia niepoprawnego podpisu JWT i wygasłego exp...');
    mockOpenAiState.idTokenOverrides = { tamperSignature: true };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('podpisu'));

    mockOpenAiState.idTokenOverrides = { exp: Math.floor(Date.now() / 1000) - 3600 };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('wygasł'));

    // 17. Invalid issuer & invalid audience
    console.log('17/18 Test odrzucenia niepoprawnego issuer oraz audience w id_token...');
    mockOpenAiState.idTokenOverrides = { iss: 'https://evil-issuer.example.com' };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('issuer'));

    mockOpenAiState.idTokenOverrides = { aud: 'oaiapp_different_audience_999' };
    await idTokenCheckClient.startAuthFlow({ openBrowser: true });
    assert.equal(idTokenCheckClient.getPublicStatus().authState, 'signed-out');
    assert.ok(idTokenCheckClient.getPublicStatus().lastError?.includes('audience'));
    mockOpenAiState.idTokenOverrides = null;

    // 18. Missing required chatgpt.tokens.use.direct scope + logout + parseStrictInterpretJson
    console.log('18/18 Test braku zakresu chatgpt.tokens.use.direct, parseStrictInterpretJson i wylogowania...');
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
    // Issued client_id remains persisted after logout for clean re-login
    assert.equal(logoutRes.json.status.chatgpt.clientId, 'oaiapp_mock_registered_client_001');

    console.log(
      '\nWSZYSTKIE 18 TESTÓW ZGODNOŚCI SIWC + WIELOMODELOWOŚCI ZAKOŃCZONE SUKCESEM (MOCK PASS + INTEGRATION PASS).'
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
