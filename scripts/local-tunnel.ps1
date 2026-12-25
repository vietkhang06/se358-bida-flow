param(
  [ValidateSet('start', 'status', 'stop')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtimeDir = Join-Path $repoRoot 'docs/qa/evidence/local-worker-runtime'
$pidPath = Join-Path $runtimeDir 'tunnel.pid.json'
$stdoutPath = Join-Path $runtimeDir 'tunnel.stdout.log'
$stderrPath = Join-Path $runtimeDir 'tunnel.stderr.log'
$port = 5190

function Get-TunnelProcess {
  if (-not (Test-Path -LiteralPath $pidPath)) { return $null }
  try { $saved = Get-Content -LiteralPath $pidPath -Raw | ConvertFrom-Json } catch { return $null }
  $process = Get-Process -Id ([int]$saved.pid) -ErrorAction SilentlyContinue
  if (-not $process -or $process.ProcessName -ne 'cloudflared') { return $null }
  $savedStartUtc = [DateTimeOffset]::Parse([string]$saved.startTimeUtc).UtcDateTime
  if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $savedStartUtc).TotalSeconds) -gt 3) { return $null }
  return $process
}

if ($Action -eq 'status') {
  $process = Get-TunnelProcess
  if (-not $process) { Write-Output 'STOPPED'; exit 1 }
  $url = $null
  foreach ($path in @($stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      $match = Select-String -Path $path -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -Last 1
      if ($match) { $url = $match.Matches[0].Value; break }
    }
  }
  Write-Output ("RUNNING pid={0} url={1}" -f $process.Id, $(if ($url) { $url } else { 'PENDING' }))
  exit 0
}

if ($Action -eq 'stop') {
  $process = Get-TunnelProcess
  if (-not $process) { Write-Output 'Tunnel is already stopped or ownership is unverified.'; exit 1 }
  Stop-Process -Id $process.Id -Force
  Remove-Item -LiteralPath $pidPath -Force
  Write-Output 'Managed local tunnel stopped.'
  exit 0
}

if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
  throw "BidaFlow Worker is not listening on port $port. Start Worker first."
}
if (Get-TunnelProcess) { Write-Output 'Managed tunnel is already running.'; exit 0 }
$binary = (Get-Command cloudflared.exe -ErrorAction Stop).Source
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
$process = Start-Process -FilePath $binary -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate') `
  -WorkingDirectory $runtimeDir -WindowStyle Hidden -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru
$record = [pscustomobject]@{ pid = $process.Id; startTimeUtc = $process.StartTime.ToUniversalTime().ToString('o') }
$record | ConvertTo-Json | Set-Content -LiteralPath $pidPath -NoNewline
Write-Output "Started managed local tunnel process $($process.Id). URL will appear in local runtime logs."
