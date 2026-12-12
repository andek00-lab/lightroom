<#
.SYNOPSIS
  Skrypt weryfikacji read-only połączenia Lumina <-> Andy AI Engine 0.7.0 na docelowym laptopie Windows 11.
.DESCRIPTION
  - Tryb READ-ONLY względem konfiguracji Engine, Ollama i klienta Kadra (nie modyfikuje clients.toml, nie restartuje Ollama).
  - Nie zapisuje ani nie wypisuje tokenów Bearer na ekranie i nie przekazuje ich jako argumenty procesów potomnych.
  - Zgodny z rzeczywistym kontraktem Andy AI Engine (commit 82e95dc553aac3cb21b760201a00c529498771c9):
      * RoutingResolveRequest bez client_app i z allow_fallback = false
      * RoutingResolveResponse walidowane wg decision_status=RESOLVED_EXECUTABLE, inference_ready=true, selected_model_id, fallback_used=false
      * app_context przekazywane jako zserializowany JSON string (bez identyfikatorów projektów/plików)
      * Walidacja JobStatus, result_available=true, result.success=true, output.executed=false, proposed_actions
      * Anulowanie własnego zadania lumina po przekroczeniu limitu czasu
      * Prawdziwy test przełączania modeli (3 cykle: Lumina/Qwen text.interpret_command -> Kadra/SigLIP2 vision.classify -> Lumina/Qwen text.interpret_command), gdy dostarczono token Kadry i obraz testowy
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$OllamaUrl = "http://127.0.0.1:11434",
  [string]$LuminaToken = $env:ANDY_ENGINE_TOKEN,
  [string]$KadraToken = $env:ANDY_KADRA_TOKEN,
  [string]$TestImagePath = "",
  [string]$ModelId = "qwen3.5-9b-heretic",
  [string]$KadraModelId = "siglip2"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Read-HiddenToken([string]$PromptText) {
  $sec = Read-Host -Prompt $PromptText -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

if ([string]::IsNullOrWhiteSpace($LuminaToken)) {
  $LuminaToken = Read-HiddenToken "Podaj token Bearer klienta 'lumina' (wejście ukryte)"
}
if ([string]::IsNullOrWhiteSpace($LuminaToken)) {
  Write-Host "[FAIL] Brak tokenu Bearer klienta 'lumina'." -ForegroundColor Red
  exit 1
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

function Assert-ExternalOllamaAlive {
  try {
    $ollamaTags = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -Method GET -TimeoutSec 5
    $count = if ($ollamaTags.models) { $ollamaTags.models.Count } else { 0 }
    return @{ ok = $true; count = $count }
  } catch {
    return @{ ok = $false; error = $_.Exception.Message }
  }
}

function Build-MinimalAppContextJson {
  $ctx = @{
    current_adjustments = @{
      temperature = 0; tint = 0; exposure = 0; contrast = 0; highlights = 0; shadows = 0
      whites = 0; blacks = 0; texture = 0; clarity = 0; dehaze = 0; vibrance = 0
      saturation = 0; desaturation = 0; blackAndWhite = $false; sharpening = 0
      noiseReduction = 0; vignette = 0; grain = 0
    }
    history = @{ can_undo = $false; can_redo = $false; history_index = 0; history_length = 1 }
    semantic_instructions = @{
      language = "pl"
      vignette_direction = @{
        negative = "Wartość ujemna (-100..-1) przyciemnia narożniki i brzegi kadru."
        positive = "Wartość dodatnia (1..100) rozjaśnia narożniki i brzegi kadru."
      }
      prohibited_in_v1 = @("reset")
    }
  }
  return ($ctx | ConvertTo-Json -Depth 6 -Compress)
}

function Validate-LuminaInterpretResult($ResultObj, [string]$ExpectedRequestId) {
  if ($null -eq $ResultObj) { throw "Brak obiektu wyniku zadania." }
  if ($ResultObj.success -ne $true) {
    throw "result.success nie jest true (wartość: $($ResultObj.success))."
  }
  if ($ResultObj.contract_version -ne "1.0.0") {
    throw "Niezgodna wersja kontraktu: $($ResultObj.contract_version)."
  }
  if ($ResultObj.request_id -ne $ExpectedRequestId) {
    throw "Niezgodny request_id: $($ResultObj.request_id) != $ExpectedRequestId."
  }

  $out = $ResultObj.output
  if ($out -is [string]) {
    $out = $out | ConvertFrom-Json
  }
  if ($null -eq $out) { throw "Brak pola result.output." }
  if ($out.executed -ne $false) {
    throw "Naruszenie kontraktu: result.output.executed musi wynosić false (otrzymano: $($out.executed))."
  }
  if (-not $out.needs_clarification) {
    $actions = @($out.proposed_actions)
    if ($actions.Count -eq 0) {
      throw "Brak proposed_actions przy needs_clarification=false."
    }
    foreach ($a in $actions) {
      if ($a.name -notin @("apply_adjustments", "undo", "redo")) {
        throw "Niedozwolona akcja w proposed_actions: $($a.name)."
      }
      if ($a.name -eq "apply_adjustments" -and $null -ne $a.arguments -and $null -ne $a.arguments.PSObject.Properties["reset"]) {
        throw "Niedozwolony parametr 'reset' w apply_adjustments."
      }
    }
  }
  return $out
}

try {
  Write-Host "=== WERYFIKACJA ANDY AI ENGINE NA LAPTOPIE WINDOWS ===" -ForegroundColor Cyan
  Write-Host "VRAM start: $(Get-GpuVramSummary)"

  # 1. Health & Ready
  $health = Invoke-RestMethod -Uri "$EngineUrl/health" -Method GET -TimeoutSec 5
  $ready = Invoke-RestMethod -Uri "$EngineUrl/ready" -Method GET -TimeoutSec 5
  if ($ready.ready -ne $true -and $ready.status -ne "ready" -and $ready.status -ne "ok") {
    throw "Engine /ready nie zgłasza gotowości: $($ready | ConvertTo-Json -Compress)"
  }
  Write-Host "[PASS] /health & /ready OK" -ForegroundColor Green

  # 2. Zewnętrzna Ollama
  $ollamaCheck = Assert-ExternalOllamaAlive
  if (-not $ollamaCheck.ok) {
    throw "Zewnętrzna Ollama nie odpowiada pod $OllamaUrl : $($ollamaCheck.error)"
  }
  Write-Host "[PASS] Zewnętrzna Ollama działa ($($ollamaCheck.count) modeli)" -ForegroundColor Green

  $luminaHeaders = @{
    Authorization = "Bearer $LuminaToken"
    "X-Client-App" = "lumina"
    "Content-Type" = "application/json"
  }

  # 3. Info, Capabilities, Routing Resolve (FIX-03/04: bez client_app, allow_fallback=false)
  $info = Invoke-RestMethod -Uri "$EngineUrl/api/v1/info" -Headers $luminaHeaders -Method GET -TimeoutSec 5
  $caps = Invoke-RestMethod -Uri "$EngineUrl/api/v1/capabilities" -Headers $luminaHeaders -Method GET -TimeoutSec 5

  $routingReq = @{
    contract_version = "1.0.0"
    capability_id = "text.interpret_command"
    requested_model_id = $ModelId
    correlation_id = "verify-route-" + [guid]::NewGuid().ToString("N").Substring(0, 12)
    allow_fallback = $false
  } | ConvertTo-Json

  $routing = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $luminaHeaders -Method POST -Body $routingReq -TimeoutSec 10
  if ($routing.decision_status -ne "RESOLVED_EXECUTABLE") {
    throw "Routing nie jest RESOLVED_EXECUTABLE (status: $($routing.decision_status), reason: $($routing.reason_code))"
  }
  if ($routing.inference_ready -ne $true) {
    throw "Routing zgłasza inference_ready=false (reason: $($routing.reason_code))"
  }
  if ($routing.selected_model_id -ne $ModelId) {
    throw "Niezgodny selected_model_id: $($routing.selected_model_id) != $ModelId"
  }
  if ($routing.fallback_used -ne $false) {
    throw "Niedozwolony fallback_used=true"
  }
  if (-not [string]::IsNullOrWhiteSpace($routing.error_code)) {
    throw "Błąd routingu error_code=$($routing.error_code)"
  }
  Write-Host "[PASS] Routing RESOLVED_EXECUTABLE dla $ModelId (model_load_state=$($routing.model_load_state))" -ForegroundColor Green

  function Invoke-LuminaInterpretSample([string]$CommandText) {
    $reqId = "verify-" + [guid]::NewGuid().ToString("N").Substring(0, 12)
    $appCtxString = Build-MinimalAppContextJson
    $payload = @{
      contract_version = "1.0.0"
      request_id = $reqId
      client_app = "lumina"
      capability_id = "text.interpret_command"
      requested_model_id = $ModelId
      timeout_seconds = 60
      payload = @{
        command = $CommandText
        app_context = $appCtxString
        available_actions = @(
          @{ name = "apply_adjustments" },
          @{ name = "undo" },
          @{ name = "redo" }
        )
        think = $false
      }
    } | ConvertTo-Json -Depth 6

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $start = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $luminaHeaders -Method POST -Body $payload -TimeoutSec 10
    $jobId = $start.job_id
    if ([string]::IsNullOrWhiteSpace($jobId)) { throw "Engine nie zwrócił job_id." }

    try {
      while ($sw.Elapsed.TotalSeconds -lt 75) {
        Start-Sleep -Milliseconds 400
        $st = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId" -Headers $luminaHeaders -Method GET -TimeoutSec 10
        $jobStatus = ([string]$st.status).ToLowerInvariant()

        if ($jobStatus -in @("queued", "pending", "running", "processing", "in_progress")) {
          continue
        }
        if ($jobStatus -in @("failed", "error", "cancelled", "canceled", "expired")) {
          throw "Zadanie $jobId zakończone niepowodzeniem ($jobStatus): $($st.error_message)"
        }
        if ($jobStatus -eq "completed" -or $jobStatus -eq "succeeded") {
          if ($st.result_available -ne $true) {
            throw "Zadanie $jobId ukończone, ale result_available=$($st.result_available) (oczekiwano true)."
          }
          $res = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId/result" -Headers $luminaHeaders -Method GET -TimeoutSec 10
          $validatedOut = Validate-LuminaInterpretResult $res $reqId
          $sw.Stop()
          return @{
            ms = [math]::Round($sw.Elapsed.TotalMilliseconds)
            model_id = if ($res.model_id) { $res.model_id } elseif ($res.selected_model_id) { $res.selected_model_id } else { $ModelId }
            device_used = if ($res.device_used) { $res.device_used } else { "niezgłoszono" }
            output = $validatedOut
          }
        }
        throw "Nieznany status zadania JobStatus: $($st.status)"
      }

      # Timeout: anuluj własne aktywne zadanie
      try {
        Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId/cancel" -Headers $luminaHeaders -Method POST -Body "{}" -TimeoutSec 5 | Out-Null
        Write-Host "[INFO] Anulowano własne zadanie $jobId po przekroczeniu limitu czasu." -ForegroundColor Yellow
      } catch {
        Write-Host "[WARN] Nie udało się anulować zadania $jobId po timeout: $($_.Exception.Message)" -ForegroundColor Yellow
      }
      throw "Przekroczono limit czasu (75s) dla zadania $jobId."
    } finally {
      if ($sw.IsRunning) { $sw.Stop() }
    }
  }

  # 4. Pojedynczy test inferencji Qwen (text.interpret_command)
  $sample1 = Invoke-LuminaInterpretSample "Rozjaśnij cienie i lekko ociepl zdjęcie"
  Write-Host "[WINDOWS/GPU PASS] Inferencja Lumina/Qwen OK ($($sample1.ms) ms, model=$($sample1.model_id), device=$($sample1.device_used)): $($sample1.output | ConvertTo-Json -Depth 4 -Compress)" -ForegroundColor Green

  # 5. FIX-05: Rzeczywisty test przełączania modeli (Lumina/Qwen -> Kadra/SigLIP2 vision.classify -> Lumina/Qwen)
  if ([string]::IsNullOrWhiteSpace($KadraToken) -or [string]::IsNullOrWhiteSpace($TestImagePath) -or (-not (Test-Path $TestImagePath))) {
    Write-Host "[NOT TESTED] 3 cykle przełączania modeli (Qwen <-> Kadra SigLIP2 vision.classify) pominięte — wymagane są zarówno token Kadry (-KadraToken lub ANDY_KADRA_TOKEN), jak i istniejący obraz testowy (-TestImagePath)." -ForegroundColor Yellow
  } else {
    $imgBytes = [System.IO.File]::ReadAllBytes((Resolve-Path $TestImagePath))
    $imgBase64 = [Convert]::ToBase64String($imgBytes)
    $kadraHeaders = @{
      Authorization = "Bearer $KadraToken"
      "X-Client-App" = "kadra"
      "Content-Type" = "application/json"
    }

    # Sprawdź gotowość routingu vision.classify przed pętlą
    $kRouteReq = @{
      contract_version = "1.0.0"
      capability_id = "vision.classify"
      requested_model_id = $KadraModelId
      correlation_id = "verify-kadra-route-" + [guid]::NewGuid().ToString("N").Substring(0, 12)
      allow_fallback = $false
    } | ConvertTo-Json
    $kRouting = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $kadraHeaders -Method POST -Body $kRouteReq -TimeoutSec 10
    if ($kRouting.decision_status -ne "RESOLVED_EXECUTABLE" -or $kRouting.inference_ready -ne $true -or $kRouting.fallback_used -ne $false) {
      throw "Routing Kadra vision.classify niegotowy: $($kRouting | ConvertTo-Json -Compress)"
    }

    for ($cycle = 1; $cycle -le 3; $cycle++) {
      $l1 = Invoke-LuminaInterpretSample "Dodaj lekką ciemną winietę -20"

      $kReqId = "verify-kadra-$cycle-" + [guid]::NewGuid().ToString("N").Substring(0, 8)
      $kPayload = @{
        contract_version = "1.0.0"
        request_id = $kReqId
        client_app = "kadra"
        capability_id = "vision.classify"
        requested_model_id = $KadraModelId
        timeout_seconds = 60
        payload = @{
          image_base64 = $imgBase64
          image_path = (Resolve-Path $TestImagePath).Path
        }
      } | ConvertTo-Json -Depth 5

      $kSw = [System.Diagnostics.Stopwatch]::StartNew()
      $kStart = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $kadraHeaders -Method POST -Body $kPayload -TimeoutSec 10
      $kJobId = $kStart.job_id
      $kResult = $null
      while ($kSw.Elapsed.TotalSeconds -lt 75) {
        Start-Sleep -Milliseconds 350
        $kSt = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$kJobId" -Headers $kadraHeaders -Method GET -TimeoutSec 10
        $ks = ([string]$kSt.status).ToLowerInvariant()
        if ($ks -in @("queued", "pending", "running", "processing", "in_progress")) { continue }
        if ($ks -in @("failed", "error", "cancelled", "canceled", "expired")) {
          throw "Zadanie Kadry $kJobId nie powiodło się ($ks)."
        }
        if ($ks -eq "completed" -or $ks -eq "succeeded") {
          if ($kSt.result_available -ne $true) { throw "Kadra result_available != true." }
          $kResult = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$kJobId/result" -Headers $kadraHeaders -Method GET -TimeoutSec 10
          break
        }
      }
      $kSw.Stop()
      if ($null -eq $kResult -or $kResult.success -ne $true -or $null -eq $kResult.output) {
        throw "Nieudana inferencja vision.classify Kadry w cyklu #$cycle."
      }
      $kModelActual = if ($kResult.model_id) { $kResult.model_id } elseif ($kResult.selected_model_id) { $kResult.selected_model_id } else { $KadraModelId }
      $kDevice = if ($kResult.device_used) { $kResult.device_used } else { "niezgłoszono" }

      $l2 = Invoke-LuminaInterpretSample "Ustaw ekspozycję na 0.3"
      $ollamaLive = Assert-ExternalOllamaAlive
      if (-not $ollamaLive.ok) { throw "Zewnętrzna Ollama przestała odpowiadać po cyklu #$cycle." }

      Write-Host "[WINDOWS/GPU PASS] Cykl #$cycle: Lumina($($l1.model_id), $($l1.ms) ms, $($l1.device_used)) -> Kadra($kModelActual, $([math]::Round($kSw.Elapsed.TotalMilliseconds)) ms, $kDevice) -> Lumina($($l2.model_id), $($l2.ms) ms, $($l2.device_used)) | Ollama OK | VRAM: $(Get-GpuVramSummary)" -ForegroundColor Green
    }
  }

  Write-Host "VRAM koniec: $(Get-GpuVramSummary)"
  exit 0
} catch {
  Write-Host "[FAIL] Weryfikacja zakończona błędem: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  $LuminaToken = $null
  $KadraToken = $null
}
