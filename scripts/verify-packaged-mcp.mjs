import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'os';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const EXPECTED_TOOLS = [
  'get_capabilities',
  'get_active_project',
  'get_image_preview',
  'get_editor_settings',
  'get_histogram',
  'apply_adjustments',
  'undo',
  'redo',
].sort();

async function verifyServerProcess(executablePath, scriptPath, envExtra) {
  const isolatedCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-mcp-verify-'));
  const transport = new StdioClientTransport({
    command: executablePath,
    args: [scriptPath],
    cwd: isolatedCwd,
    env: {
      ...process.env,
      ...envExtra,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'lumina-package-verifier', version: '1.0.0' });
  try {
    await client.connect(transport);
    const listRes = await client.listTools();
    const listedNames = listRes.tools.map((t) => t.name).sort();
    assert.deepEqual(
      listedNames,
      EXPECTED_TOOLS,
      `Niekompletna lista narzędzi MCP: oczekiwano ${EXPECTED_TOOLS.join(',')}, otrzymano ${listedNames.join(',')}`
    );
    return listedNames;
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    try {
      fs.rmSync(isolatedCwd, { recursive: true, force: true });
    } catch {
      // ignore cleanup race on Windows
    }
  }
}

async function main() {
  const requirePackaged = process.argv.includes('--packaged');
  const distScript = path.resolve('dist-electron/lumina-mcp-server.mjs');
  assert.ok(fs.existsSync(distScript), `Brak zbudowanego pliku serwera MCP: ${distScript}`);

  // 1. Verify standalone dist-electron bundle runs in isolated directory without node_modules
  const distTools = await verifyServerProcess(process.execPath, distScript, {});
  console.log(`[OK] Standalone dist-electron/lumina-mcp-server.mjs (${distTools.length} narzędzi)`);

  // 2. Verify Windows packaged Electron application (if --packaged or release/win-unpacked exists)
  const unpackedDir = path.resolve('release/win-unpacked');
  if (requirePackaged || fs.existsSync(unpackedDir)) {
    const exePath = path.join(unpackedDir, 'PhotoClip Pro.exe');
    const asarPath = path.join(unpackedDir, 'resources', 'app.asar');
    const extraMcpPath = path.join(unpackedDir, 'resources', 'mcp', 'lumina-mcp-server.mjs');
    const unpackedMcpPath = path.join(
      unpackedDir,
      'resources',
      'app.asar.unpacked',
      'dist-electron',
      'lumina-mcp-server.mjs'
    );

    assert.ok(fs.existsSync(exePath), `Brak pliku wykonywalnego Electron: ${exePath}`);
    assert.ok(fs.existsSync(asarPath), `Brak archiwum app.asar: ${asarPath}`);
    assert.ok(
      fs.existsSync(extraMcpPath),
      `Brak samodzielnego serwera MCP poza app.asar: ${extraMcpPath}`
    );
    assert.ok(
      fs.existsSync(unpackedMcpPath),
      `Brak wypakowanego serwera MCP w app.asar.unpacked: ${unpackedMcpPath}`
    );

    // Launch MCP server using the packaged PhotoClip Pro.exe runtime (ELECTRON_RUN_AS_NODE=1) without external Node.js
    const packagedTools = await verifyServerProcess(exePath, extraMcpPath, {
      ELECTRON_RUN_AS_NODE: '1',
      PHOTOCLIP_MCP_DISCOVERY_PATH: path.join(
        process.env.APPDATA || os.homedir(),
        'photoclip-pro',
        'mcp-bridge.json'
      ),
    });
    console.log(
      `[OK] Spakowany serwer MCP w Electron (PhotoClip Pro.exe + ELECTRON_RUN_AS_NODE=1): ${packagedTools.length}/8 narzędzi`
    );

    // Verify installers exist
    const setupExe = path.resolve('release/PhotoClip-Pro-1.0.0-x64-Setup.exe');
    const portableExe = path.resolve('release/PhotoClip-Pro-1.0.0-x64-Portable.exe');
    assert.ok(fs.existsSync(setupExe), `Brak instalatora Setup.exe: ${setupExe}`);
    assert.ok(fs.existsSync(portableExe), `Brak pliku Portable.exe: ${portableExe}`);
    console.log('[OK] Zweryfikowano Setup.exe i Portable.exe');
  } else {
    console.log('[INFO] Pominięto test release/win-unpacked (brak katalogu release/win-unpacked w tym środowisku).');
  }
}

main().catch((err) => {
  console.error('[VERIFY MCP FAIL]', err);
  process.exit(1);
});
