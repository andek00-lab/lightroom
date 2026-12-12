<#
.SYNOPSIS
  LUMINA-ANDY-02 (Zadanie 4) — Niezależny, ściśle READ-ONLY audyt możliwości wizualnych (`vision.describe`) i współpracy z Ollama dla modelu Qwen na Windows 11.
.DESCRIPTION
  - Tryb: ŚCIŚLE READ-ONLY. Nie modyfikuje clients.toml, RBAC, konfiguracji Engine, Ollama ani klienta Kadra; nie instaluje żadnych modeli.
  - Ogranicza wszystkie zapytania do pętli zwrotnej 127.0.0.1 / localhost i blokuje przekierowania HTTP (-MaximumRedirection 0).
  - Nie zapisuje ani nie wypisuje tokenów Bearer.
  - Nigdy nie zakłada działania vision.describe wyłącznie na podstawie listy w GET /api/v1/capabilities.
  - Raportuje 6 niezależnych wymiarów:
      1. text_support
      2. vision_support
      3. photo_analysis_quality
      4. inference_time_ms
      5. vram_usage
      6. ollama_cooperation
  - W przypadku braku potwierdzenia vision.describe jednoznacznie utrzymuje wariant przejściowy histogram_and_metadata_only.
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$OllamaUrl = "http://127.0.0.1:11434",
  [string]$LuminaToken = $env:ANDY_ENGINE_TOKEN,
  [string]$ModelId = "qwen3.5-9b-heretic",
  [string]$TestImagePath = "",
  [switch]$ProbeOllamaDirectVision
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
  if (-not [string]::IsNullOrEmpty($uri.UserInfo) -or -not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw "Adres $Label nie może zawierać poświadczeń, query ani fragmentu."
  }
  if ($uri.AbsolutePath -notin @("", "/")) {
    throw "Adres $Label nie może zawierać dowolnej ścieżki bazowej."
  }
  if ($uri.Host -notin @("127.0.0.1", "localhost")) {
    throw "Adres $Label musi wskazywać wyłącznie na loopback (127.0.0.1 / localhost), otrzymano: $($uri.Host)"
  }
  return "$($uri.Scheme)://$($uri.Authority)"
}

$EngineUrl = Assert-LoopbackUrl $EngineUrl "Andy AI Engine"
$OllamaUrl = Assert-LoopbackUrl $OllamaUrl "Ollama"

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
      return (& nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits | Out-String).Trim()
    } catch {
      return "nvidia-smi niedostępne"
    }
  }
  return "nvidia-smi niedostępne"
}

function Invoke-CancelOwnJobSafely([string]$JobId, [hashtable]$Headers) {
  if ([string]::IsNullOrWhiteSpace($JobId)) { return }
  try {
    Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId/cancel" -Headers $Headers -Method POST -Body "{}" -TimeoutSec 5 -MaximumRedirection 0 | Out-Null
  } catch {
    # ignoruj podczas sprzątania po błędzie/timeout
  }
}

function Wait-EngineJobResult(
  [string]$JobId,
  [hashtable]$Headers,
  [string]$ExpectedRequestId,
  [string]$ExpectedCapabilityId,
  [string]$ExpectedModelId,
  [int]$TimeoutSeconds = 90
) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $active = $true
  $pollIdx = 0
  try {
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
      $waitMs = if ($pollIdx -eq 0) { 1500 } elseif ($sw.Elapsed.TotalMilliseconds -lt 15000) { 2000 } elseif ($sw.Elapsed.TotalMilliseconds -lt 30000) { 3500 } else { 5000 }
      Start-Sleep -Milliseconds $waitMs
      $pollIdx += 1
      $st = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId" -Headers $Headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
      $jobStatus = ([string]$st.status).ToLowerInvariant()
      if ($jobStatus -in @("queued", "pending", "running", "processing", "in_progress")) {
        continue
      }
      $active = $false
      if ($jobStatus -notin @("completed", "succeeded")) {
        throw "Zadanie $JobId zakończone statusem '$($st.status)': $($st.error_message)"
      }
      $res = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$JobId/result" -Headers $Headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
      if ($res.result_available -ne $true -or $null -eq $res.result) {
        throw "Brak wyniku w JobResultResponse dla zadania $JobId."
      }
      if ($res.result.success -ne $true) {
        $errMsg = if ($res.result.error -and $res.result.error.message) { $res.result.error.message } else { "nieznany błąd inferencji" }
        throw "InferenceExecuteResponse.success=false ($errMsg)"
      }
      if ($res.result.request_id -ne $ExpectedRequestId -or $res.result.capability_id -ne $ExpectedCapabilityId -or $res.result.model_id -ne $ExpectedModelId) {
        throw "Niezgodność metadanych odpowiedzi Engine (request_id/capability_id/model_id)."
      }
      $sw.Stop()
      return @{
        wall_ms = [math]::Round($sw.Elapsed.TotalMilliseconds)
        exec = $res.result
      }
    }
    Invoke-CancelOwnJobSafely $JobId $Headers
    $active = $false
    throw "Przekroczono limit czasu ($($TimeoutSeconds)s) dla zadania $JobId."
  } finally {
    if ($sw.IsRunning) { $sw.Stop() }
    if ($active) { Invoke-CancelOwnJobSafely $JobId $Headers }
  }
}

$auditReport = [ordered]@{
  audit_mode = "READ_ONLY"
  timestamp = (Get-Date).ToString("o")
  model_id = $ModelId
  text_support = "NOT TESTED"
  vision_support = "NOT TESTED"
  photo_analysis_quality = "NOT TESTED"
  inference_time_ms = [ordered]@{
    text_interpret_ms = $null
    vision_describe_ms = $null
    ollama_direct_vision_ms = $null
  }
  vram_usage = [ordered]@{
    start = Get-GpuVramSummary
    after_text = $null
    after_vision = $null
  }
  ollama_cooperation = [ordered]@{
    status = "NOT TESTED"
    models_count = $null
    active_ps = $null
    direct_vision_probe = "NOT TESTED"
  }
  engine_diagnostics = [ordered]@{
    health_ok = $false
    ready_ok = $false
    engine_version = $null
    capabilities_lists_vision_describe = $false
    routing_text_status = $null
    routing_vision_status = $null
    routing_vision_reason = $null
  }
  recommended_stage1_mode = "histogram_and_metadata_only"
  notes = @()
}

try {
  Write-Host "=== LUMINA-ANDY-02 — READ-ONLY AUDYT WIZUALNY (vision.describe) ===" -ForegroundColor Cyan
  Write-Host "VRAM start: $($auditReport.vram_usage.start)"

  # 1. Health & Ready
  $health = Invoke-RestMethod -Uri "$EngineUrl/health" -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $ready = Invoke-RestMethod -Uri "$EngineUrl/ready" -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $auditReport.engine_diagnostics.health_ok = $true
  $auditReport.engine_diagnostics.ready_ok = ($ready.ready -eq $true -or $ready.status -eq "ready" -or $ready.status -eq "ok")

  # 2. Ollama read-only check (/api/tags & /api/ps)
  try {
    $tags = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -Method GET -TimeoutSec 5 -MaximumRedirection 0
    $ps = Invoke-RestMethod -Uri "$OllamaUrl/api/ps" -Method GET -TimeoutSec 5 -MaximumRedirection 0
    $auditReport.ollama_cooperation.status = "PASS"
    $auditReport.ollama_cooperation.models_count = if ($tags.models) { $tags.models.Count } else { 0 }
    $auditReport.ollama_cooperation.active_ps = if ($ps.models) { @($ps.models | ForEach-Object { "$($_.name) ($($_.size_vram))" }) } else { @() }
    Write-Host "[PASS] Ollama odpowiada poprawnie (modele: $($auditReport.ollama_cooperation.models_count))" -ForegroundColor Green
  } catch {
    $auditReport.ollama_cooperation.status = "FAIL"
    $auditReport.notes += "Ollama nie odpowiada: $($_.Exception.Message)"
    Write-Host "[FAIL] Ollama nie odpowiada pod $OllamaUrl : $($_.Exception.Message)" -ForegroundColor Red
  }

  $headers = @{
    Authorization = "Bearer $LuminaToken"
    "X-Client-App" = "lumina"
    "Content-Type" = "application/json"
  }

  # 3. Info & Capabilities (bez ślepego zaufania do samej listy capabilities)
  $info = Invoke-RestMethod -Uri "$EngineUrl/api/v1/info" -Headers $headers -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $auditReport.engine_diagnostics.engine_version = $info.version
  $caps = Invoke-RestMethod -Uri "$EngineUrl/api/v1/capabilities" -Headers $headers -Method GET -TimeoutSec 5 -MaximumRedirection 0
  $capsJson = ($caps | ConvertTo-Json -Depth 8 -Compress)
  $hasVisionCap = $capsJson -match '"vision\.describe"'
  $auditReport.engine_diagnostics.capabilities_lists_vision_describe = $hasVisionCap

  # 4. Routing resolve dla text.interpret_command oraz vision.describe
  $textRouteReq = @{
    contract_version = "1.0.0"
    capability_id = "text.interpret_command"
    requested_model_id = $ModelId
    correlation_id = "audit-text-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
    allow_fallback = $false
  } | ConvertTo-Json
  $textRoute = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $headers -Method POST -Body $textRouteReq -TimeoutSec 10 -MaximumRedirection 0
  $auditReport.engine_diagnostics.routing_text_status = "$($textRoute.decision_status) / ready=$($textRoute.inference_ready)"

  $visionRouteReq = @{
    contract_version = "1.0.0"
    capability_id = "vision.describe"
    requested_model_id = $ModelId
    correlation_id = "audit-vision-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
    allow_fallback = $false
  } | ConvertTo-Json
  try {
    $visionRoute = Invoke-RestMethod -Uri "$EngineUrl/api/v1/routing/resolve" -Headers $headers -Method POST -Body $visionRouteReq -TimeoutSec 10 -MaximumRedirection 0
    $auditReport.engine_diagnostics.routing_vision_status = "$($visionRoute.decision_status) / ready=$($visionRoute.inference_ready)"
    $auditReport.engine_diagnostics.routing_vision_reason = $visionRoute.reason_code
  } catch {
    $auditReport.engine_diagnostics.routing_vision_status = "ERROR: $($_.Exception.Message)"
  }

  # 5. Baseline inferencji tekstowej Qwen (text.interpret_command)
  if ($textRoute.decision_status -eq "RESOLVED_EXECUTABLE" -and $textRoute.inference_ready -eq $true) {
    $reqId = "audit-txt-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
    $ctxJson = @{
      current_adjustments = @{ temperature = 0; exposure = 0; shadows = 0; contrast = 0; saturation = 0; vignette = 0; blackAndWhite = $false }
      photography_context = @{
        analysis_scope = "histogram_and_metadata_only"
        image_attached = $false
        histogram_summary = @{ available = $true; avg_brightness_pct = 28.4; shadow_clipping_pct = 7.2; highlight_clipping_pct = 0.0; tonal_balance = "underexposed"; color_balance_hint = "cool_cast" }
      }
      history = @{ can_undo = $false; can_redo = $false; history_index = 0; history_length = 1 }
    } | ConvertTo-Json -Depth 6 -Compress

    $txtPayload = @{
      contract_version = "1.0.0"
      request_id = $reqId
      client_app = "lumina"
      capability_id = "text.interpret_command"
      requested_model_id = $ModelId
      timeout_seconds = 60
      payload = @{
        command = "Ociepl zdjęcie"
        app_context = $ctxJson
        available_actions = @(
          @{ name = "apply_adjustments" },
          @{ name = "undo" },
          @{ name = "redo" }
        )
        think = $false
      }
    } | ConvertTo-Json -Depth 6

    $txtStart = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $headers -Method POST -Body $txtPayload -TimeoutSec 10 -MaximumRedirection 0
    $txtDone = Wait-EngineJobResult -JobId $txtStart.job_id -Headers $headers -ExpectedRequestId $reqId -ExpectedCapabilityId "text.interpret_command" -ExpectedModelId $ModelId -TimeoutSeconds 75
    $auditReport.text_support = "PASS"
    $auditReport.inference_time_ms.text_interpret_ms = if ($txtDone.exec.duration_ms) { $txtDone.exec.duration_ms } else { $txtDone.wall_ms }
    $auditReport.vram_usage.after_text = Get-GpuVramSummary
    Write-Host "[PASS] text_support OK ($($auditReport.inference_time_ms.text_interpret_ms) ms, device=$($txtDone.exec.device_used))" -ForegroundColor Green
  } else {
    $auditReport.text_support = "FAIL"
    $auditReport.notes += "Routing text.interpret_command nie jest RESOLVED_EXECUTABLE."
  }

  # 6. Weryfikacja vision.describe — wymaga obrazu testowego ORAZ rzeczywistego wykonania przez Engine
  if ([string]::IsNullOrWhiteSpace($TestImagePath) -or (-not (Test-Path $TestImagePath))) {
    $auditReport.vision_support = if ($auditReport.engine_diagnostics.routing_vision_status -like "*RESOLVED_EXECUTABLE*") { "NOT TESTED (brak -TestImagePath)" } else { "UNCONFIRMED ($($auditReport.engine_diagnostics.routing_vision_status))" }
    $auditReport.photo_analysis_quality = "NOT TESTED (brak rzeczywistego zdjęcia -TestImagePath)"
    $auditReport.notes += "Podaj -TestImagePath do pomniejszonego zdjęcia (np. 768 px), aby zweryfikować vision.describe i jakość opisu fotografii."
  } else {
    $resolvedImg = (Resolve-Path $TestImagePath).Path
    $imgBytes = [System.IO.File]::ReadAllBytes($resolvedImg)
    if ($imgBytes.Length -gt (4 * 1024 * 1024)) {
      throw "Obraz testowy przekracza 4 MB. Użyj pomniejszonego podglądu (np. max 768-1024 px)."
    }
    $imgBase64 = [Convert]::ToBase64String($imgBytes)

    if ($auditReport.engine_diagnostics.routing_vision_status -like "*RESOLVED_EXECUTABLE*ready=True*") {
      try {
        $vReqId = "audit-vis-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
        $vPayload = @{
          contract_version = "1.0.0"
          request_id = $vReqId
          client_app = "lumina"
          capability_id = "vision.describe"
          requested_model_id = $ModelId
          timeout_seconds = 90
          payload = @{
            image_base64 = $imgBase64
            prompt = "Opisz krótko po polsku ekspozycję, kontrast, balans bieli, główne obszary kadru i ewentualne prześwietlenia lub głębokie cienie na tym zdjęciu."
            think = $false
          }
        } | ConvertTo-Json -Depth 6

        $vStart = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $headers -Method POST -Body $vPayload -TimeoutSec 10 -MaximumRedirection 0
        $vDone = Wait-EngineJobResult -JobId $vStart.job_id -Headers $headers -ExpectedRequestId $vReqId -ExpectedCapabilityId "vision.describe" -ExpectedModelId $ModelId -TimeoutSeconds 90
        $auditReport.vision_support = "PASS"
        $auditReport.inference_time_ms.vision_describe_ms = if ($vDone.exec.duration_ms) { $vDone.exec.duration_ms } else { $vDone.wall_ms }
        $auditReport.vram_usage.after_vision = Get-GpuVramSummary
        $descStr = ($vDone.exec.output | ConvertTo-Json -Depth 4 -Compress)
        $auditReport.photo_analysis_quality = if ($descStr.Length -ge 40) { "PASS (odpowiedź $($descStr.Length) zn. — zweryfikuj merytorycznie ręcznie)" } else { "LIMITED (zbyt krótki opis)" }
        $auditReport.notes += "Próbka vision.describe: $descStr"
      } catch {
        $auditReport.vision_support = "FAIL"
        $auditReport.photo_analysis_quality = "FAIL"
        $auditReport.notes += "Wywołanie vision.describe w Engine nie powiodło się: $($_.Exception.Message)"
      }
    } else {
      $auditReport.vision_support = "UNSUPPORTED_BY_ENGINE_OR_RBAC"
      $auditReport.photo_analysis_quality = "NOT TESTED"
      $auditReport.notes += "Engine routing dla vision.describe zwrócił: $($auditReport.engine_diagnostics.routing_vision_status) ($($auditReport.engine_diagnostics.routing_vision_reason))."
    }

    if ($ProbeOllamaDirectVision) {
      try {
        $swDirect = [System.Diagnostics.Stopwatch]::StartNew()
        $ollamaTagsResp = Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -Method GET -TimeoutSec 5 -MaximumRedirection 0
        $qwenModelObj = $ollamaTagsResp.models | Where-Object { $_.name -like "*Qwen3.5-9B-Heretic*" -or $_.name -like "*qwen3.5*" } | Select-Object -First 1
        if ($null -eq $qwenModelObj) {
          $auditReport.ollama_cooperation.direct_vision_probe = "SKIPPED (nie znaleziono lokalnego modelu Qwen w /api/tags)"
        } else {
          $oReq = @{
            model = $qwenModelObj.name
            stream = $false
            think = $false
            messages = @(
              @{
                role = "user"
                content = "Opisz zwięźle po polsku ekspozycję, cienie i temperaturę barwową tego zdjęcia."
                images = @($imgBase64)
              }
            )
          } | ConvertTo-Json -Depth 6
          $oResp = Invoke-RestMethod -Uri "$OllamaUrl/api/chat" -Method POST -ContentType "application/json" -Body $oReq -TimeoutSec 90 -MaximumRedirection 0
          $swDirect.Stop()
          $auditReport.inference_time_ms.ollama_direct_vision_ms = [math]::Round($swDirect.Elapsed.TotalMilliseconds)
          $auditReport.ollama_cooperation.direct_vision_probe = "PASS ($($oResp.message.content.Length) zn.)"
          if (-not $auditReport.vram_usage.after_vision) {
            $auditReport.vram_usage.after_vision = Get-GpuVramSummary
          }
        }
      } catch {
        $auditReport.ollama_cooperation.direct_vision_probe = "FAIL: $($_.Exception.Message)"
      }
    }
  }

  Write-Host "`n=== WYNIK AUDYTU READ-ONLY ===" -ForegroundColor Cyan
  Write-Host ($auditReport | ConvertTo-Json -Depth 6)
  exit 0
} catch {
  Write-Host "[FAIL] Audyt zakończony błędem: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  $LuminaToken = $null
}
