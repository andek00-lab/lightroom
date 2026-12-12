<#
.SYNOPSIS
  Bezpiecznie konfiguruje lub weryfikuje klienta RBAC "lumina" dla Andy AI Engine 0.7.0.
.DESCRIPTION
  Zgodny z rzeczywistym kontraktem Engine (commit 82e95dc553aac3cb21b760201a00c529498771c9):
  - Preferuje oficjalne API administracyjne Engine:
      GET /api/v1/admin/clients
      POST /api/v1/admin/clients
      POST /api/v1/admin/clients/{client_id}/rotate (wyłącznie z flagą -RotateExisting)
  - Jeśli klient "lumina" już istnieje: weryfikuje uprawnienia i NIE tworzy duplikatu ani NIE rotuje działającego tokenu.
  - W trybie plikowym (-UseTomlFallback) używa wyłącznie parsera Python `tomllib` oraz mechanizmu hashowania Engine
    (`andy_engine.security.manager`) lub `token_env` — format `[[clients]]` z `client_id = "lumina"` (bez `[clients.lumina]` i bez jawnego pola `token`).
  - Nigdy nie modyfikuje wpisu `kadra`, nie ujawnia tokenów w konsoli ani w argumentach procesów,
    nie przechowuje tokenu administratora w Luminie i nie restartuje Ollama.
#>
[CmdletBinding()]
param(
  [string]$EngineUrl = "http://127.0.0.1:8765",
  [string]$ConfigPath = "D:\AndyAI\Config\clients.toml",
  [string]$EngineRoot = "D:\AndyAI",
  [switch]$UseTomlFallback,
  [switch]$UseTokenEnv,
  [string]$TokenEnvVar = "ANDY_LUMINA_CLIENT_TOKEN",
  [switch]$RotateExisting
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

$ExpectedClientSpec = @{
  client_id = "lumina"
  role = "client_app"
  allowed_capabilities = @("text.interpret_command")
  max_active_jobs = 1
  rate_limit_requests = 60
  rate_limit_window_seconds = 60
  mcp_allowed = $false
  permissions = $ExpectedPermissions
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

function Compare-LuminaClientSpec($ExistingClient) {
  $issues = New-Object System.Collections.Generic.List[string]
  if ($ExistingClient.role -ne "client_app") {
    $issues.Add("role=$($ExistingClient.role) (oczekiwano: client_app)")
  }
  $caps = @($ExistingClient.allowed_capabilities)
  if (($caps -join ",") -ne "text.interpret_command") {
    $issues.Add("allowed_capabilities=[$($caps -join ',')] (oczekiwano: text.interpret_command)")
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
  $actualPerms = @($ExistingClient.permissions)
  foreach ($p in $ExpectedPermissions) {
    if ($actualPerms -notcontains $p) {
      $issues.Add("brak uprawnienia: $p")
    }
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

# --- TRYB 1: Preferowane oficjalne API administracyjne Engine ---
if (-not $UseTomlFallback) {
  Write-Host "=== Konfiguracja RBAC klienta 'lumina' przez Admin API Andy AI Engine ===" -ForegroundColor Cyan
  $adminToken = Read-SecretFromPrompt "Podaj token administratora Engine (wejście ukryte; nie jest nigdzie zapisywany)"
  if ([string]::IsNullOrWhiteSpace($adminToken)) {
    throw "Przerwano: pusty token administratora. Jeśli chcesz skonfigurować offline plik clients.toml, użyj -UseTomlFallback."
  }

  $headers = @{
    Authorization = "Bearer $adminToken"
    "Content-Type" = "application/json"
  }
  $adminToken = $null

  $clientsResp = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients" -Headers $headers -Method GET -TimeoutSec 10
  $clientsList = if ($clientsResp -is [System.Array]) { $clientsResp } elseif ($clientsResp.clients) { @($clientsResp.clients) } elseif ($clientsResp.items) { @($clientsResp.items) } else { @() }
  $existing = $clientsList | Where-Object { $_.client_id -eq "lumina" } | Select-Object -First 1

  if ($null -ne $existing) {
    $issues = Compare-LuminaClientSpec $existing
    if ($issues.Count -gt 0) {
      Write-Host "[FAIL] Klient 'lumina' już istnieje, ale ma niezgodną konfigurację RBAC:" -ForegroundColor Red
      foreach ($iss in $issues) { Write-Host "  - $iss" -ForegroundColor Red }
      Write-Host "API Engine nie udostępnia endpointu aktualizacji uprawnień istniejącego klienta. Zaktualizuj wpis ręcznie lub przez bezpieczny tryb -UseTomlFallback po wykonaniu kopii zapasowej." -ForegroundColor Yellow
      exit 1
    }

    Write-Host "[OK] Klient 'lumina' już istnieje w Engine i spełnia wszystkie wymagania RBAC (nie utworzono duplikatu)." -ForegroundColor Green
    if ($RotateExisting) {
      $rotResp = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients/lumina/rotate" -Headers $headers -Method POST -Body "{}" -TimeoutSec 10
      $newToken = if ($rotResp.token) { $rotResp.token } elseif ($rotResp.raw_token) { $rotResp.raw_token } else { $null }
      if ([string]::IsNullOrWhiteSpace($newToken)) {
        throw "Engine zrotował token, ale nie zwrócił wartości nowego tokenu w odpowiedzi."
      }
      Copy-TokenSafelyToClipboard $newToken
      $newToken = $null
    } else {
      Write-Host "[INFO] Zachowano istniejący działający token (brak automatycznej rotacji)." -ForegroundColor Gray
    }
    exit 0
  }

  $createBody = $ExpectedClientSpec | ConvertTo-Json -Depth 4
  $created = Invoke-RestMethod -Uri "$EngineUrl/api/v1/admin/clients" -Headers $headers -Method POST -Body $createBody -TimeoutSec 10
  $createdToken = if ($created.token) { $created.token } elseif ($created.raw_token) { $created.raw_token } else { $null }
  Write-Host "[OK] Utworzono klienta RBAC 'lumina' przez API administracyjne Engine." -ForegroundColor Green
  if (-not [string]::IsNullOrWhiteSpace($createdToken)) {
    Copy-TokenSafelyToClipboard $createdToken
    $createdToken = $null
  } else {
    Write-Host "[INFO] Jeśli Engine nie zwrócił tokenu przy tworzeniu, użyj tokenu z konfiguracji Engine lub -RotateExisting." -ForegroundColor Gray
  }
  exit 0
}

# --- TRYB 2: Bezpieczna edycja TOML przez parser Python tomllib + mechanizm Engine ---
Write-Host "=== Konfiguracja RBAC klienta 'lumina' w pliku TOML ($ConfigPath) ===" -ForegroundColor Cyan

$pythonExe = @(
  (Join-Path $EngineRoot ".venv\Scripts\python.exe"),
  (Join-Path $EngineRoot "venv\Scripts\python.exe"),
  "python"
) | Where-Object { $_ -eq "python" -or (Test-Path $_) } | Select-Object -First 1

if (-not $pythonExe) {
  throw "Nie znaleziono interpretera Python (wymagany do parsera tomllib i bezpiecznego hashowania Engine)."
}

# Przygotowanie kopii zapasowej przed jakąkolwiek modyfikacją
$configDir = Split-Path -Parent $ConfigPath
if (-not (Test-Path $configDir)) {
  New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
if (Test-Path $ConfigPath) {
  $ts = Get-Date -Format "yyyyMMdd-HHmmss"
  $backupPath = "$ConfigPath.bak.$ts"
  Copy-Item -Path $ConfigPath -Destination $backupPath -Force
  Write-Host "[OK] Utworzono kopię zapasową: $backupPath" -ForegroundColor Green
}

$rawTokenForStdin = ""
if (-not $UseTokenEnv) {
  $rawTokenForStdin = Read-SecretFromPrompt "Podaj docelowy token klienta 'lumina' do zahashowania przez Engine (Enter = wygeneruj automatycznie)"
  if ([string]::IsNullOrWhiteSpace($rawTokenForStdin)) {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $rawTokenForStdin = "andy_lumina_" + (([System.BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant())
  }
}

$pyScript = @'
import json
import os
import sys
import tomllib

config_path = os.environ["LUMINA_CFG_PATH"]
engine_root = os.environ["LUMINA_ENGINE_ROOT"]
use_token_env = os.environ.get("LUMINA_USE_TOKEN_ENV") == "1"
token_env_var = os.environ.get("LUMINA_TOKEN_ENV_VAR", "ANDY_LUMINA_CLIENT_TOKEN")
raw_token = sys.stdin.read().strip()

expected_perms = [
    "models:read",
    "capabilities:read",
    "routing:resolve",
    "jobs:submit",
    "jobs:read",
    "jobs:cancel",
    "inference:execute",
]

if os.path.exists(config_path):
    with open(config_path, "rb") as f:
        data = tomllib.load(f)
else:
    data = {}

if not isinstance(data, dict):
    raise SystemExit("Błąd struktury clients.toml")

clients = data.get("clients", [])
if not isinstance(clients, list):
    raise SystemExit("Błąd formatu clients.toml: wymagana jest tablica [[clients]], a nie słownik [clients.*].")

for c in clients:
    if not isinstance(c, dict):
        raise SystemExit("Nieprawidłowy wpis w [[clients]].")
    if "token" in c or "raw_token" in c:
        raise SystemExit("Wykryto niedozwolone jawne pole token/raw_token w clients.toml.")

existing_lumina = [c for c in clients if c.get("client_id") == "lumina"]
if len(existing_lumina) > 1:
    raise SystemExit("Wykryto duplikat klienta 'lumina' w clients.toml.")

if len(existing_lumina) == 1:
    cur = existing_lumina[0]
    mismatches = []
    if cur.get("role") != "client_app":
        mismatches.append(f"role={cur.get('role')}")
    if cur.get("allowed_capabilities") != ["text.interpret_command"]:
        mismatches.append(f"allowed_capabilities={cur.get('allowed_capabilities')}")
    if cur.get("max_active_jobs") != 1:
        mismatches.append(f"max_active_jobs={cur.get('max_active_jobs')}")
    if cur.get("rate_limit_requests") != 60:
        mismatches.append(f"rate_limit_requests={cur.get('rate_limit_requests')}")
    if cur.get("rate_limit_window_seconds") != 60:
        mismatches.append(f"rate_limit_window_seconds={cur.get('rate_limit_window_seconds')}")
    if cur.get("mcp_allowed") is not False:
        mismatches.append(f"mcp_allowed={cur.get('mcp_allowed')}")
    cur_perms = cur.get("permissions") or []
    for p in expected_perms:
        if p not in cur_perms:
            mismatches.append(f"brak uprawnienia {p}")
    if mismatches:
        raise SystemExit("Klient 'lumina' już istnieje z niezgodnymi uprawnieniami: " + ", ".join(mismatches))
    print(json.dumps({"action": "unchanged"}))
    sys.exit(0)

new_entry = {
    "client_id": "lumina",
    "role": "client_app",
    "allowed_capabilities": ["text.interpret_command"],
    "max_active_jobs": 1,
    "rate_limit_requests": 60,
    "rate_limit_window_seconds": 60,
    "mcp_allowed": False,
    "permissions": expected_perms,
}

if use_token_env:
    new_entry["token_env"] = token_env_var
else:
    if not raw_token:
        raise SystemExit("Brak tokenu na wejściu standardowym.")
    src_path = os.path.join(engine_root, "src")
    if os.path.isdir(src_path) and src_path not in sys.path:
        sys.path.insert(0, src_path)
    try:
        from andy_engine.security import manager as sec_mgr
    except Exception as exc:
        raise SystemExit(
            f"Nie można zaimportować andy_engine.security.manager z {engine_root} ({exc}). Użyj Admin API lub -UseTokenEnv."
        )
    # Wykryj istniejący mechanizm Engine do generowania skrótu tokenu
    if hasattr(sec_mgr, "hash_token_with_salt"):
        t_hash, t_salt = sec_mgr.hash_token_with_salt(raw_token)
        new_entry["token_hash"] = t_hash
        new_entry["token_salt"] = t_salt
    elif hasattr(sec_mgr, "SecurityManager") and hasattr(sec_mgr.SecurityManager, "hash_token"):
        res = sec_mgr.SecurityManager.hash_token(raw_token)
        if isinstance(res, tuple) and len(res) == 2:
            new_entry["token_hash"], new_entry["token_salt"] = res
        elif isinstance(res, dict) and "token_hash" in res and "token_salt" in res:
            new_entry["token_hash"] = res["token_hash"]
            new_entry["token_salt"] = res["token_salt"]
        else:
            raise SystemExit("Nieobsługiwany format wyniku SecurityManager.hash_token.")
    else:
        raise SystemExit("Brak kompatybilnej funkcji hashującej w andy_engine.security.manager. Użyj Admin API lub -UseTokenEnv.")

clients.append(new_entry)
data["clients"] = clients

def format_toml_val(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, str):
        return json.dumps(v)
    if isinstance(v, list):
        return "[" + ", ".join(format_toml_val(x) for x in v) + "]"
    raise SystemExit(f"Nieobsługiwany typ wartości TOML: {type(v)}")

lines = []
for k, v in data.items():
    if k == "clients":
        continue
    if not isinstance(v, (dict, list)):
        lines.append(f"{k} = {format_toml_val(v)}")
if lines:
    lines.append("")

for c in clients:
    lines.append("[[clients]]")
    for ck, cv in c.items():
        if ck in ("token", "raw_token"):
            raise SystemExit("Próba zapisu jawnego tokenu została zablokowana.")
        lines.append(f"{ck} = {format_toml_val(cv)}")
    lines.append("")

serialized = "\n".join(lines)
# Weryfikacja pełnym parserem TOML przed zapisem
reparsed = tomllib.loads(serialized)
if len(reparsed.get("clients", [])) != len(clients):
    raise SystemExit("Błąd weryfikacji liczby klientów po serializacji.")

tmp_path = config_path + ".tmp." + str(os.getpid())
with open(tmp_path, "w", encoding="utf-8", newline="\n") as f:
    f.write(serialized)
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp_path, config_path)
print(json.dumps({"action": "written", "clients_count": len(clients)}))
'@

$env:LUMINA_CFG_PATH = $ConfigPath
$env:LUMINA_ENGINE_ROOT = $EngineRoot
$env:LUMINA_USE_TOKEN_ENV = if ($UseTokenEnv) { "1" } else { "0" }
$env:LUMINA_TOKEN_ENV_VAR = $TokenEnvVar

try {
  $pyOut = $rawTokenForStdin | & $pythonExe -c $pyScript
  $parsedOut = $pyOut | ConvertFrom-Json
  if ($parsedOut.action -eq "unchanged") {
    Write-Host "[OK] Klient 'lumina' już istnieje w $ConfigPath i spełnia wymagania RBAC (wpis 'kadra' nienaruszony)." -ForegroundColor Green
  } else {
    Write-Host "[OK] Zapisano atomowo klienta 'lumina' w formacie [[clients]] w $ConfigPath (wpis 'kadra' nienaruszony)." -ForegroundColor Green
    if ($UseTokenEnv) {
      Write-Host "[INFO] Skonfigurowano token_env = '$TokenEnvVar'. Ustaw tę zmienną środowiskową dla usługi Andy AI Engine." -ForegroundColor Yellow
    } else {
      Copy-TokenSafelyToClipboard $rawTokenForStdin
    }
  }
} finally {
  $rawTokenForStdin = $null
  Remove-Item Env:LUMINA_CFG_PATH -ErrorAction SilentlyContinue
  Remove-Item Env:LUMINA_ENGINE_ROOT -ErrorAction SilentlyContinue
  Remove-Item Env:LUMINA_USE_TOKEN_ENV -ErrorAction SilentlyContinue
  Remove-Item Env:LUMINA_TOKEN_ENV_VAR -ErrorAction SilentlyContinue
}
