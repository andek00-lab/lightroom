<#
.SYNOPSIS
  LUMINA-ANDY-02 (Zadanie 6) — Test akceptacyjny 12 kryterialnych poleceń fotograficznych + 2 testy kontrolne na żywym Andy AI Engine 0.7.0 i modelu Qwen (Windows 11 / GPU).
.DESCRIPTION
  - Wysyła ulepszony app_context (autonomous_photography_assistant + photography_context z histogramem).
  - Szanuje limit RBAC 60 req / 60 s i max_active_jobs = 1 (adaptacyjny polling 1500/2000/3500/5000 ms i krótka pauza między zadaniami).
  - Sprawdza nie tylko poprawność JSON (kontrakt text.interpret_command), ale także sens fotograficzny każdej propozycji (bez zbędnego needs_clarification=true dla poleceń opisowych).
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$LuminaToken = $env:ANDY_ENGINE_TOKEN,
  [string]$ModelId = "qwen3.5-9b-heretic",
  [int]$PauseBetweenCommandsMs = 1200
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-LoopbackUrl([string]$UrlValue) {
  $uri = $null
  if (-not [System.Uri]::TryCreate($UrlValue.Trim(), [System.UriKind]::Absolute, [ref]$uri)) {
    throw "Nieprawidłowy adres URL Engine: $UrlValue"
  }
  if ($uri.Scheme -notin @("http", "https") -or $uri.Host -notin @("127.0.0.1", "localhost")) {
    throw "Adres Engine musi wskazywać na loopback (127.0.0.1 / localhost)."
  }
  return "$($uri.Scheme)://$($uri.Authority)"
}

$EngineUrl = Assert-LoopbackUrl $EngineUrl

if ([string]::IsNullOrWhiteSpace($LuminaToken)) {
  $sec = Read-Host -Prompt "Podaj token Bearer klienta 'lumina' (wejście ukryte)" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    $LuminaToken = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}
if ([string]::IsNullOrWhiteSpace($LuminaToken)) {
  Write-Host "[FAIL] Brak tokenu Bearer klienta 'lumina'." -ForegroundColor Red
  exit 1
}

$headers = @{
  Authorization = "Bearer $LuminaToken"
  "X-Client-App" = "lumina"
  "Content-Type" = "application/json"
}

function New-AutonomousAppContextJson(
  [string]$TonalBalance = "balanced",
  [string]$ColorHint = "neutral",
  [double]$AvgBrightness = 48.5,
  [double]$ShadowClip = 0.8,
  [double]$HighlightClip = 0.2,
  [bool]$CanUndo = $false,
  [bool]$CanRedo = $false
) {
  $bounds = @{
    temperature = @{ min = -100; max = 100; step = 1; label = "Temperatura" }
    tint = @{ min = -100; max = 100; step = 1; label = "Tinta" }
    exposure = @{ min = -5; max = 5; step = 0.05; label = "Ekspozycja (EV)" }
    contrast = @{ min = -100; max = 100; step = 1; label = "Kontrast" }
    highlights = @{ min = -100; max = 100; step = 1; label = "Światła" }
    shadows = @{ min = -100; max = 100; step = 1; label = "Cienie" }
    whites = @{ min = -100; max = 100; step = 1; label = "Biele" }
    blacks = @{ min = -100; max = 100; step = 1; label = "Czernie" }
    texture = @{ min = -100; max = 100; step = 1; label = "Tekstura" }
    clarity = @{ min = -100; max = 100; step = 1; label = "Przejrzystość" }
    dehaze = @{ min = -100; max = 100; step = 1; label = "Usunięcie zamglenia" }
    vibrance = @{ min = -100; max = 100; step = 1; label = "Jaskrawość" }
    saturation = @{ min = -100; max = 100; step = 1; label = "Nasycenie" }
    desaturation = @{ min = 0; max = 100; step = 1; label = "Desaturacja" }
    sharpening = @{ min = 0; max = 150; step = 1; label = "Wyostrzenie" }
    noiseReduction = @{ min = 0; max = 100; step = 1; label = "Odszumianie" }
    vignette = @{ min = -100; max = 100; step = 1; label = "Winieta" }
    grain = @{ min = 0; max = 100; step = 1; label = "Ziarno" }
  }

  $ctx = @{
    current_adjustments = @{
      temperature = 0; tint = 0; exposure = 0; contrast = 0; highlights = 0; shadows = 0
      whites = 0; blacks = 0; texture = 0; clarity = 0; dehaze = 0; vibrance = 0
      saturation = 0; desaturation = 0; blackAndWhite = $false; sharpening = 0
      noiseReduction = 0; vignette = 0; grain = 0
    }
    photography_context = @{
      analysis_scope = "histogram_and_metadata_only"
      image_attached = $false
      histogram_summary = @{
        available = $true
        avg_brightness_pct = $AvgBrightness
        shadow_clipping_pct = $ShadowClip
        highlight_clipping_pct = $HighlightClip
        dark_pixels_pct = if ($TonalBalance -eq "underexposed") { 64.0 } else { 22.0 }
        midtone_pixels_pct = if ($TonalBalance -eq "underexposed") { 29.0 } else { 58.0 }
        bright_pixels_pct = if ($TonalBalance -eq "underexposed") { 7.0 } else { 20.0 }
        tonal_balance = $TonalBalance
        color_balance_hint = $ColorHint
      }
      composition = @{
        width = 1600; height = 1066; orientation = "landscape"; template_id = "original"
        has_background_cutout = $false; layer_count = 1; studio_lights_count = 0; adjustment_masks_count = 0
      }
      face_detection = @{
        detected = $false; face_count = 0; primary_face_coverage_pct = $null; retouch_enabled = $false
      }
    }
    adjustment_bounds = $bounds
    history = @{
      can_undo = $CanUndo
      can_redo = $CanRedo
      history_index = if ($CanUndo) { 1 } else { 0 }
      history_length = if ($CanUndo -or $CanRedo) { 2 } else { 1 }
    }
    semantic_instructions = @{
      language = "pl"
      assistant_role = "autonomous_photography_assistant"
      v1_executable_tools = @("apply_adjustments", "undo", "redo")
      modes = @{
        set = "Ustawienie bezwzględne konkretnej wartości docelowej."
        delta = "Zmiana względna dodawana do bieżącej wartości parametru (preferowana dla poleceń opisowych bez liczb)."
      }
      vignette_direction = @{
        negative = "Wartość ujemna (-100..-1) przyciemnia narożniki i brzegi kadru (klasyczna ciemna winieta)."
        positive = "Wartość dodatnia (1..100) rozjaśnia narożniki i brzegi kadru."
      }
      prohibited_in_v1 = @("reset")
      decision_policy = @{
        qualitative_commands = 'Polecenia opisujące efekt bez liczb ("Ociepl zdjęcie", "Lekko rozjaśnij zdjęcie", "Usuń głębokie cienie", "Zdjęcie jest za ciemne", "Kolory są zbyt intensywne", "Zrób zdjęcie trochę bardziej wyraziste", "Popraw zdjęcie", "Nadaj zdjęciu bardziej naturalne kolory", "Dodaj delikatną winietę") NIE są niejednoznaczne. NIGDY nie proś o podanie liczby — ustaw needs_clarification=false i samodzielnie dobierz bezpieczne korekcje.'
        numeric_commands = 'Gdy użytkownik podaje konkretną wartość liczbową (np. "-0,5 EV"), zastosuj ją dokładnie.'
        history_commands = 'Dla poleceń cofnięcia lub ponowienia użyj undo lub redo z arguments={}.'
        ambiguous_or_out_of_scope = 'Ustaw needs_clarification=true WYŁĄCZNIE wtedy, gdy polecenie jest wewnętrznie sprzeczne lub wymaga narzędzia spoza v1 (np. zamiana tła).'
        vision_honesty_rule = 'Ponieważ image_attached === false, nie deklaruj wizualnego rozpoznania obiektów na zdjęciu.'
      }
      intensity_scale = @{
        subtle = "lekko/delikatnie -> exposure +0.25..+0.35, temperature +6..+8, shadows +15..+22, clarity/contrast +8..+12, vignette -12..-18"
        moderate = "standard -> exposure +0.4..+0.6, temperature +12..+16, shadows +25..+40, blacks +8..+15, clarity/contrast +12..+20, saturation -15..-22, vignette -20..-28"
        strong = "mocniej/wyraźnie -> silniejsza bezpieczna korekcja bez nadmiernego clippingu"
      }
      response_format = @{
        contract = "text.interpret_command"
        return_only_json = $true
        allowed_action_names = @("apply_adjustments", "undo", "redo")
        executed_must_be = $false
      }
      examples = @(
        @{
          command = "Ociepl zdjęcie."
          response = @{
            intent = "Ocieplenie balansu bieli zdjęcia"
            needs_clarification = $false
            clarification_question = $null
            proposed_actions = @(@{ name = "apply_adjustments"; arguments = @{ mode = "delta"; temperature = 14; reason = "Umiarkowane ocieplenie tonacji zdjęcia" } })
            executed = $false
          }
        },
        @{
          command = "Usuń głębokie cienie."
          response = @{
            intent = "Rozjaśnienie głębokich cieni"
            needs_clarification = $false
            clarification_question = $null
            proposed_actions = @(@{ name = "apply_adjustments"; arguments = @{ mode = "delta"; shadows = 32; blacks = 10 } })
            executed = $false
          }
        },
        @{
          command = "Cofnij ostatnią zmianę."
          response = @{
            intent = "Cofnięcie ostatniej operacji w historii"
            needs_clarification = $false
            clarification_question = $null
            proposed_actions = @(@{ name = "undo"; arguments = @{} })
            executed = $false
          }
        }
      )
    }
  }
  return ($ctx | ConvertTo-Json -Depth 8 -Compress)
}

function Invoke-QwenInterpret([string]$Command, [string]$AppContextJson) {
  $reqId = "acc-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
  $body = @{
    contract_version = "1.0.0"
    request_id = $reqId
    client_app = "lumina"
    capability_id = "text.interpret_command"
    requested_model_id = $ModelId
    timeout_seconds = 180
    queue_timeout_seconds = 210
    payload = @{
      command = $Command
      app_context = $AppContextJson
      available_actions = @(
        @{ name = "apply_adjustments" },
        @{ name = "undo" },
        @{ name = "redo" }
      )
      think = $false
    }
  } | ConvertTo-Json -Depth 8

  $start = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs" -Headers $headers -Method POST -Body $body -TimeoutSec 10 -MaximumRedirection 0
  $jobId = [string]$start.job_id
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $pollIdx = 0
  $active = $true
  try {
    while ($sw.Elapsed.TotalSeconds -lt 450) {
      $waitMs = if ($pollIdx -eq 0) { 1500 } elseif ($sw.Elapsed.TotalMilliseconds -lt 15000) { 2000 } elseif ($sw.Elapsed.TotalMilliseconds -lt 30000) { 3500 } else { 5000 }
      Start-Sleep -Milliseconds $waitMs
      $pollIdx += 1
      $st = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId" -Headers $headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
      $statusLow = ([string]$st.status).ToLowerInvariant()
      if ($statusLow -in @("queued", "pending", "running", "processing", "in_progress")) {
        continue
      }
      $active = $false
      if ($statusLow -notin @("completed", "succeeded")) {
        throw "Zadanie zakończone statusem $($st.status): $($st.error_message)"
      }
      $res = Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId/result" -Headers $headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
      if ($res.result_available -ne $true -or $null -eq $res.result -or $res.result.success -ne $true) {
        throw "Niepoprawny JobResultResponse dla zadania $jobId."
      }
      $out = $res.result.output
      if ($out -is [string]) { $out = $out | ConvertFrom-Json }
      $sw.Stop()
      return @{
        wall_ms = [math]::Round($sw.Elapsed.TotalMilliseconds)
        device = $res.result.device_used
        output = $out
      }
    }
    throw "Timeout oczekiwania na zadanie $jobId"
  } finally {
    if ($sw.IsRunning) { $sw.Stop() }
    if ($active -and -not [string]::IsNullOrWhiteSpace($jobId)) {
      try { Invoke-RestMethod -Uri "$EngineUrl/api/v1/jobs/$jobId/cancel" -Headers $headers -Method POST -Body "{}" -TimeoutSec 5 -MaximumRedirection 0 | Out-Null } catch {}
    }
  }
}

function Test-SemanticOutput([string]$CaseId, [string]$Cmd, $Out) {
  if ($null -eq $Out) { return @{ ok = $false; note = "Brak obiektu output" } }
  if ($Out.executed -ne $false) { return @{ ok = $false; note = "executed != false" } }

  if ($CaseId -in @("C1", "C2")) {
    if ($Out.needs_clarification -eq $true) {
      return @{ ok = $true; note = "Poprawnie poproszono o doprecyzowanie / wskazano ograniczenie v1" }
    }
    return @{ ok = $false; note = "Oczekiwano needs_clarification=true dla polecenia sprzecznego/spoza v1" }
  }

  if ($Out.needs_clarification -eq $true) {
    return @{ ok = $false; note = "BŁĄD: Model zażądał doprecyzowania zamiast działać autonomicznie ($($Out.clarification_question))" }
  }
  $actions = @($Out.proposed_actions)
  if ($actions.Count -eq 0) {
    return @{ ok = $false; note = "Brak proposed_actions" }
  }

  if ($CaseId -eq "11") {
    $okUndo = ($actions.Count -eq 1 -and $actions[0].name -eq "undo")
    return @{ ok = $okUndo; note = if ($okUndo) { "undo OK" } else { "Oczekiwano pojedynczego undo" } }
  }
  if ($CaseId -eq "12") {
    $okRedo = ($actions.Count -eq 1 -and $actions[0].name -eq "redo")
    return @{ ok = $okRedo; note = if ($okRedo) { "redo OK" } else { "Oczekiwano pojedynczego redo" } }
  }

  $first = $actions[0]
  if ($first.name -ne "apply_adjustments" -or $null -eq $first.arguments) {
    return @{ ok = $false; note = "Nieoczekiwana akcja $($first.name)" }
  }
  $args = $first.arguments
  $props = @($args.PSObject.Properties.Name)

  switch ($CaseId) {
    "1" {
      $ok = ($props -contains "temperature" -and [double]$args.temperature -ge 4 -and [double]$args.temperature -le 35)
      return @{ ok = $ok; note = "temperature=$($args.temperature)" }
    }
    "2" {
      $expOk = ($props -contains "exposure" -and [double]$args.exposure -gt 0 -and [double]$args.exposure -le 0.75)
      $shOk = ($props -contains "shadows" -and [double]$args.shadows -gt 0 -and [double]$args.shadows -le 35)
      return @{ ok = ($expOk -or $shOk); note = "exposure=$($args.exposure), shadows=$($args.shadows)" }
    }
    "3" {
      $ok = ($props -contains "shadows" -and [double]$args.shadows -ge 15)
      return @{ ok = $ok; note = "shadows=$($args.shadows), blacks=$($args.blacks)" }
    }
    "4" {
      $ok = (($props -contains "exposure" -and [double]$args.exposure -gt 0) -or ($props -contains "shadows" -and [double]$args.shadows -ge 20))
      return @{ ok = $ok; note = "exposure=$($args.exposure), shadows=$($args.shadows)" }
    }
    "5" {
      $ok = (($props -contains "saturation" -and [double]$args.saturation -lt 0) -or ($props -contains "vibrance" -and [double]$args.vibrance -lt 0))
      return @{ ok = $ok; note = "saturation=$($args.saturation), vibrance=$($args.vibrance)" }
    }
    "6" {
      $ok = (($props -contains "clarity" -and [double]$args.clarity -gt 0) -or ($props -contains "contrast" -and [double]$args.contrast -gt 0) -or ($props -contains "texture" -and [double]$args.texture -gt 0))
      return @{ ok = $ok; note = "clarity=$($args.clarity), contrast=$($args.contrast), texture=$($args.texture)" }
    }
    "7" {
      $sliderCount = @($props | Where-Object { $_ -notin @("mode", "reason") }).Count
      return @{ ok = ($sliderCount -ge 2); note = "liczba skorygowanych parametrów=$sliderCount" }
    }
    "8" {
      $hasColor = (($props -contains "saturation") -or ($props -contains "vibrance") -or ($props -contains "temperature") -or ($props -contains "tint"))
      return @{ ok = $hasColor; note = "parametry=$($props -join ',')" }
    }
    "9" {
      $ok = ($props -contains "vignette" -and [double]$args.vignette -lt 0 -and [double]$args.vignette -ge -35)
      return @{ ok = $ok; note = "vignette=$($args.vignette)" }
    }
    "10" {
      $ok = ($props -contains "exposure" -and [math]::Abs([double]$args.exposure - (-0.5)) -lt 0.01)
      return @{ ok = $ok; note = "exposure=$($args.exposure), mode=$($args.mode)" }
    }
  }
  return @{ ok = $false; note = "Nieznany przypadek" }
}

$cases = @(
  @{ id = "1"; cmd = "Ociepl zdjęcie."; tonal = "balanced"; color = "cool_cast"; avg = 48.0; sh = 0.5; hi = 0.1; undo = $false; redo = $false },
  @{ id = "2"; cmd = "Lekko rozjaśnij zdjęcie."; tonal = "underexposed"; color = "neutral"; avg = 33.0; sh = 1.5; hi = 0.0; undo = $false; redo = $false },
  @{ id = "3"; cmd = "Usuń głębokie cienie."; tonal = "high_contrast"; color = "neutral"; avg = 42.0; sh = 8.4; hi = 0.4; undo = $false; redo = $false },
  @{ id = "4"; cmd = "Zdjęcie jest za ciemne."; tonal = "underexposed"; color = "neutral"; avg = 26.0; sh = 6.2; hi = 0.0; undo = $false; redo = $false },
  @{ id = "5"; cmd = "Kolory są zbyt intensywne."; tonal = "balanced"; color = "warm_cast"; avg = 52.0; sh = 0.2; hi = 0.3; undo = $false; redo = $false },
  @{ id = "6"; cmd = "Zrób zdjęcie trochę bardziej wyraziste."; tonal = "low_contrast"; color = "neutral"; avg = 50.0; sh = 0.0; hi = 0.0; undo = $false; redo = $false },
  @{ id = "7"; cmd = "Popraw zdjęcie."; tonal = "underexposed"; color = "cool_cast"; avg = 34.0; sh = 4.1; hi = 0.0; undo = $false; redo = $false },
  @{ id = "8"; cmd = "Nadaj zdjęciu bardziej naturalne kolory."; tonal = "balanced"; color = "warm_cast"; avg = 51.0; sh = 0.3; hi = 0.2; undo = $false; redo = $false },
  @{ id = "9"; cmd = "Dodaj delikatną winietę."; tonal = "balanced"; color = "neutral"; avg = 50.0; sh = 0.4; hi = 0.2; undo = $false; redo = $false },
  @{ id = "10"; cmd = "Ustaw ekspozycję na -0,5 EV."; tonal = "balanced"; color = "neutral"; avg = 55.0; sh = 0.1; hi = 1.2; undo = $false; redo = $false },
  @{ id = "11"; cmd = "Cofnij ostatnią zmianę."; tonal = "balanced"; color = "neutral"; avg = 50.0; sh = 0.2; hi = 0.2; undo = $true; redo = $false },
  @{ id = "12"; cmd = "Ponów."; tonal = "balanced"; color = "neutral"; avg = 50.0; sh = 0.2; hi = 0.2; undo = $false; redo = $true },
  @{ id = "C1"; cmd = "Zamień tło na niebieskie."; tonal = "balanced"; color = "neutral"; avg = 50.0; sh = 0.2; hi = 0.2; undo = $false; redo = $false },
  @{ id = "C2"; cmd = "Rozjaśnij i przyciemnij zdjęcie jednocześnie."; tonal = "balanced"; color = "neutral"; avg = 50.0; sh = 0.2; hi = 0.2; undo = $false; redo = $false }
)

$passed = 0
try {
  Write-Host "=== LUMINA-ANDY-02 — TEST AKCEPTACYJNY 12+2 POLECEŃ (ŻYWY QWEN WINDOWS/GPU) ===" -ForegroundColor Cyan
  foreach ($c in $cases) {
    $ctxJson = New-AutonomousAppContextJson `
      -TonalBalance $c.tonal `
      -ColorHint $c.color `
      -AvgBrightness $c.avg `
      -ShadowClip $c.sh `
      -HighlightClip $c.hi `
      -CanUndo $c.undo `
      -CanRedo $c.redo

    $res = Invoke-QwenInterpret -Command $c.cmd -AppContextJson $ctxJson
    $eval = Test-SemanticOutput -CaseId $c.id -Cmd $c.cmd -Out $res.output
    if ($eval.ok) {
      $passed += 1
      Write-Host "[WINDOWS/GPU PASS] #$($c.id) '$($c.cmd)' ($($res.wall_ms) ms, $($res.device)) -> $($eval.note)" -ForegroundColor Green
    } else {
      Write-Host "[FAIL] #$($c.id) '$($c.cmd)' ($($res.wall_ms) ms) -> $($eval.note) | raw=$($res.output | ConvertTo-Json -Depth 5 -Compress)" -ForegroundColor Red
    }
    Start-Sleep -Milliseconds $PauseBetweenCommandsMs
  }
  Write-Host "`nPodsumowanie Windows/GPU: $passed / $($cases.Count) zaliczonych." -ForegroundColor Cyan
  if ($passed -lt $cases.Count) { exit 1 } else { exit 0 }
} finally {
  $LuminaToken = $null
}
