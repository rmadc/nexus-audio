[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodeExe,[string]$Lab=(Join-Path $HOME 'Code\nexus-wasapi-lab'))
$ErrorActionPreference='Stop'
$env:NEXUS_ADAPTER_PORT='32129'
$env:NEXUS_PERSISTENT_RENDERER='1'
# client.json is written by scripts/deploy-speaker-windows.ps1.
$client=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'client.json') -Raw | ConvertFrom-Json
if(!$client.homeUrl -or !$client.clientId){throw 'client.json lacks homeUrl or clientId'}
$env:NEXUS_HOME_OBSERVATION_URL="$($client.homeUrl)/api/observation"
$env:NEXUS_OBSERVATION_CLIENT_ID=$client.clientId
$adapter=Join-Path $Lab 'home-v2-adapter.mjs'
if(!(Test-Path -LiteralPath $NodeExe)){throw "Node runtime not found: $NodeExe"}
if(!(Test-Path -LiteralPath $adapter)){throw "Adapter not found: $adapter"}
$logDir=Join-Path $Lab 'logs';New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$log=Join-Path $logDir 'adapter.log'
# Lines are stamped in UTC. The adapter stamps its own lines, so only the
# others (the launcher's, and Node's own error output) get one here. The log
# keeps one older file, adapter.1.log, once it passes 5 MB.
function Write-Line([string]$Text){
  if((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 5MB){Move-Item -LiteralPath $log -Destination (Join-Path $logDir 'adapter.1.log') -Force}
  if($Text -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z '){$Text="$([DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) $Text"}
  $Text | Out-File -FilePath $log -Append -Encoding utf8
}
# Node's error output is only to be logged. With 'Stop', Windows PowerShell ends
# this script, and Node with it, at the first line on standard error, and that
# line never reaches the log. This killed the adapter on any logged warning.
$ErrorActionPreference='Continue'
# An exit is a fault: it is logged with its code and reported to HOME. The
# restart only brings the speaker back while the cause is looked at.
$delay=1
while($true){
  Write-Line 'launcher: starting the adapter'
  $started=Get-Date
  & $NodeExe --trace-uncaught --trace-exit $adapter 2>&1 | ForEach-Object { Write-Line "$_" }
  $code=$LASTEXITCODE;$ran=[int]((Get-Date)-$started).TotalSeconds
  Write-Line "launcher: ADAPTER EXITED code=$code after $ran s"
  $env:NEXUS_LAST_EXIT="$([DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')) exit code $code after $ran s"
  # Wait longer while it keeps failing at once.
  $delay=if($ran -ge 60){2}else{[Math]::Min($delay*2,60)}
  Start-Sleep -Seconds $delay
}
