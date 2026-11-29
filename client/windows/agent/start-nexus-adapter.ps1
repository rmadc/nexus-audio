[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$NodeExe,[string]$Lab=(Join-Path $HOME 'Code\nexus-wasapi-lab'))
$ErrorActionPreference='Stop'
$env:NEXUS_ADAPTER_PORT='32129'
$env:NEXUS_HOME_OBSERVATION_URL='http://192.168.1.81:32127/api/observation'
$env:NEXUS_OBSERVATION_CLIENT_ID='INTEL'
$adapter=Join-Path $Lab 'home-v2-adapter.mjs'
if(!(Test-Path -LiteralPath $NodeExe)){throw "Node runtime not found: $NodeExe"}
if(!(Test-Path -LiteralPath $adapter)){throw "Adapter not found: $adapter"}
$logDir=Join-Path $Lab 'logs';New-Item -ItemType Directory -Path $logDir -Force | Out-Null
# Keep the task running as long as Node runs. No detached processes.
& $NodeExe $adapter 2>&1 | Out-File -FilePath (Join-Path $logDir 'm43-adapter.log') -Append -Encoding utf8
if($LASTEXITCODE -ne 0){throw "Adapter exited with $LASTEXITCODE"}
