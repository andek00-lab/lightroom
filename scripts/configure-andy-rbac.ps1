<#
.SYNOPSIS
  Bezpiecznie konfiguruje lub weryfikuje klienta RBAC "lumina" dla Andy AI Engine 0.7.0 przez oficjalne Admin API.
.DESCRIPTION
  Zgodny z rzeczywistym kontraktem Engine (LUMINA-ANDY-01-FIX-02):
  - Używa wyłącznie lokalnego Admin API pod 127.0.0.1 z blokadą przekierowań HTTP (-MaximumRedirection 0):
      GET  /api/v1/admin/clients
      POST /api/v1/admin/clients
      POST /api/v1/admin/clients/{client_id}/rotate (wyłącznie z flagą -RotateExisting; odczyt pola `new_token`)
  - Jeśli klient "lumina" już istnieje: weryfikuje DOKŁADNĄ zgodność zestawu permissions, allowed_capabilities,
    enabled=true oraz revoked=false — bez tworzenia duplikatu i bez automatycznej rotacji.
  - Automatyczna modyfikacja pliku clients.toml (-UseTomlFallback) jest wyłączona ze względów bezpieczeństwa:
    standardowy parser Python `tomllib` jest tylko do odczytu i nie gwarantuje bezstratnego zachowania całej
    konfiguracji TOML oraz działającego wpisu `kadra`. Dostępny jest wyłącznie tryb odczytu `-VerifyTomlReadOnly`.
  - Rzeczywiste ścieżki Windows na docelowym laptopie:
      Python Engine: D:\AndyAI\Environments\engine\Scripts\python.exe
      Źródła Engine: D:\AndyAI\Engine\Andy-AI-Engine-source\AndyAIEngine
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$ConfigPath = "D:\AndyAI\Config\clients.toml",
  [string]$PythonExe = "D:\AndyAI\Environments\engine\Scripts\python.exe",
  [string]$EngineSourceRoot = "D:\AndyAI\Engine\Andy-AI-Engine-source\AndyAIEngine",
  [switch]$RotateExisting,
  [switch]$UseTomlFallback,
  [switch]$VerifyTomlReadOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ExpectedPermissions = @(
  "models:read",
  "capabilities:read",
  "routing:resolve",
  "jobs:submit",
  "jobs:read",
  "jobs:cancel",
  "inference:execute"
)

$ExpectedCapabilities = @("text.interpret_command")

$ExpectedClientSpec = @{
  client_id = "lumina"
  role = "client_app"
  allowed_capabilities = $ExpectedCapabilities
  max_active_jobs = 1
  rate_limit_requests = 60
  rate_limit_window_seconds = 60
  mcp_allowed = $false
  enabled = $true
  permissions = $ExpectedPermissions
}

function Assert-AdminLoopback127([string]$RawUrl) {
  $uri = $null
  if (-not [System.Uri]::TryCreate($RawUrl.Trim(), [System.UriKind]::Absolute, [ref]$uri)) {
    throw "Nieprawidłowy adres Admin API: $RawUrl"
  }
  if ($uri.Scheme -notin @("http", "https")) {
    throw "Niedozwolony protokół Admin API: $($uri.Scheme)"
  }
  if ($uri.Host -ne "127.0.0.1") {
    throw "Adres Admin API jest ściśle ograniczony do 127.0.0.1 (otrzymano: $($uri.Host))."
  }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo)) {
    throw "Adres Admin API nie może zawierać poświadczeń (user:pass)."
  }
  if (-not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw "Adres Admin API nie może zawierać parametrów zapytania ani fragmentu."
  }
  if ($uri.AbsolutePath -notin @("", "/")) {
    throw "Adres Admin API nie może zawierać dowolnej ścieżki bazowej."
  }
  return "$($uri.Scheme)://$($uri.Authority)"
}

$EngineUrl = Assert-AdminLoopback127 $EngineUrl

if ($UseTomlFallback) {
  Write-Host "[BLOCKED] Automatyczna edycja pliku clients.toml (-UseTomlFallback) została wyłączona." -ForegroundColor Red
  Write-Host "Powód: standardowy parser Python tomllib działa wyłącznie w trybie odczytu i nie gwarantuje bezstratnego zachowania całej konfiguracji TOML ani bezpieczeństwa istniejącego klienta 'kadra'." -ForegroundColor Yellow
  Write-Host "Użyj preferowanego trybu Admin API (uruchom bez flagi -UseTomlFallback) lub opcjonalnej weryfikacji tylko-do-odczytu (-VerifyTomlReadOnly)." -ForegroundColor Yellow
  exit 2
}

if ($VerifyTomlReadOnly) {
  Write-Host "=== Inspekcja READ-ONLY pliku clients.toml ($ConfigPath) ===" -ForegroundColor Cyan
  if (-not (Test-Path $PythonExe)) {
    throw "Nie znaleziono interpretera Python Engine pod ścieżką: $PythonExe"
  }
  if (-not (Test-Path $ConfigPath)) {
    throw "Nie znaleziono pliku konfiguracyjnego: $ConfigPath"
  }
  $pyInspect = @'
import json
import os
import tomllib

cfg = os.environ["LUMINA_CFG_PATH"]
with open(cfg, "rb") as f:
    data = tomllib.load(f)

clients = data.get("clients", [])
if not isinstance(clients, list):
    raise SystemExit("Niezgodny format: brak tablicy [[clients]] (wykryto inny typ).")

summary = []
for c in clients:
    if not isinstance(c, dict):
        raise SystemExit("Nieprawidłowy element w [[clients]].")
    if "token" in c or "raw_token" in c:
        raise SystemExit("OSTRZEŻENIE: wykryto jawne pole token/raw_token w [[clients]].")
    summary.append({
        "client_id": c.get("client_id"),
        "role": c.get("role"),
        "enabled": c.get("enabled"),
        "revoked": c.get("revoked"),
        "allowed_capabilities": c.get("allowed_capabilities"),
        "has_token_env": bool(c.get("token_env")),
        "has_token_hash": bool(c.get("token_hash")),
    })
print(json.dumps({"clients_count": len(summary), "clients": summary}, ensure_ascii=False, indent=2))
'@
  $env:LUMINA_CFG_PATH = $ConfigPath
  try {
    & $PythonExe -c $pyInspect
    exit $LASTEXITCODE
  } finally {
    Remove-Item Env:LUMINA_CFG_PATH -ErrorAction SilentlyContinue
  }
}

function Read-SecretFromPrompt([string]$PromptText) {
  $sec = Read-Host -Prompt $PromptText -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

function Compare-ExactStringSet([string[]]$Actual, [string[]]$Expected, [string]$FieldName) {
  $issues = New-Object System.Collections.Generic.List[string]
  $actualSet = @($Actual | Sort-Object -Unique)
  $expectedSet = @($Expected | Sort-Object -Unique)

  foreach ($item in $expectedSet) {
    if ($actualSet -notcontains $item) {
      $issues.Add("${FieldName}: brak elementu '$item'")
    }
  }
  foreach ($item in $actualSet) {
    if ($expectedSet -notcontains $item) {
      $issues.Add("${FieldName}: nadmiarowy niedozwolony element '$item'")
    }
  }
  return $issues
}

function Compare-LuminaClientSpec($ExistingClient) {
  $issues = New-Object System.Collections.Generic.List[string]

  if ($ExistingClient.role -ne "client_app") {
    $issues.Add("role=$($ExistingClient.role) (oczekiwano: client_app)")
  }
  if (-not $ExistingClient.PSObject.Properties["enabled"] -or $ExistingClient.enabled -ne $true) {
    $issues.Add("enabled=$($ExistingClient.enabled) (oczekiwano: true)")
  }
  if (-not $ExistingClient.PSObject.Properties["revoked"] -or $ExistingClient.revoked -ne $false) {
    $issues.Add("revoked=$($ExistingClient.revoked) (oczekiwano: false)")
  }
  if ([int]$ExistingClient.max_active_jobs -ne 1) {
    $issues.Add("max_active_jobs=$($ExistingClient.max_active_jobs) (oczekiwano: 1)")
  }
  if ([int]$ExistingClient.rate_limit_requests -ne 60) {
    $issues.Add("rate_limit_requests=$($ExistingClient.rate_limit_requests) (oczekiwano: 60)")
  }
  if ([int]$ExistingClient.rate_limit_window_seconds -ne 60) {
    $issues.Add("rate_limit_window_seconds=$($ExistingClient.rate_limit_window_seconds) (oczekiwano: 60)")
  }
  if ([bool]$ExistingClient.mcp_allowed -ne $false) {
    $issues.Add("mcp_allowed=$($ExistingClient.mcp_allowed) (oczekiwano: false)")
  }

  foreach ($capIssue in (Compare-ExactStringSet @($ExistingClient.allowed_capabilities) $ExpectedCapabilities "allowed_capabilities")) {
    $issues.Add($capIssue)
  }
  foreach ($permIssue in (Compare-ExactStringSet @($ExistingClient.permissions) $ExpectedPermissions "permissions")) {
    $issues.Add($permIssue)
  }

  return $issues
}

function Copy-TokenSafelyToClipboard([string]$RawToken) {
  if (Get-Command "Set-Clipboard" -ErrorAction SilentlyContinue) {
    Set-Clipboard -Value $RawToken
    Write-Host "[OK] Nowy token klienta 'lumina' skopiowano bezpiecznie do schowka (nie wyświetlono go w konsoli)." -ForegroundColor Green
    Write-Host "     Wklej token bezpośrednio w panelu Andy AI w Luminie (Ctrl+V), a następnie wyczyść schowek." -ForegroundColor Gray
  } else {
    throw "Brak polecenia Set-Clipboard. Nie wypisuję tokenu w konsoli ze względów bezpieczeństwa."
  }
}

Write-Host "=== Konfiguracja RBAC klienta 'lumina' przez Admin API Andy AI Engine ($EngineUrl) ===" -ForegroundColor Cyan
$adminToken = Read-SecretFromPrompt "Podaj token administratora Engine (wejście ukryte; nie jest nigdzie zapisywany)"
if ([string]::IsNullOrWhiteSpace($adminToken)) {
  throw "Przerwano: pusty token administratora."
}

$headers = @{
  Authorization = "Bearer $adminToken"
  "Content-Type" = "application/json"
}
$adminToken = $null

$clientsResp = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients" -Headers $headers -Method GET -TimeoutSec 10 -MaximumRedirection 0
$clientsList = if ($clientsResp -is [System.Array]) { $clientsResp } elseif ($clientsResp.clients) { @($clientsResp.clients) } elseif ($clientsResp.items) { @($clientsResp.items) } else { @() }
$existing = @($clientsList | Where-Object { $_.client_id -eq "lumina" })

if ($existing.Count -gt 1) {
  throw "Wykryto duplikat klienta 'lumina' w odpowiedzi Admin API."
}

if ($existing.Count -eq 1) {
  $luminaClient = $existing[0]
  $issues = Compare-LuminaClientSpec $luminaClient
  if ($issues.Count -gt 0) {
    Write-Host "[FAIL] Klient 'lumina' istnieje, ale nie spełnia dokładnej specyfikacji RBAC:" -ForegroundColor Red
    foreach ($iss in $issues) { Write-Host "  - $iss" -ForegroundColor Red }
    exit 1
  }

  Write-Host "[OK] Klient 'lumina' istnieje w Engine i spełnia dokładną specyfikację RBAC (enabled=true, revoked=false, dokładny zestaw permissions/capabilities)." -ForegroundColor Green
  if ($RotateExisting) {
    $rotResp = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients/lumina/rotate" -Headers $headers -Method POST -Body "{}" -TimeoutSec 10 -MaximumRedirection 0
    $newToken = if ($rotResp.PSObject.Properties["new_token"]) { [string]$rotResp.new_token } else { "" }
    if ([string]::IsNullOrWhiteSpace($newToken)) {
      throw "Odpowiedź /api/v1/admin/clients/lumina/rotate nie zawiera oczekiwanego pola 'new_token'."
    }
    Copy-TokenSafelyToClipboard $newToken
    $newToken = $null
  } else {
    Write-Host "[INFO] Zachowano istniejący działający token (brak automatycznej rotacji; użyj -RotateExisting tylko gdy chcesz zrotować token)." -ForegroundColor Gray
  }
  exit 0
}

$createBody = $ExpectedClientSpec | ConvertTo-Json -Depth 4
$created = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients" -Headers $headers -Method POST -Body $createBody -TimeoutSec 10 -MaximumRedirection 0
$createdToken = if ($created.PSObject.Properties["new_token"] -and -not [string]::IsNullOrWhiteSpace([string]$created.new_token)) {
  [string]$created.new_token
} elseif ($created.PSObject.Properties["token"] -and -not [string]::IsNullOrWhiteSpace([string]$created.token)) {
  [string]$created.token
} else {
  ""
}
Write-Host "[OK] Utworzono klienta RBAC 'lumina' przez Admin API Engine." -ForegroundColor Green
if (-not [string]::IsNullOrWhiteSpace($createdToken)) {
  Copy-TokenSafelyToClipboard $createdToken
  $createdToken = $null
} else {
  Write-Host "[INFO] Jeśli odpowiedź tworzenia klienta nie zawiera nowego tokenu, użyj -RotateExisting (odczyt pola new_token)." -ForegroundColor Gray
}
exit 0
