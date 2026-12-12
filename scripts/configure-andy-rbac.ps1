<#
.SYNOPSIS
  Bezpiecznie konfiguruje lub aktualizuje wpis klienta RBAC "lumina" w D:\AndyAI\Config\clients.toml.
.DESCRIPTION
  - Tworzy kopię zapasową pliku clients.toml z sygnaturą czasu przed jakąkolwiek modyfikacją.
  - Zachowuje wszystkie istniejące wpisy klientów (w tym "kadra") bez zmian.
  - Tworzy lub aktualizuje wyłącznie wpis "lumina" (bez duplikatów).
  - Nadaje wyłącznie wymagane uprawnienia dla LUMINA-ANDY-01:
      permissions = ["models:read", "capabilities:read", "routing:resolve", "jobs:submit", "jobs:read", "jobs:cancel", "inference:execute"]
      allowed_capabilities = ["text.interpret_command"]
      max_active_jobs = 1
  - Nie zapisuje wygenerowanego tokenu do repozytorium ani logów aplikacji.
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = "D:\AndyAI\Config\clients.toml",
  [string]$Token = "",
  [string]$ClientId = "lumina"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($ClientId -ne "lumina") {
  throw "Ten skrypt służy wyłącznie do konfiguracji klienta 'lumina' i nie może modyfikować innych klientów (np. kadra)."
}

if ([string]::IsNullOrWhiteSpace($Token)) {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $hex = ([System.BitConverter]::ToString($bytes) -replace "-", "").ToLowerInvariant()
  $Token = "andy_lumina_$hex"
}

$configDir = Split-Path -Parent $ConfigPath
if (-not (Test-Path $configDir)) {
  New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}

$existingContent = ""
if (Test-Path $ConfigPath) {
  $timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $backupPath = "$ConfigPath.bak.$timestamp"
  Copy-Item -Path $ConfigPath -Destination $backupPath -Force
  Write-Host "[OK] Utworzono kopię zapasową: $backupPath" -ForegroundColor Green
  $existingContent = Get-Content -Path $ConfigPath -Raw -Encoding UTF8
}

# Remove ONLY an existing [clients.lumina] (or [lumina]) section if present, preserving every other client (e.g. kadra)
$lines = if ($existingContent) { $existingContent -split "\r?\n" } else { @() }
$outputLines = New-Object System.Collections.Generic.List[string]
$skipSection = $false

foreach ($line in $lines) {
  if ($line -match '^\s*\[([^\]]+)\]\s*$') {
    $sectionName = $matches[1].Trim()
    if ($sectionName -eq "clients.lumina" -or $sectionName -eq "lumina") {
      $skipSection = $true
      continue
    } else {
      $skipSection = $false
    }
  }
  if (-not $skipSection) {
    $outputLines.Add($line)
  }
}

# Trim trailing blank lines cleanly before appending updated [clients.lumina]
while ($outputLines.Count -gt 0 -and [string]::IsNullOrWhiteSpace($outputLines[$outputLines.Count - 1])) {
  $outputLines.RemoveAt($outputLines.Count - 1)
}

$luminaBlock = @"
[clients.lumina]
name = "lumina"
enabled = true
token = "$Token"
permissions = [
  "models:read",
  "capabilities:read",
  "routing:resolve",
  "jobs:submit",
  "jobs:read",
  "jobs:cancel",
  "inference:execute"
]
allowed_capabilities = ["text.interpret_command"]
max_active_jobs = 1
"@

if ($outputLines.Count -gt 0) {
  $outputLines.Add("")
}
$outputLines.Add($luminaBlock)

$finalContent = ($outputLines -join "`r`n") + "`r`n"
[System.IO.File]::WriteAllText($ConfigPath, $finalContent, [System.Text.UTF8Encoding]::new($false))

Write-Host "[OK] Zapisano konfigurację RBAC dla klienta 'lumina' w $ConfigPath (wpis 'kadra' nienaruszony)." -ForegroundColor Green
Write-Host ""
Write-Host "Token Bearer dla klienta 'lumina' (wklej bezpośrednio w panelu Andy AI w Luminie):" -ForegroundColor Yellow
Write-Host $Token -ForegroundColor Cyan
Write-Host ""
Write-Host "Uwaga: zrestartuj lub przeładuj konfigurację Andy AI Engine zgodnie z instrukcją Engine, jeśli Engine nie odświeża clients.toml automatycznie." -ForegroundColor Gray
