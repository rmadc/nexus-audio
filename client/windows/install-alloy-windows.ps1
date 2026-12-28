# Installs Alloy on a Windows speaker so it sends the Nexus log files to Loki.
# Run it on that PC, in the folder that holds nexus-files.alloy:
#   pwsh install-alloy-windows.ps1 -LogHost THINKPAD
# Alloy is downloaded from the Grafana release, checked against the SHA-256
# below, and starts at logon like the Nexus adapter. Running it again replaces
# the config and the task. Nothing outside the install folder is changed.
[CmdletBinding()]
param(
  [string]$LokiUrl = 'https://loki.clusterfuck.ra.mad/loki/api/v1/push',
  [Parameter(Mandatory=$true)][string]$LogHost,
  [string]$LogsDir = (Join-Path $HOME 'Code\nexus-wasapi-lab\logs'),
  [string]$Root = (Join-Path $HOME 'alloy')
)
$ErrorActionPreference = 'Stop'
$version = 'v1.22.0'
# From SHA256SUMS in the v1.22.0 release of grafana/alloy.
$sha256 = 'ba0303f8aaa8f7b457015e1454aff509a18358ebe0b583b3b276c5652ca679a7'
$taskName = 'Nexus Alloy'
$config = Join-Path (Split-Path $PSScriptRoot -Parent) 'nexus-files.alloy'
if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw "Missing $config" }
if (!(Test-Path -LiteralPath $LogsDir -PathType Container)) { throw "Logs folder not found: $LogsDir" }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Get-Process -Name alloy -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Root*" } | Stop-Process -Force
}
foreach ($folder in 'bin', 'data', 'logs') { New-Item -ItemType Directory -Path (Join-Path $Root $folder) -Force | Out-Null }

# Download into a new, empty folder, check it, then copy the one file out.
$temp = Join-Path ([IO.Path]::GetTempPath()) ('alloy-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  $zip = Join-Path $temp 'alloy.zip'
  $url = "https://github.com/grafana/alloy/releases/download/$version/alloy-windows-amd64.exe.zip"
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
  $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $sha256) { throw "Checksum mismatch for $url`: $actual" }
  Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $temp 'x')
  Copy-Item -LiteralPath (Join-Path $temp 'x\alloy-windows-amd64.exe') -Destination (Join-Path $Root 'bin\alloy.exe') -Force
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-Item -LiteralPath $config -Destination (Join-Path $Root 'nexus-files.alloy') -Force

# Alloy writes to the Windows Event Log when its output is not a terminal. That
# source must exist, and creating it takes administrator rights once.
if (![Diagnostics.EventLog]::SourceExists('Alloy')) {
  $isAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (!$isAdmin) { throw "The event source 'Alloy' is not registered. Run this script once in an elevated shell." }
  [Diagnostics.EventLog]::CreateEventSource('Alloy', 'Application')
}

# The launcher sets what nexus-files.alloy reads from the environment. The disk
# buffer (wal) is still an experimental Alloy feature.
$logsForAlloy = $LogsDir.Replace('\', '/')
$launcher = @"
`$env:LOKI_URL = '$LokiUrl'
`$env:LOG_HOST = '$LogHost'
`$env:NEXUS_LOGS_DIR = '$logsForAlloy'
`$ErrorActionPreference = 'Continue'
& '$Root\bin\alloy.exe' run --server.http.listen-addr=127.0.0.1:12345 --storage.path='$Root\data' --stability.level=experimental '$Root\nexus-files.alloy' *>> '$Root\logs\alloy.log'
"@
Set-Content -LiteralPath (Join-Path $Root 'start-alloy.ps1') -Value $launcher -Encoding UTF8

$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$action = New-ScheduledTaskAction -Execute 'C:\WINDOWS\System32\conhost.exe' -Argument ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $Root 'start-alloy.ps1') + '"') -WorkingDirectory $Root
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  try { if ((Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:12345/-/ready' -TimeoutSec 2).StatusCode -eq 200) { Write-Host "Alloy $version is running on $env:COMPUTERNAME as $LogHost, sending to $LokiUrl"; return } } catch {}
}
throw "Alloy did not become ready. See $Root\logs\alloy.log"
