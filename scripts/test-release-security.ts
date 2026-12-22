import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-release-test-'));
process.env.PHOTOCLIP_EMBEDDED = '1';
process.env.PHOTOCLIP_DESKTOP_IPC = '1';
process.env.NODE_ENV = 'production';
process.env.PHOTOCLIP_MCP_DISCOVERY_PATH = path.join(sandbox, 'mcp.json');
process.env.PHOTOCLIP_ANDY_AUTH_PATH = path.join(sandbox, 'andy.json');
process.env.PHOTOCLIP_CACHE_DIR = path.join(sandbox, 'cache');
process.env.PHOTOCLIP_ENV_PATH = path.join(sandbox, 'missing.env');
process.env.GEMINI_API_KEY = '';
const { startServer } = await import('../server');
const { server, port, uiToken } = await startServer(0);
const url = 'http://127.0.0.1:' + port;
const headers = { 'X-Lumina-UI': '1', Authorization: 'Bearer ' + uiToken };
try {
  assert.equal((await fetch(url + '/api/ai/status')).status, 403);
  for (const route of ['/api/ai/test', '/api/ai/create-image']) {
    assert.equal((await fetch(url + route, { method: 'POST' })).status, 403);
  }
  assert.equal((await fetch(url + '/api/ai/status', {
    headers: { 'X-Lumina-UI': '1', Authorization: 'Bearer wrong' },
  })).status, 401);
  const status = await fetch(url + '/api/ai/status', { headers });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).configured, false);
  assert.equal((await fetch(url + '/api/ai/status', {
    headers: { ...headers, Origin: 'https://example.invalid', 'X-Forwarded-Host': 'example.invalid' },
  })).status, 403);
  const statusCode = await new Promise<number | undefined>((resolve, reject) => {
    const req = http.get(url + '/api/ai/status', { headers: { ...headers, Host: 'example.invalid' } },
      res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(statusCode, 403);
  console.log('PASS: Legacy cloud AI session guard, wrong token, cross-origin and invalid Host.');
} finally {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  fs.rmSync(sandbox, { recursive: true, force: true });
}
