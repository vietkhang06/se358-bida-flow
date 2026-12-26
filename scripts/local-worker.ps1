param(
  [ValidateSet('start', 'run', 'status', 'stop', 'restart')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$varsPath = Join-Path $repoRoot '.dev.vars'
$statePath = Join-Path $repoRoot 'docs/qa/evidence/demo-seed-20261223/disposable-wrangler-state-v4'
$runtimeDir = Join-Path $repoRoot 'docs/qa/evidence/local-worker-runtime'
$artifactRoot = Join-Path $repoRoot 'docs/qa/evidence/sepay-final-acceptance-20261224/latest-build-reconcile'
if ($env:BIDAFLOW_LOCAL_D1_STATE) { $statePath = Join-Path $repoRoot $env:BIDAFLOW_LOCAL_D1_STATE }
if ($env:BIDAFLOW_WORKER_ARTIFACT) { $artifactRoot = Join-Path $repoRoot $env:BIDAFLOW_WORKER_ARTIFACT }
$workerConfig = Join-Path $artifactRoot 'server/wrangler.json'
$pidPath = Join-Path $runtimeDir 'worker.pid'
$stdoutPath = Join-Path $runtimeDir 'worker.stdout.log'
$stderrPath = Join-Path $runtimeDir 'worker.stderr.log'
$port = 5190

function Get-WorkerListener {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Test-OriginalEncryptionConfig {
  if (-not (Test-Path -LiteralPath $varsPath -PathType Leaf)) { throw 'Root .dev.vars is missing.' }
  $values = @{}
  foreach ($line in Get-Content -LiteralPath $varsPath) {
    if ($line -match '^\s*(PAYMENT_SETTINGS_KEY|PAYMENT_SETTINGS_KEY_VERSION)\s*=\s*(.*?)\s*$') {
      $values[$Matches[1]] = $Matches[2]
    }
  }
  if (-not $values.ContainsKey('PAYMENT_SETTINGS_KEY') -or -not $values.ContainsKey('PAYMENT_SETTINGS_KEY_VERSION')) {
    throw 'Required payment encryption settings are missing from root .dev.vars.'
  }
  try { $keyBytes = [Convert]::FromBase64String($values['PAYMENT_SETTINGS_KEY']) }
  catch { throw 'PAYMENT_SETTINGS_KEY is not valid Base64.' }
  if ($keyBytes.Length -ne 32) { throw 'PAYMENT_SETTINGS_KEY must decode to 32 bytes.' }
  if ($values['PAYMENT_SETTINGS_KEY_VERSION'] -notmatch '^[a-zA-Z0-9_-]{1,40}$') {
    throw 'PAYMENT_SETTINGS_KEY_VERSION has an invalid format.'
  }
  $values.Clear()
  $keyBytes = $null
}

function Get-ManagedProcess {
  if (-not (Test-Path -LiteralPath $pidPath)) { return $null }
  $managedPid = 0
  if (-not [int]::TryParse((Get-Content -LiteralPath $pidPath -Raw).Trim(), [ref]$managedPid)) { return $null }
  Get-CimInstance Win32_Process -Filter "ProcessId=$managedPid" -ErrorAction SilentlyContinue
}

function Test-ListenerBelongsTo([int]$rootPid, [int]$listenerPid) {
  $currentPid = $listenerPid
  for ($depth = 0; $depth -lt 6 -and $currentPid -gt 0; $depth++) {
    if ($currentPid -eq $rootPid) { return $true }
    $current = Get-CimInstance Win32_Process -Filter "ProcessId=$currentPid" -ErrorAction SilentlyContinue
    if (-not $current) { return $false }
    $currentPid = [int]$current.ParentProcessId
  }
  return $false
}

function Stop-ManagedWorker {
  $listener = Get-WorkerListener
  $managed = Get-ManagedProcess
  if (-not $managed) {
    if ($listener) { throw "Port $port is owned by an unmanaged process; refusing to stop it." }
    Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
    Write-Output 'Worker is already stopped.'
    return
  }
  $isDedicatedTerminal = $managed.Name -eq 'powershell.exe' -and $managed.CommandLine -match 'local-worker\.ps1.*run'
  $isLegacyManagedLaunch = $managed.Name -eq 'node.exe' -and $managed.CommandLine -match 'wrangler\.js' -and
    $managed.CommandLine -match 'sepay-final-acceptance-20261224.*latest-build.*wrangler\.json' -and $managed.CommandLine -match "--port\s+$port"
  if ((-not $isDedicatedTerminal -and -not $isLegacyManagedLaunch) -or
      -not (Test-ListenerBelongsTo $managed.ProcessId $listener.OwningProcess)) {
    throw 'PID file does not identify the expected BidaFlow Worker; refusing to stop it.'
  }
  taskkill.exe /PID $managed.ProcessId /T /F | Out-Null
  Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
  Write-Output 'Managed BidaFlow Worker stopped.'
}

if ($Action -eq 'status') {
  $listener = Get-WorkerListener
  if (-not $listener) { Write-Output 'STOPPED'; exit 1 }
  $managed = Get-ManagedProcess
  $isDedicatedTerminal = $managed -and $managed.Name -eq 'powershell.exe' -and $managed.CommandLine -match 'local-worker\.ps1.*run'
  $isLegacyManagedLaunch = $managed -and $managed.Name -eq 'node.exe' -and $managed.CommandLine -match 'wrangler\.js' -and
    $managed.CommandLine -match 'sepay-final-acceptance-20261224.*latest-build.*wrangler\.json' -and $managed.CommandLine -match "--port\s+$port"
  $isManaged = ($isDedicatedTerminal -or $isLegacyManagedLaunch) -and (Test-ListenerBelongsTo $managed.ProcessId $listener.OwningProcess)
  Write-Output ("LISTENING pid={0} managed={1}" -f $listener.OwningProcess, [bool]$isManaged)
  exit 0
}

if ($Action -eq 'stop') { Stop-ManagedWorker; exit 0 }
if ($Action -eq 'restart') { Stop-ManagedWorker; $Action = 'start' }

if ($Action -eq 'start') {
  Test-OriginalEncryptionConfig
  if (-not (Test-Path -LiteralPath (Join-Path $statePath 'v3/d1') -PathType Container)) {
    throw 'Expected local D1 v4 persistence directory is missing; refusing to start with another database.'
  }
  if (-not (Test-Path -LiteralPath $workerConfig -PathType Leaf)) {
    throw 'Built Worker artifact is missing. Build it in an isolated workspace before starting.'
  }
  if (Get-WorkerListener) { throw "Port $port is occupied; preserve it and use the existing Worker." }
  $psPath = (Get-Command powershell.exe -ErrorAction Stop).Source
  $runCommand = "& '$($PSCommandPath.Replace("'", "''"))' run"
  $terminal = Start-Process -FilePath $psPath -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $runCommand) `
    -WorkingDirectory $repoRoot -WindowStyle Normal -PassThru
  Write-Output "Opened dedicated PowerShell window (PID $($terminal.Id)); keep it open to keep the Worker running."
  exit 0
}

if ($Action -eq 'run') {
  Test-OriginalEncryptionConfig
  if (-not (Test-Path -LiteralPath (Join-Path $statePath 'v3/d1') -PathType Container)) {
    throw 'Expected local D1 v4 persistence directory is missing; refusing to start with another database.'
  }
  if (-not (Test-Path -LiteralPath $workerConfig -PathType Leaf)) {
    throw 'Built Worker artifact is missing. Build it in an isolated workspace before starting.'
  }
  $listener = Get-WorkerListener
  if ($listener) { throw "Port $port is already occupied by PID $($listener.OwningProcess); preserving it." }
  $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
  $wranglerLogPath = Join-Path $runtimeDir 'wrangler-logs'
  $xdgConfigPath = Join-Path $runtimeDir 'xdg-config'
  New-Item -ItemType Directory -Path $wranglerLogPath, $xdgConfigPath -Force | Out-Null
  $env:WRANGLER_LOG_PATH = $wranglerLogPath
  $env:XDG_CONFIG_HOME = $xdgConfigPath
  $env:WRANGLER_SEND_METRICS = 'false'
  $arguments = @(
    (Join-Path $repoRoot 'node_modules/wrangler/bin/wrangler.js'), 'dev',
    '--config', $workerConfig, '--cwd', $artifactRoot, '--local', '--env-file', $varsPath,
    '--persist-to', $statePath, '--ip', '127.0.0.1', '--port', [string]$port, '--inspector-port', '0'
  )
  Write-Output "Running foreground Worker on 127.0.0.1:$port. Keep this PowerShell window open."
  New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
  Set-Content -LiteralPath $pidPath -Value $PID -NoNewline
  try {
    & $nodePath @arguments 2>&1 | Tee-Object -FilePath $stdoutPath
    exit $LASTEXITCODE
  }
  finally { Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue }
}
