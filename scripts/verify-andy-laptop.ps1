<#
.SYNOPSIS
  Skrypt weryfikacji read-only połączenia Lumina <-> Andy AI Engine 0.7.0 na docelowym laptopie Windows 11.
.DESCRIPTION
  - Tryb READ-ONLY względem konfiguracji Engine, Ollama i klienta Kadra (nie modyfikuje clients.toml, nie restartuje Ollama).
  - Nie zapisuje ani nie wypisuje tokenów Bearer na ekranie i nie przekazuje ich jako argumenty procesów potomnych.
  - Ogranicza połączenia do pętli zwrotnej 127.0.0.1 i blokuje przekierowania HTTP (-MaximumRedirection 0).
  - Zgodny z rzeczywistym kontraktem Andy AI Engine (LUMINA-ANDY-01-FIX-02):
      * GET /api/v1/jobs/{job_id} zwraca JobDescriptorResponse (bez result_available); obsługuje m.in. TIMED_OUT.
      * GET /api/v1/jobs/{job_id}/result zwraca JobResultResponse { contract_version, job, result_available, result }.
      * Walidacja zagnieżdżonego InferenceExecuteResponse: success=true, contract_version, request_id, job_id, capability_id,
        rzeczywiste model_id (bez podstawiania oczekiwanego) oraz rzeczywiste device_used.
      * Test SigLIP 2 (siglip2-base-patch16-224 / vision.classify) wysyła image_base64 ALBO image_path (nigdy oba) + niepustą listę labels.
      * Bezpieczne anulowanie własnych aktywnych zadań Luminy i zadań testowych Kadry po przekroczeniu limitu czasu.
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$OllamaUrl = "http://127.0.0.1:11434",
  [string]$LuminaToken = $env:ANDY_ENGINE_TOKEN,
  [string]$KadraToken = $env:ANDY_KADRA_TOKEN,
  [string]$TestImagePath = "",
  [string]$ModelId = "qwen3.5-9b-heretic",
  [string]$KadraModelId = "siglip2-base-patch16-224",
  [string[]]$ClassifyLabels = @("człowiek", "krajobraz", "budynek", "zwierzę")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-LoopbackUrl([string]$UrlValue, [string]$Label) {
  $uri = $null
  if (-not [System.Uri]::TryCreate($UrlValue.Trim(), [System.UriKind]::Absolute, [ref]$uri)) {
    throw "Nieprawidłowy adres URL dla $Label : $UrlValue"
  }
  if ($uri.Scheme -notin @("http", "https")) {
    throw "Niedozwolony protokół dla $Label : $($uri.Scheme)"
  }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo)) {
    throw "Adres $Label nie może zawierać poświadczeń."
  }
  if (-not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw "Adres $Label nie może zawierać query ani fragmentu."
  }
  if ($uri.AbsolutePath -notin @("", "/")) {
    throw "Adres $Label nie może zawierać dowolnej ścieżki bazowej."
  }
  if ($uri.Host -notin @("127.0.0.1", "localhost")) {
    throw "Adres $Label musi wskazywać na loopback (127.0.0.1 / localhost), otrzymano: $($uri.Host)"
  }
  return "$($uri.Scheme)://$($uri.Authority)"
}

$EngineUrl = Assert-LoopbackUrl $EngineUrl "Andy AI Engine"
$OllamaUrl = Assert-LoopbackUrl $OllamaUrl "Ollama"

if ($null -eq $ClassifyLabels -or $ClassifyLabels.Count -eq 0) {
  throw "Lista etykiet ClassifyLabels dla vision.classify nie może być pusta."
}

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
    $ollamaTags = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -Method GET -TimeoutSec 5 -MaximumRedirection 0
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

function Invoke-CancelOwnJobSafely([string]$JobId, [hashtable]$Headers, [string]$OwnerLabel) {
  if ([string]::IsNullOrWhiteSpace($JobId)) { return }
  try {
    Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId/cancel" -Headers $Headers -Method POST -Body "{}" -TimeoutSec 5 -MaximumRedirection 0 | Out-Null
    Write-Host "[INFO] Bezpiecznie anulowano własne zadanie ($OwnerLabel) $JobId." -ForegroundColor Yellow
  } catch {
    Write-Host "[WARN] Nie udało się anulować zadania ($OwnerLabel) $JobId : $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

function Validate-JobResultResponse(
  $JobResultResp,
  [string]$ExpectedJobId,
  [string]$ExpectedRequestId,
  [string]$ExpectedCapabilityId,
  [string]$ExpectedModelId
) {
  if ($null -eq $JobResultResp) {
    throw "Brak odpowiedzi JobResultResponse."
  }
  if (-not $JobResultResp.PSObject.Properties["contract_version"] -or $JobResultResp.contract_version -ne "1.0.0") {
    throw "Niezgodna wersja kontraktu JobResultResponse: $($JobResultResp.contract_version)"
  }
  if (-not $JobResultResp.PSObject.Properties["job"] -or $null -eq $JobResultResp.job) {
    throw "Odpowiedź /result nie zawiera obiektu 'job' (oczekiwano JobResultResponse, nie płaskiego wyniku)."
  }
  if ($JobResultResp.job.job_id -ne $ExpectedJobId) {
    throw "Niezgodny job.job_id w JobResultResponse: $($JobResultResp.job.job_id) != $ExpectedJobId"
  }
  if (-not $JobResultResp.PSObject.Properties["result_available"] -or $JobResultResp.result_available -ne $true) {
    throw "Zadanie $ExpectedJobId ukończone, ale JobResultResponse.result_available=$($JobResultResp.result_available) (oczekiwano true)."
  }
  if (-not $JobResultResp.PSObject.Properties["result"] -or $null -eq $JobResultResp.result) {
    throw "JobResultResponse.result jest puste (null) mimo result_available=true."
  }

  $exec = $JobResultResp.result
  if ($exec.success -ne $true) {
    $errMsg = if ($exec.error -and $exec.error.message) { $exec.error.message } else { "brak opisu błędu" }
    throw "InferenceExecuteResponse.success != true ($errMsg)"
  }
  if ($exec.contract_version -ne "1.0.0") {
    throw "Niezgodna wersja kontraktu InferenceExecuteResponse: $($exec.contract_version)"
  }
  if ($exec.request_id -ne $ExpectedRequestId) {
    throw "Niezgodny request_id w InferenceExecuteResponse: $($exec.request_id) != $ExpectedRequestId"
  }
  if ($exec.job_id -ne $ExpectedJobId) {
    throw "Niezgodny job_id w InferenceExecuteResponse: $($exec.job_id) != $ExpectedJobId"
  }
  if ($exec.capability_id -ne $ExpectedCapabilityId) {
    throw "Niezgodne capability_id w InferenceExecuteResponse: $($exec.capability_id) != $ExpectedCapabilityId"
  }
  if (-not $exec.PSObject.Properties["model_id"] -or [string]::IsNullOrWhiteSpace([string]$exec.model_id)) {
    throw "Brak rzeczywistego pola model_id w InferenceExecuteResponse (nie podstawiam oczekiwanego)."
  }
  if ($exec.model_id -ne $ExpectedModelId) {
    throw "Niezgodny model_id w InferenceExecuteResponse: $($exec.model_id) != $ExpectedModelId"
  }
  if (-not $exec.PSObject.Properties["device_used"] -or [string]::IsNullOrWhiteSpace([string]$exec.device_used)) {
    throw "Brak rzeczywistego pola device_used w InferenceExecuteResponse — brak pełnego potwierdzenia inferencji/GPU."
  }

  return $exec
}

function Validate-LuminaInterpretOutput($OutputObj) {
  $out = $OutputObj
  if ($out -is [string]) {
    $out = $out | ConvertFrom-Json
  }
  if ($null -eq $out) { throw "Brak pola result.output dla text.interpret_command." }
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

function Validate-SpecialistClassifyOutput($OutputObj) {
  $out = $OutputObj
  if ($out -is [string]) {
    $out = $out | ConvertFrom-Json
  }
  if ($null -eq $out) {
    throw "Brak pola result.output dla vision.classify."
  }
  $propNames = @($out.PSObject.Properties.Name)
  if ($propNames.Count -eq 0) {
    throw "Pusty obiekt result.output dla vision.classify."
  }

  $hasKnownClassifyField = $false
  foreach ($candidate in @("predictions", "results", "scores", "labels", "classifications", "top_label", "label", "predicted_label")) {
    if ($propNames -contains $candidate -and $null -ne $out.$candidate) {
      $val = $out.$candidate
      if ($val -is [System.Array]) {
        if ($val.Count -gt 0) { $hasKnownClassifyField = $true }
      } elseif ($val -is [string]) {
        if (-not [string]::IsNullOrWhiteSpace($val)) { $hasKnownClassifyField = $true }
      } else {
        $subProps = @($val.PSObject.Properties.Name)
        if ($subProps.Count -gt 0) { $hasKnownClassifyField = $true }
      }
    }
  }

  if (-not $hasKnownClassifyField) {
    throw "Nie rozpoznano niepustych pól klasyfikacji w result.output dla vision.classify: $($out | ConvertTo-Json -Depth 4 -Compress)"
  }
  return $out
}

function Wait-AsyncJobAndValidateResult(
  [string]$JobId,
  [hashtable]$Headers,
  [string]$OwnerLabel,
  [string]$ExpectedRequestId,
  [string]$ExpectedCapabilityId,
  [string]$ExpectedModelId,
  [int]$TimeoutSeconds = 450
) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $active = $true
  try {
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
      Start-Sleep -Milliseconds 400
      $st = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId" -Headers $Headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
      if (-not $st.PSObject.Properties["status"] -or [string]::IsNullOrWhiteSpace([string]$st.status)) {
        throw "Brak pola status w JobDescriptorResponse dla zadania $JobId."
      }
      if ($st.job_id -and $st.job_id -ne $JobId) {
        throw "Niezgodny job_id w JobDescriptorResponse: $($st.job_id) != $JobId."
      }
      $jobStatus = ([string]$st.status).ToLowerInvariant()

      if ($jobStatus -in @("queued", "pending", "running", "processing", "in_progress")) {
        continue
      }
      if ($jobStatus -in @("timed_out", "timeout")) {
        $active = $false
        throw "Zadanie ($OwnerLabel) $JobId przekroczyło limit czasu (TIMED_OUT): $($st.error_message)"
      }
      if ($jobStatus -in @("failed", "error", "cancelled", "canceled", "expired")) {
        $active = $false
        throw "Zadanie ($OwnerLabel) $JobId zakończone statusem '$($st.status)': $($st.error_message)"
      }
      if ($jobStatus -in @("completed", "succeeded")) {
        $active = $false
        $jobResultResp = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId/result" -Headers $Headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
        $execRes = Validate-JobResultResponse `
          -JobResultResp $jobResultResp `
          -ExpectedJobId $JobId `
          -ExpectedRequestId $ExpectedRequestId `
          -ExpectedCapabilityId $ExpectedCapabilityId `
          -ExpectedModelId $ExpectedModelId
        $sw.Stop()
        return @{
          ms = [math]::Round($sw.Elapsed.TotalMilliseconds)
          exec = $execRes
        }
      }
      $active = $false
      throw "Nieznany status JobStatus dla zadania $JobId : $($st.status)"
    }

    Invoke-CancelOwnJobSafely $JobId $Headers $OwnerLabel
    $active = $false
    throw "Przekroczono limit czasu ($($TimeoutSeconds)s) oczekiwania na zadanie ($OwnerLabel) $JobId."
  } finally {
    if ($sw.IsRunning) { $sw.Stop() }
    if ($active) {
      Invoke-CancelOwnJobSafely $JobId $Headers $OwnerLabel
    }
  }
}

try {
  Write-Host "=== WERYFIKACJA ANDY AI ENGINE NA LAPTOPIE WINDOWS ===" -ForegroundColor Cyan
  Write-Host "VRAM start: $(Get-GpuVramSummary)"

  # 1. Health & Ready
  $health = Invoke-RestMethod -Uri "$EngineUrl/health" -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $ready = Invoke-RestMethod -Uri "$EngineUrl/ready" -Method GET -TimeoutSec 5 -MaximumRedirection 0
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

  # 3. Info, Capabilities, Routing Resolve (bez client_app, allow_fallback=false)
  $info = Invoke-RestMethod -Uri "$EngineUrl/api/v1/info" -Headers $luminaHeaders -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $caps = Invoke-RestMethod -Uri "$EngineUrl/api/v1/capabilities" -Headers $luminaHeaders -Method GET -TimeoutSec 5 -MaximumRedirection 0

  $routingReq = @{
    contract_version = "1.0.0"
    capability_id = "text.interpret_command"
    requested_model_id = $ModelId
    correlation_id = "verify-route-" + [guid]::NewGuid().ToString("N").Substring(0, 12)
    allow_fallback = $false
  } | ConvertTo-Json

  $routing = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $luminaHeaders -Method POST -Body $routingReq -TimeoutSec 10 -MaximumRedirection 0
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
      timeout_seconds = 180
      queue_timeout_seconds = 210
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

    $start = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $luminaHeaders -Method POST -Body $payload -TimeoutSec 10 -MaximumRedirection 0
    $jobId = $start.job_id
    if ([string]::IsNullOrWhiteSpace($jobId)) { throw "Engine nie zwrócił job_id dla Luminy." }

    $done = Wait-AsyncJobAndValidateResult `
      -JobId $jobId `
      -Headers $luminaHeaders `
      -OwnerLabel "lumina" `
      -ExpectedRequestId $reqId `
      -ExpectedCapabilityId "text.interpret_command" `
      -ExpectedModelId $ModelId `
      -TimeoutSeconds 450

    $validatedOut = Validate-LuminaInterpretOutput $done.exec.output
    return @{
      ms = $done.ms
      model_id = $done.exec.model_id
      device_used = $done.exec.device_used
      output = $validatedOut
    }
  }

  # 4. Pojedynczy test inferencji Qwen (text.interpret_command)
  $sample1 = Invoke-LuminaInterpretSample "Rozjaśnij cienie i lekko ociepl zdjęcie"
  Write-Host "[WINDOWS/GPU PASS] Inferencja Lumina/Qwen OK ($($sample1.ms) ms, model=$($sample1.model_id), device=$($sample1.device_used)): $($sample1.output | ConvertTo-Json -Depth 4 -Compress)" -ForegroundColor Green

  # 5. Rzeczywisty test przełączania modeli: Lumina/Qwen -> Kadra/SigLIP 2 (siglip2-base-patch16-224, vision.classify) -> Lumina/Qwen
  if ([string]::IsNullOrWhiteSpace($KadraToken) -or [string]::IsNullOrWhiteSpace($TestImagePath) -or (-not (Test-Path $TestImagePath))) {
    Write-Host "[NOT TESTED] 3 cykle przełączania modeli (Qwen <-> Kadra $KadraModelId vision.classify) pominięte — wymagane są zarówno token Kadry (-KadraToken lub ANDY_KADRA_TOKEN), jak i istniejący obraz testowy (-TestImagePath)." -ForegroundColor Yellow
  } else {
    $resolvedImagePath = (Resolve-Path $TestImagePath).Path
    $imageFileInfo = Get-Item -Path $resolvedImagePath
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
    $kRouting = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $kadraHeaders -Method POST -Body $kRouteReq -TimeoutSec 10 -MaximumRedirection 0
    if ($kRouting.decision_status -ne "RESOLVED_EXECUTABLE" -or $kRouting.inference_ready -ne $true -or $kRouting.selected_model_id -ne $KadraModelId -or $kRouting.fallback_used -ne $false -or (-not [string]::IsNullOrWhiteSpace($kRouting.error_code))) {
      throw "Routing Kadra vision.classify dla $KadraModelId niegotowy: $($kRouting | ConvertTo-Json -Compress)"
    }

    # Preferuj image_base64 dla niewielkiego obrazu (<= 4 MB); wyślij WYŁĄCZNIE image_base64 ALBO image_path (nigdy oba!) + niepustą listę labels
    $classifyPayloadInner = @{
      labels = @($ClassifyLabels)
    }
    if ($imageFileInfo.Length -le (4 * 1024 * 1024)) {
      $imgBytes = [System.IO.File]::ReadAllBytes($resolvedImagePath)
      $classifyPayloadInner["image_base64"] = [Convert]::ToBase64String($imgBytes)
    } else {
      $classifyPayloadInner["image_path"] = $resolvedImagePath
    }

    for ($cycle = 1; $cycle -le 3; $cycle++) {
      $l1 = Invoke-LuminaInterpretSample "Dodaj lekką ciemną winietę -20"

      $kReqId = "verify-kadra-$cycle-" + [guid]::NewGuid().ToString("N").Substring(0, 8)
      $kEnvelope = @{
        contract_version = "1.0.0"
        request_id = $kReqId
        client_app = "kadra"
        capability_id = "vision.classify"
        requested_model_id = $KadraModelId
        timeout_seconds = 60
        payload = $classifyPayloadInner
      } | ConvertTo-Json -Depth 5

      $kStart = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $kadraHeaders -Method POST -Body $kEnvelope -TimeoutSec 10 -MaximumRedirection 0
      $kJobId = $kStart.job_id
      if ([string]::IsNullOrWhiteSpace($kJobId)) { throw "Engine nie zwrócił job_id dla testu Kadry w cyklu #$cycle." }

      $kDone = Wait-AsyncJobAndValidateResult `
        -JobId $kJobId `
        -Headers $kadraHeaders `
        -OwnerLabel "kadra" `
        -ExpectedRequestId $kReqId `
        -ExpectedCapabilityId "vision.classify" `
        -ExpectedModelId $KadraModelId `
        -TimeoutSeconds 75

      $kOut = Validate-SpecialistClassifyOutput $kDone.exec.output

      $l2 = Invoke-LuminaInterpretSample "Ustaw ekspozycję na 0.3"
      $ollamaLive = Assert-ExternalOllamaAlive
      if (-not $ollamaLive.ok) { throw "Zewnętrzna Ollama przestała odpowiadać po cyklu #$cycle." }

      Write-Host "[WINDOWS/GPU PASS] Cykl #$cycle: Lumina($($l1.model_id), $($l1.ms) ms, $($l1.device_used)) -> Kadra($($kDone.exec.model_id), $($kDone.ms) ms, $($kDone.exec.device_used), out=$($kOut | ConvertTo-Json -Depth 3 -Compress)) -> Lumina($($l2.model_id), $($l2.ms) ms, $($l2.device_used)) | Ollama OK | VRAM: $(Get-GpuVramSummary)" -ForegroundColor Green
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
