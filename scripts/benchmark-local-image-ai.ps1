<#
.SYNOPSIS
  LUMINA-IMAGE-AI-01 (Zadanie 5) — Powtarzalny benchmark lokalnych modeli generowania i edycji obrazów dla Windows 11 (RTX PRO 500 Blackwell 6 GB VRAM + 32 GB RAM).
.DESCRIPTION
  - NIGDY nie pobiera automatycznie wielogigabajtowych wag z internetu (wymusza HF_HUB_OFFLINE=1, TRANSFORMERS_OFFLINE=1, local_files_only=True).
  - Nie modyfikuje konfiguracji produkcyjnej Andy AI Engine (clients.toml / RBAC) ani istniejących modeli Ollama / SigLIP 2.
  - Każdy test (model, scenariusz, rozdzielczość) wykonuje w izolowanym procesie potomnym Pythona, aby uniknąć kolizji VRAM i rzetelnie zmierzyć wycieki pamięci.
  - Mierzy: czas ładowania/inferencji/zwalniania, szczytowy RAM i GPU VRAM (ciągły polling nvidia-smi co 200 ms), stabilność/OOM, maksymalną praktyczną rozdzielczość oraz dryf pikseli poza maską (Scenariusz 7).
  - Zapisuje wyniki JSON, raport Markdown oraz obrazy wyjściowe do D:\AndyAI\Benchmarks\.
#>
[CmdletBinding()]
param(
  [string]$BaseDir = "D:\AndyAI",
  [string]$PythonExe = "D:\AndyAI\Environments\specialist\python.exe",
  [string]$ModelsRoot = "D:\AndyAI\Models\ImageGen",
  [string]$BenchmarksRoot = "D:\AndyAI\Benchmarks",
  [string]$PortraitPath = "",
  [string]$ReferencePortraitPath = "",
  [string[]]$Models = @("flux2-klein-4b", "qwen-image-edit", "sdxl-inpaint", "sd15-inpaint", "lama", "sam2", "realesrgan"),
  [string[]]$Scenarios = @("01_t2i_generate", "02_add_hat", "03_remove_object", "04_change_clothing", "05_generative_bg", "06_preserve_identity", "07_strict_masked_edit"),
  [int[]]$Resolutions = @(512, 768, 1024),
  [string]$ComfyUiUrl = "",
  [string]$OllamaUrl = "http://127.0.0.1:11434",
  [switch]$PreflightOnly,
  [switch]$UseSequentialCpuOffload,
  [switch]$UnloadOllamaBeforeBenchmark
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-LoopbackUrlIfProvided([string]$UrlValue, [string]$Label) {
  if ([string]::IsNullOrWhiteSpace($UrlValue)) { return "" }
  $uri = $null
  if (-not [System.Uri]::TryCreate($UrlValue.Trim(), [System.UriKind]::Absolute, [ref]$uri)) {
    throw "Nieprawidłowy URL dla $Label : $UrlValue"
  }
  if ($uri.Scheme -notin @("http", "https")) {
    throw "Niedozwolony protokół dla $Label : $($uri.Scheme)"
  }
  if ($uri.Host -notin @("127.0.0.1", "localhost")) {
    throw "URL $Label musi wskazywać na loopback (127.0.0.1 / localhost), otrzymano: $($uri.Host)"
  }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo) -or -not [string]::IsNullOrEmpty($uri.Query) -or -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw "URL $Label nie może zawierać poświadczeń, query ani fragmentu."
  }
  return "$($uri.Scheme)://$($uri.Authority)"
}

$ComfyUiUrl = Assert-LoopbackUrlIfProvided $ComfyUiUrl "ComfyUI"
$OllamaUrl = Assert-LoopbackUrlIfProvided $OllamaUrl "Ollama"

function Get-NvidiaVramSnapshot {
  if (-not (Get-Command "nvidia-smi" -ErrorAction SilentlyContinue)) {
    return @{ available = $false; used_mb = 0; free_mb = 0; total_mb = 0; gpu_name = "unavailable"; driver = "unavailable" }
  }
  try {
    $line = (& nvidia-smi --query-gpu=name,driver_version,memory.used,memory.free,memory.total --format=csv,noheader,nounits | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($line)) {
      return @{ available = $false; used_mb = 0; free_mb = 0; total_mb = 0; gpu_name = "unavailable"; driver = "unavailable" }
    }
    $parts = $line.Split(",") | ForEach-Object { $_.Trim() }
    return @{
      available = $true
      gpu_name  = $parts[0]
      driver    = $parts[1]
      used_mb   = [int]$parts[2]
      free_mb   = [int]$parts[3]
      total_mb  = [int]$parts[4]
    }
  } catch {
    return @{ available = $false; used_mb = 0; free_mb = 0; total_mb = 0; gpu_name = "error"; driver = "error" }
  }
}

function Get-SystemRamSnapshot {
  try {
    $os = Get-CimInstance Win32_OperatingSystem
    $totalMb = [math]::Round(($os.TotalVisibleMemorySize / 1024.0), 1)
    $freeMb = [math]::Round(($os.FreePhysicalMemory / 1024.0), 1)
    $usedMb = [math]::Round(($totalMb - $freeMb), 1)
    return @{ total_mb = $totalMb; free_mb = $freeMb; used_mb = $usedMb }
  } catch {
    return @{ total_mb = 0; free_mb = 0; used_mb = 0 }
  }
}

function Resolve-ModelCatalog([string]$RootPath, [string]$BaseDirPath) {
  return @{
    "flux2-klein-4b" = @{
      display_name = "FLUX.2 [klein] 4B"
      license      = "Apache 2.0"
      local_dirs   = @(
        (Join-Path $RootPath "FLUX.2-klein-4B"),
        (Join-Path $RootPath "flux2-klein-4b"),
        (Join-Path $BaseDirPath "Models\HuggingFace\FLUX.2-klein-4B")
      )
      kind         = "flux2_klein"
      scenarios    = @("01_t2i_generate", "02_add_hat", "03_remove_object", "04_change_clothing", "05_generative_bg", "06_preserve_identity", "07_strict_masked_edit")
    }
    "qwen-image-edit" = @{
      display_name = "Qwen-Image-Edit (20B Quant/Offload)"
      license      = "Apache 2.0"
      local_dirs   = @(
        (Join-Path $RootPath "Qwen-Image-Edit"),
        (Join-Path $RootPath "Qwen-Image-Edit-2511"),
        (Join-Path $RootPath "Qwen-Image-Edit-2509"),
        (Join-Path $BaseDirPath "Models\HuggingFace\Qwen-Image-Edit")
      )
      kind         = "qwen_image_edit"
      scenarios    = @("01_t2i_generate", "02_add_hat", "03_remove_object", "04_change_clothing", "05_generative_bg", "06_preserve_identity", "07_strict_masked_edit")
    }
    "sdxl-inpaint" = @{
      display_name = "SDXL Inpainting 1.0"
      license      = "CreativeML Open RAIL++-M"
      local_dirs   = @(
        (Join-Path $RootPath "sdxl-inpainting"),
        (Join-Path $RootPath "stable-diffusion-xl-1.0-inpainting-0.1")
      )
      kind         = "sdxl_inpaint"
      scenarios    = @("02_add_hat", "03_remove_object", "04_change_clothing", "05_generative_bg", "07_strict_masked_edit")
    }
    "sd15-inpaint" = @{
      display_name = "Stable Diffusion 1.5 Inpainting"
      license      = "CreativeML Open RAIL-M"
      local_dirs   = @(
        (Join-Path $RootPath "sd15-inpainting"),
        (Join-Path $RootPath "stable-diffusion-inpainting")
      )
      kind         = "sd15_inpaint"
      scenarios    = @("02_add_hat", "03_remove_object", "04_change_clothing", "05_generative_bg", "07_strict_masked_edit")
    }
    "lama" = @{
      display_name = "LaMa (Large Mask Inpainting)"
      license      = "Apache 2.0"
      local_dirs   = @(
        (Join-Path $RootPath "lama"),
        (Join-Path $RootPath "big-lama")
      )
      kind         = "lama"
      scenarios    = @("03_remove_object", "07_strict_masked_edit")
    }
    "sam2" = @{
      display_name = "SAM 2.1 (Interactive Mask Selection)"
      license      = "Apache 2.0"
      local_dirs   = @(
        (Join-Path $RootPath "sam2.1-hiera-tiny"),
        (Join-Path $RootPath "sam2.1-hiera-small"),
        (Join-Path $RootPath "sam2")
      )
      kind         = "sam2"
      scenarios    = @("07_strict_masked_edit")
    }
    "realesrgan" = @{
      display_name = "Real-ESRGAN (x4plus Tile Upscaler)"
      license      = "BSD-3-Clause"
      local_dirs   = @(
        (Join-Path $RootPath "RealESRGAN_x4plus"),
        (Join-Path $RootPath "realesrgan")
      )
      kind         = "realesrgan"
      scenarios    = @("01_t2i_generate")
    }
  }
}

$RunId = Get-Date -Format "yyyyMMdd-HHmmss"
$OutputDir = Join-Path $BenchmarksRoot ("outputs\" + $RunId)
$FixturesDir = Join-Path $BenchmarksRoot "fixtures"
New-Item -ItemType Directory -Force -Path $BenchmarksRoot | Out-Null
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
New-Item -ItemType Directory -Force -Path $FixturesDir | Out-Null

Write-Host "=== LUMINA-IMAGE-AI-01 Benchmark Windows (RunId: $RunId) ===" -ForegroundColor Cyan
Write-Host "Tryb offline: BRAK automatycznego pobierania modeli (HF_HUB_OFFLINE=1, TRANSFORMERS_OFFLINE=1)." -ForegroundColor Gray

# 1. Pre-flight environment check
$vramStart = Get-NvidiaVramSnapshot
$ramStart = Get-SystemRamSnapshot
$pythonExists = Test-Path -LiteralPath $PythonExe

$pythonDiag = @{
  exists          = $pythonExists
  path            = $PythonExe
  python_version  = "unknown"
  torch_version   = "unknown"
  cuda_available  = $false
  diffusers_ver   = "not_installed"
  transformers_ver = "not_installed"
  pillow_ver      = "not_installed"
}

if ($pythonExists) {
  $probeCode = @'
import json, sys
out = {"python_version": sys.version.split()[0], "torch_version": "not_installed", "cuda_available": False, "diffusers_ver": "not_installed", "transformers_ver": "not_installed", "pillow_ver": "not_installed"}
try:
    import torch
    out["torch_version"] = getattr(torch, "__version__", "unknown")
    out["cuda_available"] = bool(torch.cuda.is_available())
except Exception as e:
    out["torch_version"] = "error:" + str(e)
for pkg, key in [("diffusers", "diffusers_ver"), ("transformers", "transformers_ver"), ("PIL", "pillow_ver")]:
    try:
        m = __import__(pkg)
        out[key] = getattr(m, "__version__", "installed")
    except Exception:
        pass
print(json.dumps(out))
'@
  try {
    $probeJson = (& $PythonExe -c $probeCode | Out-String).Trim()
    if (-not [string]::IsNullOrWhiteSpace($probeJson)) {
      $parsed = $probeJson | ConvertFrom-Json
      $pythonDiag.python_version = $parsed.python_version
      $pythonDiag.torch_version = $parsed.torch_version
      $pythonDiag.cuda_available = [bool]$parsed.cuda_available
      $pythonDiag.diffusers_ver = $parsed.diffusers_ver
      $pythonDiag.transformers_ver = $parsed.transformers_ver
      $pythonDiag.pillow_ver = $parsed.pillow_ver
    }
  } catch {
    Write-Host "[WARN] Nie udało się odpytać środowiska Python: $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

$ollamaStatus = "unknown"
$ollamaLoadedModels = @()
if (-not [string]::IsNullOrWhiteSpace($OllamaUrl)) {
  try {
    $psResp = Invoke-RestMethod -Uri "$OllamaUrl/api/ps" -Method GET -TimeoutSec 4 -MaximumRedirection 0
    $ollamaStatus = "alive"
    if ($null -ne $psResp -and $psResp.PSObject.Properties["models"] -and $null -ne $psResp.models) {
      foreach ($m in $psResp.models) {
        if ($m.PSObject.Properties["name"]) {
          $ollamaLoadedModels += [string]$m.name
        }
      }
      if ($UnloadOllamaBeforeBenchmark -and $ollamaLoadedModels.Count -gt 0) {
        foreach ($mName in $ollamaLoadedModels) {
          Write-Host "[INFO] Zwalniam model Ollama przed benchmarkiem: $mName (keep_alive=0)" -ForegroundColor Yellow
          $unloadBody = (@{ model = $mName; keep_alive = 0 } | ConvertTo-Json -Compress)
          Invoke-RestMethod -Uri "$OllamaUrl/api/generate" -Method POST -Body $unloadBody -ContentType "application/json" -TimeoutSec 10 -MaximumRedirection 0 | Out-Null
        }
        Start-Sleep -Seconds 2
        $vramStart = Get-NvidiaVramSnapshot
      }
    }
  } catch {
    $ollamaStatus = "unreachable_or_stopped"
  }
}

$comfyStatus = "not_configured"
if (-not [string]::IsNullOrWhiteSpace($ComfyUiUrl)) {
  try {
    $stats = Invoke-RestMethod -Uri "$ComfyUiUrl/system_stats" -Method GET -TimeoutSec 4 -MaximumRedirection 0
    if ($null -ne $stats) { $comfyStatus = "alive" }
  } catch {
    $comfyStatus = "unreachable"
  }
}

Write-Host ("GPU: {0} | Driver: {1} | VRAM: {2}/{3} MiB użyte (wolne: {4} MiB)" -f $vramStart.gpu_name, $vramStart.driver, $vramStart.used_mb, $vramStart.total_mb, $vramStart.free_mb)
Write-Host ("RAM: {0}/{1} MiB użyte (wolne: {2} MiB)" -f $ramStart.used_mb, $ramStart.total_mb, $ramStart.free_mb)
Write-Host ("Python: {0} | Torch: {1} | CUDA: {2} | Diffusers: {3} | Transformers: {4}" -f $pythonDiag.python_version, $pythonDiag.torch_version, $pythonDiag.cuda_available, $pythonDiag.diffusers_ver, $pythonDiag.transformers_ver)
Write-Host ("Ollama: {0} (załadowane: {1}) | ComfyUI: {2}" -f $ollamaStatus, ($ollamaLoadedModels -join ", "), $comfyStatus)

$Catalog = Resolve-ModelCatalog -RootPath $ModelsRoot -BaseDirPath $BaseDir
$ModelInventory = @()
foreach ($key in $Models) {
  if (-not $Catalog.ContainsKey($key)) {
    $ModelInventory += [PSCustomObject]@{
      model_id     = $key
      display_name = $key
      license      = "unknown"
      present      = $false
      resolved_dir = ""
    }
    continue
  }
  $entry = $Catalog[$key]
  $foundDir = ""
  foreach ($cand in $entry.local_dirs) {
    if (Test-Path -LiteralPath $cand) {
      $hasFiles = (Get-ChildItem -LiteralPath $cand -Force -ErrorAction SilentlyContinue | Select-Object -First 1)
      if ($null -ne $hasFiles) {
        $foundDir = $cand
        break
      }
    }
  }
  $ModelInventory += [PSCustomObject]@{
    model_id     = $key
    display_name = $entry.display_name
    license      = $entry.license
    present      = (-not [string]::IsNullOrWhiteSpace($foundDir))
    resolved_dir = $foundDir
  }
}

Write-Host "`n--- Inwentarz lokalnych modeli (bez pobierania) ---" -ForegroundColor Cyan
foreach ($item in $ModelInventory) {
  $tag = if ($item.present) { "[READY]" } else { "[NOT_INSTALLED]" }
  $color = if ($item.present) { "Green" } else { "DarkYellow" }
  Write-Host ("{0} {1} ({2}) -> {3}" -f $tag, $item.model_id, $item.license, $(if ($item.present) { $item.resolved_dir } else { "brak w $ModelsRoot" })) -ForegroundColor $color
}

$WorkerScriptPath = Join-Path $FixturesDir "lumina_image_bench_worker.py"
$Records = @()

if (-not $PreflightOnly) {
  if (-not $pythonExists) {
    Write-Host "`n[FAIL] Nie znaleziono interpretera Python pod ścieżką: $PythonExe" -ForegroundColor Red
    exit 1
  }

  # Ensure deterministic offline environment
  $env:HF_HUB_OFFLINE = "1"
  $env:TRANSFORMERS_OFFLINE = "1"
  $env:DIFFUSERS_OFFLINE = "1"

  # Write isolated Python benchmark worker (no auto-download: local_files_only=True)
  $WorkerPython = @'
import argparse
import gc
import json
import os
import sys
import time

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["DIFFUSERS_OFFLINE"] = "1"

def ensure_fixtures(fixtures_dir, portrait_arg, ref_arg):
    from PIL import Image, ImageDraw
    os.makedirs(fixtures_dir, exist_ok=True)
    portrait_path = portrait_arg if (portrait_arg and os.path.isfile(portrait_arg)) else os.path.join(fixtures_dir, "synthetic_portrait.png")
    ref_path = ref_arg if (ref_arg and os.path.isfile(ref_arg)) else os.path.join(fixtures_dir, "synthetic_reference.png")

    if not os.path.isfile(portrait_path):
        im = Image.new("RGB", (1024, 1024), (210, 218, 226))
        dr = ImageDraw.Draw(im)
        # Studio backdrop + simple portrait geometry + extra object on left for removal scenario
        dr.rectangle([0, 720, 1024, 1024], fill=(48, 56, 72))
        dr.ellipse([360, 210, 664, 540], fill=(224, 184, 158))  # face
        dr.ellipse([430, 325, 465, 355], fill=(45, 45, 50))
        dr.ellipse([555, 325, 590, 355], fill=(45, 45, 50))
        dr.rectangle([300, 540, 724, 1024], fill=(55, 75, 110))   # jacket
        dr.rectangle([90, 620, 210, 880], fill=(180, 58, 52))     # distractor object to remove
        im.save(portrait_path)

    if not os.path.isfile(ref_path):
        im = Image.new("RGB", (1024, 1024), (195, 200, 210))
        dr = ImageDraw.Draw(im)
        dr.ellipse([360, 200, 664, 530], fill=(224, 184, 158))
        dr.ellipse([430, 315, 465, 345], fill=(45, 45, 50))
        dr.ellipse([555, 315, 590, 345], fill=(45, 45, 50))
        im.save(ref_path)

    masks = {
        "hat": os.path.join(fixtures_dir, "mask_hat.png"),
        "object": os.path.join(fixtures_dir, "mask_object.png"),
        "clothing": os.path.join(fixtures_dir, "mask_clothing.png"),
        "background": os.path.join(fixtures_dir, "mask_background.png"),
        "strict": os.path.join(fixtures_dir, "mask_strict_roi.png"),
    }
    specs = {
        "hat": (330, 90, 694, 260),
        "object": (75, 600, 225, 900),
        "clothing": (290, 540, 734, 1024),
        "strict": (340, 200, 680, 440),
    }
    for k, box in specs.items():
        if not os.path.isfile(masks[k]):
            m = Image.new("L", (1024, 1024), 0)
            ImageDraw.Draw(m).rectangle(box, fill=255)
            m.save(masks[k])
    if not os.path.isfile(masks["background"]):
        m = Image.new("L", (1024, 1024), 255)
        ImageDraw.Draw(m).rectangle([280, 180, 740, 1024], fill=0)
        m.save(masks["background"])

    return portrait_path, ref_path, masks

def get_process_rss_mb():
    try:
        import psutil
        return round(psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024), 1)
    except Exception:
        return -1.0

def compute_outside_mask_drift(orig_img, out_img, mask_img):
    import numpy as np
    o = np.asarray(orig_img.convert("RGB"), dtype=np.int16)
    r = np.asarray(out_img.convert("RGB"), dtype=np.int16)
    m = np.asarray(mask_img.convert("L"), dtype=np.uint8)
    outside = (m == 0)
    if not outside.any():
        return 0.0, 0
    diff = np.abs(r - o)[outside]
    return round(float(diff.mean()), 4), int(diff.max())

def apply_strict_outside_lock(orig_img, out_img, mask_img):
    from PIL import Image
    return Image.composite(out_img.convert("RGB"), orig_img.convert("RGB"), mask_img.convert("L"))

def run_benchmark(args):
    from PIL import Image
    import torch

    t0 = time.perf_counter()
    portrait_path, ref_path, masks = ensure_fixtures(args.fixtures_dir, args.portrait_path, args.ref_portrait_path)

    res_w = args.resolution
    res_h = args.resolution
    orig_img = Image.open(portrait_path).convert("RGB").resize((res_w, res_h))
    ref_img = Image.open(ref_path).convert("RGB").resize((res_w, res_h))

    scenario_prompts = {
        "01_t2i_generate": ("A photorealistic studio portrait of a craftsman in warm Rembrandt lighting, 85mm lens", None, False),
        "02_add_hat": ("Add a classic dark wool fedora hat naturally resting on the head", masks["hat"], True),
        "03_remove_object": ("Remove the red object on the left cleanly and reconstruct the studio backdrop", masks["object"], True),
        "04_change_clothing": ("Replace the jacket with an elegant beige linen blazer, natural folds", masks["clothing"], True),
        "05_generative_bg": ("Replace the background with a sunlit Parisian street at golden hour, soft bokeh", masks["background"], True),
        "06_preserve_identity": ("Place the same person from the reference image in a dark dramatic portrait studio", None, False),
        "07_strict_masked_edit": ("Change only the selected area inside the mask to add stylish tortoise-shell glasses", masks["strict"], True),
    }

    prompt, mask_path, uses_mask = scenario_prompts[args.scenario]
    mask_img = Image.open(mask_path).convert("L").resize((res_w, res_h)) if mask_path else None

    result = {
        "model_id": args.model_id,
        "scenario": args.scenario,
        "resolution": f"{res_w}x{res_h}",
        "status": "ERROR",
        "load_ms": 0,
        "infer_ms": 0,
        "unload_ms": 0,
        "total_ms": 0,
        "process_peak_rss_mb": -1.0,
        "torch_peak_vram_mb": 0.0,
        "outside_mask_raw_mae": None,
        "outside_mask_raw_max_diff": None,
        "outside_mask_locked_max_diff": None,
        "output_image_path": "",
        "error": ""
    }

    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()

    pipe = None
    out_img = None
    try:
        load_start = time.perf_counter()
        dtype = torch.bfloat16 if (torch.cuda.is_available() and torch.cuda.is_bf16_supported()) else torch.float16

        if args.model_kind in ("sdxl_inpaint", "sd15_inpaint"):
            from diffusers import AutoPipelineForInpainting
            pipe = AutoPipelineForInpainting.from_pretrained(
                args.model_dir,
                torch_dtype=dtype,
                local_files_only=True
            )
            if args.sequential_offload:
                pipe.enable_sequential_cpu_offload()
            else:
                pipe.enable_model_cpu_offload()
            result["load_ms"] = round((time.perf_counter() - load_start) * 1000)

            infer_start = time.perf_counter()
            steps = 20 if args.model_kind == "sdxl_inpaint" else 25
            out_img = pipe(
                prompt=prompt,
                image=orig_img,
                mask_image=mask_img if mask_img else Image.new("L", (res_w, res_h), 255),
                width=res_w,
                height=res_h,
                num_inference_steps=steps,
            ).images[0]
            result["infer_ms"] = round((time.perf_counter() - infer_start) * 1000)

        elif args.model_kind == "flux2_klein":
            from diffusers import Flux2KleinPipeline
            pipe = Flux2KleinPipeline.from_pretrained(
                args.model_dir,
                torch_dtype=dtype,
                local_files_only=True
            )
            if args.sequential_offload:
                pipe.enable_sequential_cpu_offload()
            else:
                pipe.enable_model_cpu_offload()
            result["load_ms"] = round((time.perf_counter() - load_start) * 1000)

            infer_start = time.perf_counter()
            call_kwargs = {
                "prompt": prompt,
                "width": res_w,
                "height": res_h,
                "guidance_scale": 1.0,
                "num_inference_steps": 4,
            }
            if args.scenario == "06_preserve_identity":
                call_kwargs["image"] = [orig_img, ref_img]
            elif args.scenario != "01_t2i_generate":
                call_kwargs["image"] = orig_img
            out_img = pipe(**call_kwargs).images[0]
            result["infer_ms"] = round((time.perf_counter() - infer_start) * 1000)

        elif args.model_kind == "qwen_image_edit":
            from diffusers import DiffusionPipeline
            pipe = DiffusionPipeline.from_pretrained(
                args.model_dir,
                torch_dtype=dtype,
                local_files_only=True
            )
            pipe.enable_sequential_cpu_offload()
            result["load_ms"] = round((time.perf_counter() - load_start) * 1000)
            infer_start = time.perf_counter()
            out_img = pipe(
                prompt=prompt,
                image=ref_img if args.scenario == "06_preserve_identity" else orig_img,
                num_inference_steps=20,
            ).images[0]
            result["infer_ms"] = round((time.perf_counter() - infer_start) * 1000)

        elif args.model_kind == "lama":
            from simple_lama_inpainting import SimpleLama
            lama = SimpleLama()
            result["load_ms"] = round((time.perf_counter() - load_start) * 1000)
            infer_start = time.perf_counter()
            out_img = lama(orig_img, mask_img if mask_img else Image.new("L", (res_w, res_h), 255))
            result["infer_ms"] = round((time.perf_counter() - infer_start) * 1000)

        elif args.model_kind == "realesrgan":
            result["status"] = "SKIPPED"
            result["error"] = "Real-ESRGAN benchmark requires local spandrel/realesrgan checkpoint hook; model directory verified."
            print(json.dumps(result))
            return

        elif args.model_kind == "sam2":
            result["status"] = "SKIPPED"
            result["error"] = "SAM 2.1 mask benchmark hook ready; point-prompt test requires sam2 package installed in specialist env."
            print(json.dumps(result))
            return

        if out_img is not None:
            if uses_mask and mask_img is not None:
                raw_mae, raw_max = compute_outside_mask_drift(orig_img, out_img, mask_img)
                result["outside_mask_raw_mae"] = raw_mae
                result["outside_mask_raw_max_diff"] = raw_max
                locked_img = apply_strict_outside_lock(orig_img, out_img, mask_img)
                _, locked_max = compute_outside_mask_drift(orig_img, locked_img, mask_img)
                result["outside_mask_locked_max_diff"] = locked_max
                out_to_save = locked_img if args.scenario == "07_strict_masked_edit" else out_img
            else:
                out_to_save = out_img

            out_name = f"{args.model_id}__{args.scenario}__{res_w}x{res_h}.png"
            out_path = os.path.join(args.output_dir, out_name)
            out_to_save.save(out_path)
            result["output_image_path"] = out_path
            result["status"] = "PASS"

    except RuntimeError as e:
        msg = str(e)
        if "out of memory" in msg.lower():
            result["status"] = "OOM"
        else:
            result["status"] = "ERROR"
        result["error"] = msg[:400]
    except Exception as e:
        result["status"] = "ERROR"
        result["error"] = str(e)[:400]
    finally:
        result["process_peak_rss_mb"] = get_process_rss_mb()
        if torch.cuda.is_available():
            result["torch_peak_vram_mb"] = round(torch.cuda.max_memory_allocated() / (1024 * 1024), 1)
        unload_start = time.perf_counter()
        pipe = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        result["unload_ms"] = round((time.perf_counter() - unload_start) * 1000)
        result["total_ms"] = round((time.perf_counter() - t0) * 1000)

    print(json.dumps(result))

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--model-id", required=True)
    p.add_argument("--model-kind", required=True)
    p.add_argument("--model-dir", required=True)
    p.add_argument("--scenario", required=True)
    p.add_argument("--resolution", type=int, required=True)
    p.add_argument("--fixtures-dir", required=True)
    p.add_argument("--output-dir", required=True)
    p.add_argument("--portrait-path", default="")
    p.add_argument("--ref-portrait-path", default="")
    p.add_argument("--sequential-offload", action="store_true")
    run_benchmark(p.parse_args())
'@
  Set-Content -LiteralPath $WorkerScriptPath -Value $WorkerPython -Encoding UTF8

  foreach ($inv in $ModelInventory) {
    $modelId = $inv.model_id
    $entry = $Catalog[$modelId]
    if (-not $inv.present) {
      foreach ($sc in $Scenarios) {
        if ($entry -and ($entry.scenarios -notcontains $sc)) { continue }
        $Records += [PSCustomObject]@{
          model_id                 = $modelId
          scenario                 = $sc
          resolution               = "n/a"
          status                   = "SKIPPED"
          load_ms                  = 0
          infer_ms                 = 0
          unload_ms                = 0
          total_ms                 = 0
          ram_peak_mb              = 0
          vram_baseline_mb         = $vramStart.used_mb
          vram_peak_mb             = 0
          vram_after_unload_mb     = 0
          vram_leak_mb             = 0
          outside_mask_raw_mae     = $null
          outside_mask_raw_max     = $null
          outside_mask_locked_max  = $null
          output_image_path        = ""
          error                    = "Model nieobecny lokalnie (pominięto bez automatycznego pobierania)."
        }
      }
      continue
    }

    foreach ($sc in $Scenarios) {
      if ($entry.scenarios -notcontains $sc) { continue }
      $hitOom = $false
      foreach ($res in $Resolutions) {
        if ($hitOom) {
          $Records += [PSCustomObject]@{
            model_id                 = $modelId
            scenario                 = $sc
            resolution               = "${res}x${res}"
            status                   = "SKIPPED"
            load_ms                  = 0
            infer_ms                 = 0
            unload_ms                = 0
            total_ms                 = 0
            ram_peak_mb              = 0
            vram_baseline_mb         = 0
            vram_peak_mb             = 0
            vram_after_unload_mb     = 0
            vram_leak_mb             = 0
            outside_mask_raw_mae     = $null
            outside_mask_raw_max     = $null
            outside_mask_locked_max  = $null
            output_image_path        = ""
            error                    = "Pominięto wyższą rozdzielczość po wcześniejszym OOM."
          }
          continue
        }

        Write-Host "`n[RUN] $modelId | $sc | ${res}x${res}" -ForegroundColor Cyan
        $vramBefore = Get-NvidiaVramSnapshot
        $ramBefore = Get-SystemRamSnapshot

        $workerArgs = @(
          $WorkerScriptPath,
          "--model-id", $modelId,
          "--model-kind", $entry.kind,
          "--model-dir", $inv.resolved_dir,
          "--scenario", $sc,
          "--resolution", [string]$res,
          "--fixtures-dir", $FixturesDir,
          "--output-dir", $OutputDir
        )
        if (-not [string]::IsNullOrWhiteSpace($PortraitPath)) {
          $workerArgs += @("--portrait-path", $PortraitPath)
        }
        if (-not [string]::IsNullOrWhiteSpace($ReferencePortraitPath)) {
          $workerArgs += @("--ref-portrait-path", $ReferencePortraitPath)
        }
        if ($UseSequentialCpuOffload) {
          $workerArgs += "--sequential-offload"
        }

        $stdoutFile = Join-Path $FixturesDir "worker_stdout.tmp"
        $stderrFile = Join-Path $FixturesDir "worker_stderr.tmp"
        if (Test-Path $stdoutFile) { Remove-Item -Force $stdoutFile }
        if (Test-Path $stderrFile) { Remove-Item -Force $stderrFile }

        $proc = Start-Process -FilePath $PythonExe -ArgumentList $workerArgs -NoNewWindow -PassThru -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile
        $peakVramMb = $vramBefore.used_mb
        $peakProcessRamMb = 0.0

        while (-not $proc.HasExited) {
          $snap = Get-NvidiaVramSnapshot
          if ($snap.available -and $snap.used_mb -gt $peakVramMb) {
            $peakVramMb = $snap.used_mb
          }
          try {
            $proc.Refresh()
            $wsMb = [math]::Round(($proc.WorkingSet64 / 1MB), 1)
            if ($wsMb -gt $peakProcessRamMb) { $peakProcessRamMb = $wsMb }
          } catch {}
          Start-Sleep -Milliseconds 200
        }

        $proc.WaitForExit()
        Start-Sleep -Milliseconds 400
        $vramAfter = Get-NvidiaVramSnapshot
        $leakMb = [math]::Max(0, ($vramAfter.used_mb - $vramBefore.used_mb))

        $rawOutContent = if (Test-Path $stdoutFile) { Get-Content -LiteralPath $stdoutFile -Raw } else { $null }
        $rawErrContent = if (Test-Path $stderrFile) { Get-Content -LiteralPath $stderrFile -Raw } else { $null }
        $rawOut = if ($null -ne $rawOutContent) { ([string]$rawOutContent).Trim() } else { "" }
        $rawErr = if ($null -ne $rawErrContent) { ([string]$rawErrContent).Trim() } else { "" }

        $parsedRes = $null
        if (-not [string]::IsNullOrWhiteSpace($rawOut)) {
          $lastLine = ($rawOut -split "`r?`n" | Select-Object -Last 1)
          try { $parsedRes = $lastLine | ConvertFrom-Json } catch {}
        }

        if ($null -eq $parsedRes) {
          $Records += [PSCustomObject]@{
            model_id                 = $modelId
            scenario                 = $sc
            resolution               = "${res}x${res}"
            status                   = "ERROR"
            load_ms                  = 0
            infer_ms                 = 0
            unload_ms                = 0
            total_ms                 = 0
            ram_peak_mb              = $peakProcessRamMb
            vram_baseline_mb         = $vramBefore.used_mb
            vram_peak_mb             = $peakVramMb
            vram_after_unload_mb     = $vramAfter.used_mb
            vram_leak_mb             = $leakMb
            outside_mask_raw_mae     = $null
            outside_mask_raw_max     = $null
            outside_mask_locked_max  = $null
            output_image_path        = ""
            error                    = if (-not [string]::IsNullOrWhiteSpace($rawErr)) { $rawErr.Substring(0, [math]::Min(350, $rawErr.Length)) } else { "Brak JSON z procesu roboczego." }
          }
          continue
        }

        $statusStr = [string]$parsedRes.status
        if ($statusStr -eq "OOM") { $hitOom = $true }

        $effectivePeakVram = [math]::Max($peakVramMb, [double]$parsedRes.torch_peak_vram_mb)
        $effectivePeakRam = if ($parsedRes.process_peak_rss_mb -gt 0) { [math]::Max($peakProcessRamMb, [double]$parsedRes.process_peak_rss_mb) } else { $peakProcessRamMb }

        $Records += [PSCustomObject]@{
          model_id                 = $modelId
          scenario                 = $sc
          resolution               = "${res}x${res}"
          status                   = $statusStr
          load_ms                  = [int]$parsedRes.load_ms
          infer_ms                 = [int]$parsedRes.infer_ms
          unload_ms                = [int]$parsedRes.unload_ms
          total_ms                 = [int]$parsedRes.total_ms
          ram_peak_mb              = $effectivePeakRam
          vram_baseline_mb         = $vramBefore.used_mb
          vram_peak_mb             = $effectivePeakVram
          vram_after_unload_mb     = $vramAfter.used_mb
          vram_leak_mb             = $leakMb
          outside_mask_raw_mae     = $parsedRes.outside_mask_raw_mae
          outside_mask_raw_max     = $parsedRes.outside_mask_raw_max_diff
          outside_mask_locked_max  = $parsedRes.outside_mask_locked_max_diff
          output_image_path        = [string]$parsedRes.output_image_path
          error                    = [string]$parsedRes.error
        }

        $color = if ($statusStr -eq "PASS") { "Green" } elseif ($statusStr -eq "SKIPPED") { "DarkYellow" } else { "Red" }
        Write-Host ("   -> {0} | infer={1} ms | peak_vram={2} MiB | peak_ram={3} MiB | leak={4} MiB" -f $statusStr, $parsedRes.infer_ms, $effectivePeakVram, $effectivePeakRam, $leakMb) -ForegroundColor $color
      }
    }
  }
}

# Build and save final JSON + Markdown reports
$ReportJsonPath = Join-Path $BenchmarksRoot ("image-ai-benchmark-" + $RunId + ".json")
$ReportMdPath = Join-Path $BenchmarksRoot ("image-ai-benchmark-" + $RunId + ".md")

$FullReport = [PSCustomObject]@{
  run_id             = $RunId
  timestamp_iso      = (Get-Date).ToString("o")
  preflight_only     = [bool]$PreflightOnly
  hardware           = @{
    gpu   = $vramStart
    ram   = $ramStart
  }
  python_environment = $pythonDiag
  services           = @{
    ollama  = $ollamaStatus
    comfyui = $comfyStatus
  }
  model_inventory    = $ModelInventory
  results            = $Records
}

$FullReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportJsonPath -Encoding UTF8

$mdLines = @()
$mdLines += "# LUMINA-IMAGE-AI-01 — Raport benchmarku Windows ($RunId)"
$mdLines += ""
$mdLines += "- Tryb: **$(if ($PreflightOnly) { 'PREFLIGHT ONLY' } else { 'BENCHMARK RUN' })**"
$mdLines += "- GPU: **$($vramStart.gpu_name)** (Sterownik: $($vramStart.driver), VRAM całkowity: $($vramStart.total_mb) MiB, bazowo użyte: $($vramStart.used_mb) MiB)"
$mdLines += "- RAM: użyte $($ramStart.used_mb) MiB / $($ramStart.total_mb) MiB"
$mdLines += "- Python: $($pythonDiag.python_version) | PyTorch: $($pythonDiag.torch_version) | CUDA: $($pythonDiag.cuda_available) | Diffusers: $($pythonDiag.diffusers_ver)"
$mdLines += ""
$mdLines += "## Inwentarz modeli lokalnych"
$mdLines += "| Model | Licencja | Status | Ścieżka |"
$mdLines += "|---|---|---|---|"
foreach ($item in $ModelInventory) {
  $st = if ($item.present) { "READY" } else { "NOT_INSTALLED" }
  $p = if ($item.present) { $item.resolved_dir } else { "-" }
  $mdLines += "| $($item.model_id) | $($item.license) | $st | $p |"
}
if ($Records.Count -gt 0) {
  $mdLines += ""
  $mdLines += "## Wyniki scenariuszy"
  $mdLines += "| Model | Scenariusz | Rozdzielczość | Status | Inferencja (ms) | Peak VRAM (MiB) | Peak RAM (MiB) | Wyciek VRAM (MiB) | Dryf poza maską (raw / locked) |"
  $mdLines += "|---|---|---|---|---:|---:|---:|---:|---|"
  foreach ($r in $Records) {
    $driftStr = if ($null -ne $r.outside_mask_raw_max) { "$($r.outside_mask_raw_max) / $($r.outside_mask_locked_max)" } else { "-" }
    $mdLines += "| $($r.model_id) | $($r.scenario) | $($r.resolution) | $($r.status) | $($r.infer_ms) | $($r.vram_peak_mb) | $($r.ram_peak_mb) | $($r.vram_leak_mb) | $driftStr |"
  }
}

$mdLines -join "`r`n" | Set-Content -LiteralPath $ReportMdPath -Encoding UTF8

Write-Host "`nZapisano raporty benchmarku:" -ForegroundColor Green
Write-Host " - JSON: $ReportJsonPath"
Write-Host " - MD:   $ReportMdPath"
exit 0
