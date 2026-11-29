# Starts the freeze logger in its own minimised window. Stop it with stop.ps1 (or close the window).
# Uses the same Python as the ears: -Python, then VA_PYTHON, then the app's Settings > Speech input path,
# then sidecar\.venv, then python on PATH. It needs psutil (pip install psutil); NVML is optional.
# -Guard: end the ears when they hold over 8 GB of VRAM (or the card is full), end the app if its main
# process stays pinned for 45 s; see Guard in freezelog.py.
param([string]$Python = '', [double]$Interval = 1.0, [switch]$Guard)

$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$candidates = @($Python, $env:VA_PYTHON)
$data = if ($env:VA_USER_DATA) { $env:VA_USER_DATA } else { Join-Path $env:APPDATA 'Voice Agent' }
$settings = Join-Path $data 'settings.json'
if (Test-Path $settings) {
  try { $candidates += (Get-Content $settings -Raw | ConvertFrom-Json).stt.pythonPath } catch {}
}
$candidates += (Join-Path $repo 'sidecar\.venv\Scripts\python.exe')
$py = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $py) { $py = 'python' }

& $py -c "import psutil" 2>$null
if ($LASTEXITCODE -ne 0) { Write-Error "$py has no psutil: run '$py -m pip install psutil'"; exit 1 }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = Join-Path $repo ".freezelog\$stamp"
Start-Process -WindowStyle Minimized -FilePath $py -ArgumentList (@("`"$(Join-Path $PSScriptRoot 'freezelog.py')`"", '--out', "`"$out`"", '--interval', $Interval) + $(if ($Guard) { @('--guard') } else { @() })) | Out-Null
if ($Guard) { Write-Host "Guard on: ends the ears above 8 GB of VRAM or a full card, ends the app if its main process stays pinned for 45 s." }
Write-Host "Freeze logger running (minimised window), writing $out"
Write-Host "Reproduce the freeze, then run: scripts\freezelog\stop.ps1"
