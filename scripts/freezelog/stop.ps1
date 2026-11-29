# Stops the freeze logger started by start.ps1 and writes the analysis (report.md in the run folder).
param([string]$Python = '')

$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$latest = Join-Path $repo '.freezelog\latest.txt'
if (-not (Test-Path $latest)) { Write-Error 'No freeze-logger run found (.freezelog\latest.txt).'; exit 1 }
$run = (Get-Content $latest -Raw).Trim()
New-Item -ItemType File -Force (Join-Path $run 'STOP') | Out-Null
# the logger checks for STOP once a second and writes its cost into meta.json as it exits
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline -and -not ((Get-Content (Join-Path $run 'meta.json') -Raw) -match '"end"')) { Start-Sleep -Milliseconds 300 }

$candidates = @($Python, $env:VA_PYTHON)
$data = if ($env:VA_USER_DATA) { $env:VA_USER_DATA } else { Join-Path $env:APPDATA 'Voice Agent' }
$settings = Join-Path $data 'settings.json'
if (Test-Path $settings) { try { $candidates += (Get-Content $settings -Raw | ConvertFrom-Json).stt.pythonPath } catch {} }
$candidates += (Join-Path $repo 'sidecar\.venv\Scripts\python.exe')
$py = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $py) { $py = 'python' }
& $py (Join-Path $PSScriptRoot 'analyze.py') $run
