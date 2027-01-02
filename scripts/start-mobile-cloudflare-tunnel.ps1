[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$DataDir = "",
  [string]$SessionToken = "",
  [string]$OneTimeCode = "",
  [string]$CodeExpiresAt = "",
  [int]$FrontendPort = 5173,
  [int]$BackendPort = 8021,
  [string]$PythonPath = "",
  [string]$NpmPath = "npm",
  [string]$CloudflaredPath = "cloudflared",
  [string]$NodePath = "",
  [string]$LogDir = "",
  [ValidateSet("stable", "dev")]
  [string]$FrontendMode = "stable",
  [int]$TunnelUrlWaitSeconds = 120,
  [switch]$VerifyTunnelUrl,
  [int]$TunnelVerifyAttempts = 12,
  [int]$TunnelVerifyDelaySeconds = 3,
  [switch]$SkipBackend,
  [switch]$SkipFrontend,
  [string]$IssuedAt = "",
  [int]$BackendReadyTimeoutSeconds = 25
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function New-TunnelFailure {
  param(
    [Parameter(Mandatory = $true)][string]$Code,
    [Parameter(Mandatory = $false)][string]$Message = ""
  )
  return [pscustomobject]@{
    TunnelErrorCode = $Code
    TunnelErrorMessage = $Message
  }
}

function Write-StructuredTunnelError {
  param(
    [Parameter(Mandatory = $true)][string]$Code,
    [Parameter(Mandatory = $false)][string]$Message = ""
  )
  $payload = [ordered]@{
    ok = $false
    errorCode = $Code
    message = $Message
  }
  [Console]::Error.WriteLine(($payload | ConvertTo-Json -Compress))
  exit 1
}

function Resolve-TunnelFailure {
  param([object]$ErrorRecord)
  $target = $null
  if ($ErrorRecord -and $ErrorRecord.PSObject.Properties["TargetObject"]) {
    $target = $ErrorRecord.TargetObject
  }
  if ($target -and $target.PSObject.Properties["TunnelErrorCode"]) {
    return @{
      Code = [string]$target.TunnelErrorCode
      Message = [string]$target.TunnelErrorMessage
    }
  }
  $message = if ($ErrorRecord -and $ErrorRecord.Exception -and $ErrorRecord.Exception.Message) {
    [string]$ErrorRecord.Exception.Message
  } else {
    "Cloudflare tunnel startup failed."
  }
  return @{ Code = "TUNNEL_START_FAILED"; Message = $message }
}

function New-EnvMap {
  param([hashtable]$Extra)

  $base = @{}

  # Only set data-dir env vars when caller supplies an explicit DataDir.
  # Empty/null means "use the real default data directory" (no override).
  if (![string]::IsNullOrWhiteSpace($DataDir)) {
    $base["LIFE_INDEX_DATA_DIR"] = $DataDir
    $base["WSLENV"] = "LIFE_INDEX_DATA_DIR"
  }

  foreach ($key in $Extra.Keys) {
    $base[$key] = $Extra[$key]
  }
  return $base
}

function Get-EnvOrDefault {
  param(
    [string]$Name,
    [string]$Default
  )
  $value = [Environment]::GetEnvironmentVariable($Name)
  if ([string]::IsNullOrWhiteSpace($value)) {
    return $Default
  }
  return $value
}

function Resolve-PythonPath {
  param(
    [string]$Requested,
    [string]$Root
  )

  if (![string]::IsNullOrWhiteSpace($Requested)) {
    return $Requested
  }

  if (![string]::IsNullOrWhiteSpace($env:PYTHON)) {
    return $env:PYTHON
  }

  $venvPython = Join-Path $Root ".venv\Scripts\python.exe"
  if (Test-Path -LiteralPath $venvPython) {
    return $venvPython
  }

  return "python"
}

function New-LaunchPlan {
  $backendEnv = New-EnvMap @{
    LIFE_INDEX_PUBLIC_LINK_OPS_DISABLED = "1"
    LIFE_INDEX_REMOTE_AI_DISABLED = "1"
    LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN = $SessionToken
    LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE = $OneTimeCode
    LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT = $CodeExpiresAt
  }
  # Lets the listener reject these credentials after a later revocation.
  if (![string]::IsNullOrWhiteSpace($IssuedAt)) {
    $backendEnv["LIFE_INDEX_PUBLIC_LINK_ISSUED_AT"] = $IssuedAt
  }

  $frontendEnv = @{
    BACKEND_URL = $BackendUrl
    LIFE_INDEX_ALLOW_TRYCLOUDFLARE_HOSTS = "1"
    VITE_LIFE_INDEX_AI_PLUS_GROUNDED_QUERY = "true"
    VITE_LIFE_INDEX_AI_PLUS_SMART_METADATA = "true"
  }

  if ($FrontendMode -eq "stable") {
    $frontendArgs = @(
      "run", "mobile:acceptance", "--",
      "--host", "127.0.0.1",
      "--port", [string]$FrontendPort,
      "--backend", $BackendUrl,
      "--dist", "dist"
    )
    $frontendHmr = $false
  } else {
    $frontendArgs = @("run", "dev", "--", "--host", "127.0.0.1", "--port", [string]$FrontendPort)
    $frontendHmr = $true
  }

  return [ordered]@{
    mode = $(if ($DryRun) { "dry-run" } else { "launch" })
    repoRoot = [string]$RepoRoot
    dataDir = if (![string]::IsNullOrWhiteSpace($DataDir)) { $DataDir } else { $null }
    frontendUrl = $FrontendUrl
    backendUrl = $BackendUrl
    backend = [ordered]@{
      skip = [bool]$SkipBackend
      command = $PythonPath
      args = @("-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", [string]$BackendPort)
      env = $backendEnv
    }
    frontend = [ordered]@{
      skip = [bool]$SkipFrontend
      mode = $FrontendMode
      command = $NpmPath
      args = $frontendArgs
      env = $frontendEnv
      hmr = $frontendHmr
      nodePath = $NodePath
    }
    cloudflared = [ordered]@{
      command = $CloudflaredPath
      args = @("tunnel", "--url", $FrontendUrl)
    }
    tunnelVerification = [ordered]@{
      enabled = [bool]$VerifyTunnelUrl
      status = "not_checked"
      attempts = $TunnelVerifyAttempts
      delaySeconds = $TunnelVerifyDelaySeconds
      lastError = $null
    }
  }
}

function Quote-PowerShellString {
  param([string]$Value)
  return "'" + ($Value -replace "'", "''") + "'"
}

function New-EncodedCommand {
  param(
    [string]$Command,
    [string[]]$Arguments,
    [hashtable]$Environment,
    [string]$StdoutPath,
    [string]$StderrPath,
    [string]$ExtraPathPrefix = ""
  )

  $lines = @(
    "`$ErrorActionPreference = 'Stop'",
    "Set-Location -LiteralPath $(Quote-PowerShellString ([string]$RepoRoot))"
  )

  foreach ($key in $Environment.Keys) {
    $lines += "`$env:$key = $(Quote-PowerShellString ([string]$Environment[$key]))"
  }

  if ($ExtraPathPrefix) {
    $lines += "`$env:PATH = $(Quote-PowerShellString $ExtraPathPrefix) + ';' + `$env:PATH"
  }

  $quotedArgs = ($Arguments | ForEach-Object { Quote-PowerShellString $_ }) -join ", "
  $lines += "`$argsList = @($quotedArgs)"
  $lines += "& $(Quote-PowerShellString $Command) @argsList 1>> $(Quote-PowerShellString $StdoutPath) 2>> $(Quote-PowerShellString $StderrPath)"
  $script = $lines -join "`r`n"
  return [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
}

function Start-LoggedProcess {
  param(
    [string]$Name,
    [string]$Command,
    [string[]]$Arguments,
    [hashtable]$Environment,
    [string]$LogRoot,
    [string]$ExtraPathPrefix = ""
  )

  $stdout = Join-Path $LogRoot "$Name.out.log"
  $stderr = Join-Path $LogRoot "$Name.err.log"
  New-Item -ItemType File -Force -Path $stdout | Out-Null
  New-Item -ItemType File -Force -Path $stderr | Out-Null

  # Real executables (python.exe, cloudflared.exe) launch DIRECTLY: a direct
  # child survives the reaping that kills wrapped powershell.exe children when a
  # controlling agent issues tool calls (the backend/bridge were dying this way).
  # Start-Process has no -Environment parameter, so apply env to the current
  # session and let the child inherit it.
  # Non-exe shims (npm resolves to a .ps1) keep the powershell -EncodedCommand
  # wrapper: their long-lived node grandchild re-parents and survives anyway, and
  # the wrapper runs the VITE-flagged `npm run build` before serving.
  if ($Command -match '\.exe$') {
    foreach ($key in $Environment.Keys) {
      Set-Item -Path ("env:" + $key) -Value ([string]$Environment[$key])
    }
    if ($ExtraPathPrefix) {
      $env:PATH = "$ExtraPathPrefix;" + $env:PATH
    }
    $process = Start-Process `
      -FilePath $Command `
      -ArgumentList $Arguments `
      -RedirectStandardOutput $stdout `
      -RedirectStandardError $stderr `
      -WindowStyle Hidden `
      -PassThru
  } else {
    $encoded = New-EncodedCommand `
      -Command $Command `
      -Arguments $Arguments `
      -Environment $Environment `
      -StdoutPath $stdout `
      -StderrPath $stderr `
      -ExtraPathPrefix $ExtraPathPrefix

    $process = Start-Process `
      -FilePath "powershell.exe" `
      -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $encoded) `
      -WindowStyle Hidden `
      -PassThru
  }

  # Keep the handle so HasExited and ExitCode stay readable.
  $processHandles[$Name] = $process
  $null = $process.Handle

  return [ordered]@{
    name = $Name
    pid = $process.Id
    stdout = $stdout
    stderr = $stderr
  }
}

function Assert-CommandAvailable {
  param(
    [string]$Command,
    [string]$MissingErrorCode = "TUNNEL_COMMAND_MISSING"
  )

  if ($Command -match "[\\/]" -or $Command -match "^[A-Za-z]:") {
    if (!(Test-Path -LiteralPath $Command)) {
      throw (New-TunnelFailure -Code $MissingErrorCode -Message "Required command not found: $Command")
    }
    return
  }

  if (!(Get-Command $Command -ErrorAction SilentlyContinue)) {
    throw (New-TunnelFailure -Code $MissingErrorCode -Message "Required command not found on PATH: $Command")
  }
}

function Resolve-CommandPath {
  param(
    [string]$Command,
    [string]$MissingErrorCode = "TUNNEL_COMMAND_MISSING"
  )

  if ($Command -match "[\\/]" -or $Command -match "^[A-Za-z]:") {
    if (!(Test-Path -LiteralPath $Command)) {
      throw (New-TunnelFailure -Code $MissingErrorCode -Message "Required command not found: $Command")
    }
    return (Resolve-Path -LiteralPath $Command).Path
  }

  $resolved = Get-Command $Command -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$resolved) {
    throw (New-TunnelFailure -Code $MissingErrorCode -Message "Required command not found on PATH: $Command")
  }
  return $resolved.Source
}

function Get-PortListenerDetails {
  param([int]$Port)

  $connections = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
  if ($connections.Count -eq 0) {
    return @()
  }

  $details = @()
  $owners = @($connections | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($ownerProcessId in $owners) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerProcessId" -ErrorAction SilentlyContinue
    $details += [ordered]@{
      pid = [int]$ownerProcessId
      name = $(if ($process) { $process.Name } else { "unknown" })
      commandLine = $(if ($process) { $process.CommandLine } else { "" })
    }
  }
  return $details
}

function Test-LoopbackPortBindable {
  param([int]$Port)

  $listener = $null
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) {
      try { $listener.Stop() } catch {}
    }
  }
}

function Assert-PortAvailable {
  param(
    [int]$Port,
    [string]$Role,
    [bool]$Skip
  )

  if ($Skip) {
    return
  }

  $listeners = @(Get-PortListenerDetails -Port $Port)
  if ($listeners.Count -eq 0 -and (Test-LoopbackPortBindable -Port $Port)) {
    return
  }

  $summary = if ($listeners.Count -gt 0) {
    ($listeners | ForEach-Object {
      "pid=$($_.pid) name=$($_.name) command=$($_.commandLine)"
    }) -join "; "
  } else {
    "port $Port could not be bound on 127.0.0.1 (listener probe unavailable or occupied)"
  }

  $target = $Role.ToLowerInvariant()
  $message = @(
    "$Role port $Port is already in use;"
    "refusing to launch Cloudflare tunnel because it would expose the existing listener instead of the requested $target."
    "Stop the process, choose a different -${Role}Port, or pass -Skip$Role when intentionally reusing an existing $target."
    "Listeners: $summary"
  ) -join " "
  throw (New-TunnelFailure -Code "TUNNEL_PORT_IN_USE" -Message $message)
}

function Stop-StartedProcesses {
  param([object[]]$Processes)

  foreach ($startedProcess in $Processes) {
    $startedPid = [int]$startedProcess.pid
    # Kill the whole process tree first: the launched PowerShell wrapper owns
    # node.exe grandchildren (frontend) that Stop-Process -Id alone would
    # orphan, leaving ports like 15173 occupied after a failed tunnel start.
    try {
      & taskkill /PID $startedPid /T /F 2>$null | Out-Null
    } catch {
      # Best-effort cleanup after failed tunnel startup.
    }
    try {
      $runningProcess = Get-Process -Id $startedPid -ErrorAction SilentlyContinue
      if ($runningProcess) {
        Stop-Process -Id $startedPid -Force -ErrorAction SilentlyContinue
      }
    } catch {
      # Best-effort cleanup after failed tunnel startup.
    }
  }
}

function Test-TunnelUrlReachability {
  param(
    [string]$Url,
    [int]$Attempts,
    [int]$DelaySeconds
  )

  $result = [ordered]@{
    enabled = $true
    status = "unreachable"
    attempts = $Attempts
    delaySeconds = $DelaySeconds
    httpStatus = $null
    bytes = $null
    lastError = $null
  }

  for ($i = 1; $i -le $Attempts; $i++) {
    try {
      $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 20
      $result.status = "reachable"
      $result.httpStatus = [int]$response.StatusCode
      $result.bytes = $response.Content.Length
      $result.lastError = $null
      return $result
    } catch {
      $result.lastError = $_.Exception.Message
      if ($i -lt $Attempts) {
        Start-Sleep -Seconds $DelaySeconds
      }
    }
  }

  return $result
}

function Invoke-LoopbackProbe {
  param([string]$Url)

  # $null means "nothing answered yet". No proxy, no redirects: only the
  # process listening on this loopback port may answer.
  $request = [System.Net.HttpWebRequest]::Create($Url)
  $request.Proxy = $null
  $request.AllowAutoRedirect = $false
  $request.Timeout = 5000
  $request.ReadWriteTimeout = 5000
  $response = $null
  try {
    try {
      $response = $request.GetResponse()
    } catch {
      # 4xx/5xx arrive as a WebException that carries the response.
      $inner = $_.Exception
      while ($inner -and !($inner -is [System.Net.WebException])) {
        $inner = $inner.InnerException
      }
      if ($inner) {
        $response = $inner.Response
      }
    }
    if (!$response) {
      return $null
    }
    $reader = [System.IO.StreamReader]::new($response.GetResponseStream())
    return @{ Status = [int]$response.StatusCode; Body = $reader.ReadToEnd() }
  } catch {
    return $null
  } finally {
    if ($response) {
      $response.Close()
    }
  }
}

function Test-AuthRequiredBody {
  param([string]$Body)
  try {
    return (($Body | ConvertFrom-Json).error.code -eq "PUBLIC_LINK_AUTH_REQUIRED")
  } catch {
    return $false
  }
}

function Assert-AuthenticatedBackend {
  param(
    [string]$Url,
    [object]$Process,
    [int]$TimeoutSeconds,
    [string]$LogRoot
  )

  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  while ($true) {
    if ($Process -and $Process.HasExited) {
      throw (New-TunnelFailure -Code "TUNNEL_START_FAILED" -Message "Backend exited before it was ready. Check logs: $LogRoot")
    }
    $probe = Invoke-LoopbackProbe -Url $Url
    if ($probe) {
      if ($probe.Status -ne 401 -or !(Test-AuthRequiredBody -Body $probe.Body)) {
        throw (New-TunnelFailure -Code "TUNNEL_START_FAILED" -Message "Backend at $Url answered HTTP $($probe.Status) without requiring a public-link session; refusing to open the tunnel.")
      }
      # If our backend died, whatever answered is not the process we started.
      if (!($Process -and $Process.HasExited)) {
        return
      }
      continue
    }
    if ([DateTime]::UtcNow -ge $deadline) {
      throw (New-TunnelFailure -Code "TUNNEL_START_FAILED" -Message "Backend did not become ready within $TimeoutSeconds seconds. Check logs: $LogRoot")
    }
    Start-Sleep -Milliseconds 250
  }
}

$started = @()
$processHandles = @{}
try {
  # Fail closed: an unauthenticated tunnel is never planned or launched.
  if ([string]::IsNullOrWhiteSpace($SessionToken) -or
      [string]::IsNullOrWhiteSpace($OneTimeCode) -or
      [string]::IsNullOrWhiteSpace($CodeExpiresAt)) {
    throw (New-TunnelFailure -Code "TUNNEL_AUTH_INVALID" -Message "Auth fail-closed: -SessionToken, -OneTimeCode and -CodeExpiresAt are all required. Use 'npm run remote-link:start' or the GUI Public Link button, which generate them.")
  }
  if ([string]::IsNullOrWhiteSpace($IssuedAt)) {
    $IssuedAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString()
  }

  $RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
  $FrontendUrl = "http://127.0.0.1:$FrontendPort"
  $BackendUrl = "http://127.0.0.1:$BackendPort"
  $PythonPath = Resolve-PythonPath -Requested $PythonPath -Root $RepoRoot
  $plan = New-LaunchPlan

  if ($DryRun) {
    $plan | ConvertTo-Json -Depth 12
    exit 0
  }

  Assert-CommandAvailable $CloudflaredPath -MissingErrorCode "TUNNEL_CLOUDFLARED_MISSING"
  Assert-CommandAvailable $PythonPath -MissingErrorCode "TUNNEL_COMMAND_MISSING"
  Assert-CommandAvailable $NpmPath -MissingErrorCode "TUNNEL_COMMAND_MISSING"

  $CloudflaredPath = Resolve-CommandPath $CloudflaredPath -MissingErrorCode "TUNNEL_CLOUDFLARED_MISSING"
  $PythonPath = Resolve-CommandPath $PythonPath -MissingErrorCode "TUNNEL_COMMAND_MISSING"
  $NpmPath = Resolve-CommandPath $NpmPath -MissingErrorCode "TUNNEL_COMMAND_MISSING"

  # Only validate DataDir existence when explicitly provided.
  if (![string]::IsNullOrWhiteSpace($DataDir) -and !(Test-Path -LiteralPath $DataDir)) {
    throw (New-TunnelFailure -Code "TUNNEL_DATA_DIR_MISSING" -Message "DataDir does not exist: $DataDir")
  }

  if (!$SkipFrontend -and $NodePath -and !(Test-Path -LiteralPath $NodePath)) {
    throw (New-TunnelFailure -Code "TUNNEL_COMMAND_MISSING" -Message "NodePath does not exist: $NodePath")
  }

  # Both ports are checked before anything starts: a foreign listener on either
  # one would end up behind the public URL.
  if (!$SkipBackend -and !$SkipFrontend -and $FrontendPort -eq $BackendPort) {
    throw (New-TunnelFailure -Code "TUNNEL_PORT_IN_USE" -Message "-FrontendPort and -BackendPort must differ; both are $BackendPort.")
  }
  Assert-PortAvailable -Port $FrontendPort -Role "Frontend" -Skip ([bool]$SkipFrontend)
  Assert-PortAvailable -Port $BackendPort -Role "Backend" -Skip ([bool]$SkipBackend)

  if (!$LogDir) {
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $LogDir = Join-Path ([string]$RepoRoot) ".tmp\mobile-tunnel-logs\$stamp"
  }
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

  if (!$SkipBackend) {
    $started += Start-LoggedProcess -Name "backend" -Command $PythonPath -Arguments $plan.backend.args -Environment $plan.backend.env -LogRoot $LogDir
  }
  if (!$SkipFrontend) {
    $nodePrefix = ""
    if ($NodePath) {
      $nodePrefix = Split-Path -Parent $NodePath
    }
    $started += Start-LoggedProcess -Name "frontend" -Command $NpmPath -Arguments $plan.frontend.args -Environment $plan.frontend.env -LogRoot $LogDir -ExtraPathPrefix $nodePrefix
  }

  # Nothing is exposed until both the backend (when managed/proxied) AND the
  # actual public target ($FrontendUrl) demand a public-link session.
  if (!$SkipBackend -or !$SkipFrontend) {
    Assert-AuthenticatedBackend -Url "$BackendUrl/api/health" -Process $processHandles["backend"] -TimeoutSeconds $BackendReadyTimeoutSeconds -LogRoot $LogDir
  }
  Assert-AuthenticatedBackend -Url "$FrontendUrl/api/health" -Process $processHandles["frontend"] -TimeoutSeconds $BackendReadyTimeoutSeconds -LogRoot $LogDir

  $cloudflared = Start-LoggedProcess -Name "cloudflared" -Command $CloudflaredPath -Arguments $plan.cloudflared.args -Environment @{} -LogRoot $LogDir
  $started += $cloudflared

  $combinedLog = $cloudflared.stdout
  $tunnelUrl = $null
  $cloudflaredExitedEarly = $false
  for ($i = 0; $i -lt $TunnelUrlWaitSeconds; $i++) {
    Start-Sleep -Seconds 1
    $content = ""
    if (Test-Path -LiteralPath $combinedLog) {
      $content += Get-Content -LiteralPath $combinedLog -Raw -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $cloudflared.stderr) {
      $content += "`n" + (Get-Content -LiteralPath $cloudflared.stderr -Raw -ErrorAction SilentlyContinue)
    }
    $match = [regex]::Match($content, "https://[a-zA-Z0-9-]+\.trycloudflare\.com")
    if ($match.Success) {
      $tunnelUrl = $match.Value
      break
    }

    $cloudflaredProcess = Get-Process -Id ([int]$cloudflared.pid) -ErrorAction SilentlyContinue
    if (!$cloudflaredProcess) {
      $cloudflaredExitedEarly = $true
      break
    }
  }

  if (!$tunnelUrl) {
    Stop-StartedProcesses -Processes $started
    $started = @()
    if ($cloudflaredExitedEarly) {
      throw (New-TunnelFailure -Code "TUNNEL_CLOUDFLARED_EXITED" -Message "cloudflared exited before emitting a URL. Check logs: $LogDir")
    }
    throw (New-TunnelFailure -Code "TUNNEL_URL_TIMEOUT" -Message "Cloudflare Quick Tunnel URL was not found within $TunnelUrlWaitSeconds seconds. Check logs: $LogDir")
  }
  Write-Verbose "Mobile Cloudflare Quick Tunnel ready: $tunnelUrl"

  $tunnelVerification = [ordered]@{
    enabled = [bool]$VerifyTunnelUrl
    status = "not_checked"
    attempts = $TunnelVerifyAttempts
    delaySeconds = $TunnelVerifyDelaySeconds
    lastError = $null
  }

  if ($VerifyTunnelUrl -and $tunnelUrl) {
    $tunnelVerification = Test-TunnelUrlReachability `
      -Url $tunnelUrl `
      -Attempts $TunnelVerifyAttempts `
      -DelaySeconds $TunnelVerifyDelaySeconds
  }

  if ($processHandles["backend"] -and $processHandles["backend"].HasExited) {
    throw (New-TunnelFailure -Code "TUNNEL_START_FAILED" -Message "Backend exited while the tunnel was starting. Check logs: $LogDir")
  }

  [ordered]@{
    frontendUrl = $FrontendUrl
    backendUrl = $BackendUrl
    tunnelUrl = $tunnelUrl
    cloudflaredExitedEarly = $cloudflaredExitedEarly
    tunnelVerification = $tunnelVerification
    logDir = $LogDir
    processes = $started
  } | ConvertTo-Json -Depth 8
} catch {
  $caughtError = $_
  try {
    if ($started.Count -gt 0) {
      Stop-StartedProcesses -Processes $started
    }
  } catch {
    # Best-effort cleanup after failed tunnel startup.
  }
  $failure = Resolve-TunnelFailure -ErrorRecord $caughtError
  Write-StructuredTunnelError -Code $failure.Code -Message $failure.Message
}
