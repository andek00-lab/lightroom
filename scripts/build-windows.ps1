$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js 24 LTS required: https://nodejs.org/"
}
node --version
if ($LASTEXITCODE -ne 0) { throw "Node.js unavailable" }

npm.cmd ci --include=optional
if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
node scripts/verify-native-bindings.mjs
if ($LASTEXITCODE -ne 0) { throw "Native binding check failed" }
npm.cmd run lint
if ($LASTEXITCODE -ne 0) { throw "Type check failed" }
npm.cmd run build:desktop
if ($LASTEXITCODE -ne 0) { throw "Desktop build failed" }
foreach ($test in @("test:mcp", "test:andy", "test:creative", "test:creative:react", "test:providers", "test:release-security")) {
    npm.cmd run $test
    if ($LASTEXITCODE -ne 0) { throw "$test failed" }
}
npm.cmd exec -- electron-builder --win --x64 --publish never
if ($LASTEXITCODE -ne 0) { throw "Windows packaging failed" }
node scripts/verify-packaged-mcp.mjs --packaged
if ($LASTEXITCODE -ne 0) { throw "Packaged MCP verification failed" }
Get-ChildItem -Path release -Filter *.exe | Get-FileHash -Algorithm SHA256
