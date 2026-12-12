<#
.SYNOPSIS
  Skrypt weryfikacji read-only połączenia Lumina <-> Andy AI Engine 0.7.0 na docelowym laptopie Windows 11.
.DESCRIPTION
  - Tryb READ-ONLY względem konfiguracji Engine, Ollama i klienta Kadra (nie modyfikuje clients.toml, nie restartuje Ollama).
  - Nie zapisuje ani nie wypisuje tokenu Bearer na ekranie.
  - Sprawdza: /health, /ready, /api/v1/info, /api/v1/capabilities, /api/v1/routing/resolve,
    działanie zewnętrznej Ollama (127.0.0.1:11434), testowy job text.interpret_command, VRAM (nvidia-smi)
    oraz opcjonalnie 3 cykle naprzemienne lumina -> kadra -> lumina (jeśli podano $KadraToken).
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$OllamaUrl = "http://127.0.0.1:11434",
  [string]$LuminaToken = $env:ANDY_ENGINE_TOKEN,
  [string]$KadraToken = "",
  [string]$ModelId = "qwen3.5-9b-heretic"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($LuminaToken)) {
  $sec = Read-Host -Prompt "Podaj token Bearer klienta 'lumina' (wejście ukryte)" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    $LuminaToken = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

function Get-GpuVramSummary {
  if (Get-Command "nvidia-smi" -ErrorAction SilentlyContinue) {
    try {
      return (& nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader,nounits | Out-String).Trim()
    } catch {
      return "nvidia-smi niedostępne"
    }
  }
  return "nvidia-smi niedostępne"
}

Write-Host "=== WERYFIKACJA ANDY AI ENGINE NA LAPTOPIE WINDOWS ===" -ForegroundColor Cyan
Write-Host "VRAM przed testem: $(Get-GpuVramSummary)"

# 1. Health & Ready
$health = Invoke-RestMethod -Uri "$EngineUrl/health" -Method GET -TimeoutSec 5
$ready = Invoke-RestMethod -Uri "$EngineUrl/ready" -Method GET -TimeoutSec 5
Write-Host "[PASS] /health: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green
Write-Host "[PASS] /ready:  $($ready | ConvertTo-Json -Compress)" -ForegroundColor Green

# 2. External Ollama read-only check
try {
  $ollamaTags = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -Method GET -TimeoutSec 5
  Write-Host "[PASS] Zewnętrzna Ollama działa ($($ollamaTags.models.Count) modeli)" -ForegroundColor Green
} catch {
  Write-Host "[WARN] Nie udało się odpytać Ollama pod $OllamaUrl : $($_.Exception.Message)" -ForegroundColor Yellow
}

$luminaHeaders = @{
  Authorization = "Bearer $LuminaToken"
  "X-Client-App" = "lumina"
  "Content-Type" = "application/json"
}

# 3. Info, Capabilities, Routing Resolve
$info = Invoke-RestMethod -Uri "$EngineUrl/api/v1/info" -Headers $luminaHeaders -Method GET -TimeoutSec 5
$caps = Invoke-RestMethod -Uri "$EngineUrl/api/v1/capabilities" -Headers $luminaHeaders -Method GET -TimeoutSec 5
$routingBody = @{
  contract_version = "1.0.0"
  client_app = "lumina"
  capability_id = "text.interpret_command"
  requested_model_id = $ModelId
} | ConvertTo-Json
$routing = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $luminaHeaders -Method POST -Body $routingBody -TimeoutSec 8
Write-Host "[PASS] /api/v1/info: $($info | ConvertTo-Json -Compress)" -ForegroundColor Green
Write-Host "[PASS] /api/v1/capabilities: $($caps | ConvertTo-Json -Compress)" -ForegroundColor Green
Write-Host "[PASS] /api/v1/routing/resolve: $($routing | ConvertTo-Json -Compress)" -ForegroundColor Green

# 4. Real async job test with Polish photographic command
function Invoke-LuminaInterpretSample([string]$CommandText) {
  $reqId = "verify-" + [guid]::NewGuid().ToString("N").Substring(0, 12)
  $payload = @{
    contract_version = "1.0.0"
    request_id = $reqId
    client_app = "lumina"
    capability_id = "text.interpret_command"
    requested_model_id = $ModelId
    timeout_seconds = 60
    payload = @{
      command = $CommandText
      app_context = @{
        project_id = "verify-laptop-proj"
        project_name = "Test Laptop"
        active_photo_name = "sample.jpg"
        current_adjustments = @{
          temperature = 0; tint = 0; exposure = 0; contrast = 0; highlights = 0; shadows = 0
          whites = 0; blacks = 0; texture = 0; clarity = 0; dehaze = 0; vibrance = 0
          saturation = 0; desaturation = 0; blackAndWhite = $false; sharpening = 0
          noiseReduction = 0; vignette = 0; grain = 0
        }
        history = @{ can_undo = $false; can_redo = $false; history_index = 0; history_length = 1 }
      }
      available_actions = @(
        @{ name = "apply_adjustments" },
        @{ name = "undo" },
        @{ name = "redo" }
      )
      think = $false
    }
  } | ConvertTo-Json -Depth 8

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $start = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $luminaHeaders -Method POST -Body $payload -TimeoutSec 10
  $jobId = $start.job_id
  while ($sw.Elapsed.TotalSeconds -lt 75) {
    Start-Sleep -Milliseconds 400
    $st = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId" -Headers $luminaHeaders -Method GET -TimeoutSec 10
    if ($st.status -eq "completed") {
      $res = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId/result" -Headers $luminaHeaders -Method GET -TimeoutSec 10
      $sw.Stop()
      return @{ ms = [math]::Round($sw.Elapsed.TotalMilliseconds); result = $res }
    }
    if ($st.status -in @("failed", "cancelled", "expired")) {
      throw "Job $jobId zakończony statusem: $($st.status)"
    }
  }
  throw "Timeout zadania $jobId"
}

$sample1 = Invoke-LuminaInterpretSample "Rozjaśnij cienie i lekko ociepl zdjęcie"
Write-Host "[PASS] Async job lumina OK ($($sample1.ms) ms): $($sample1.result | ConvertTo-Json -Depth 6 -Compress)" -ForegroundColor Green

# 5. Optional 3 alternating cycles lumina -> kadra -> lumina (if KadraToken provided)
if (-not [string]::IsNullOrWhiteSpace($KadraToken)) {
  $kadraHeaders = @{ Authorization = "Bearer $KadraToken"; "X-Client-App" = "kadra" }
  for ($cycle = 1; $cycle -le 3; $cycle++) {
    $l1 = Invoke-LuminaInterpretSample "Dodaj lekką ciemną winietę -20"
    $kInfo = Invoke-RestMethod -Uri "$EngineUrl/api/v1/info" -Headers $kadraHeaders -Method GET -TimeoutSec 5
    $l2 = Invoke-LuminaInterpretSample "Ustaw ekspozycję na 0.3"
    Write-Host "[PASS] Cykl naprzemienny #$cycle (lumina $($l1.ms) ms -> kadra OK -> lumina $($l2.ms) ms)" -ForegroundColor Green
  }
} else {
  Write-Host "[INFO] Pominięto test naprzemienny kadra (brak parametru -KadraToken)." -ForegroundColor Gray
}

Write-Host "VRAM po teście: $(Get-GpuVramSummary)"
