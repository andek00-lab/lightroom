$ErrorActionPreference = "Stop"

Write-Host "=================================================" -ForegroundColor Cyan
Write-Host "  PhotoClip Pro — Budowanie instalki dla Windows  " -ForegroundColor Cyan
Write-Host "=================================================" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Nie znaleziono Node.js. Zainstaluj Node.js 20 LTS lub nowszy: https://nodejs.org/"
  exit 1
}

$nodeVer = node -v
Write-Host "[1/5] Wykryto Node.js $nodeVer" -ForegroundColor Green

if (-not (Test-Path "node_modules")) {
  Write-Host "[2/5] Instalowanie zaleznosci aplikacji (npm install)..." -ForegroundColor Yellow
  npm install
} else {
  Write-Host "[2/5] Katalog node_modules juz istnieje." -ForegroundColor Green
}

$hasElectron = Test-Path "node_modules\electron"
$hasBuilder = Test-Path "node_modules\electron-builder"
if (-not $hasElectron -or -not $hasBuilder) {
  Write-Host "[3/5] Pobieranie narzedzi pakujacych Electron + electron-builder..." -ForegroundColor Yellow
  npm install --no-save electron@^34.0.0 electron-builder@^25.1.8
} else {
  Write-Host "[3/5] Narzedzia Electron i electron-builder sa gotowe." -ForegroundColor Green
}

Write-Host "[4/5] Kompilowanie aplikacji frontendowej i lokalnego serwera..." -ForegroundColor Yellow
npm run build:desktop

Write-Host "[5/5] Tworzenie instalatora NSIS (.exe) oraz wersji Portable..." -ForegroundColor Yellow
npx electron-builder --win --x64

Write-Host ""
Write-Host "GOTOWE! Pliki wyjsciowe znajduja sie w katalogu .\release\" -ForegroundColor Green
Get-ChildItem -Path "release" -Filter "*.exe" | ForEach-Object {
  Write-Host ("  -> " + $_.FullName) -ForegroundColor Cyan
}
