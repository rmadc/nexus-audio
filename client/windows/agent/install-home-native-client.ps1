# M43: Run in the target Windows user's interactive desktop session.
# Does not modify HOME / Chromium or install a global Node runtime.
[CmdletBinding()]
param(
 [string]$Lab=(Join-Path $HOME 'Code\nexus-wasapi-lab'),
 [switch]$EnableLanFirewall,
 [switch]$SkipAgentRestart
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$agentTask='NexusNativeSyncAgent'
$adapterTask='NexusNativeSyncAdapter'
$port=32129
$adapter=Join-Path $Lab 'home-v2-adapter.mjs'
$agent=Join-Path $Lab 'nexus-agent.ps1'
$logDir=Join-Path $Lab 'logs'
$nodeCmd=Get-Command node.exe -ErrorAction SilentlyContinue
if(!$nodeCmd){throw 'Node.js is missing. Install LTS via winget install --id OpenJS.NodeJS.LTS --exact, then rerun.'}
$node=($nodeCmd.Source)
$version=& $node --version
if($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)'){throw 'Node.js cannot execute'}
if([int]$Matches[1] -lt 18){throw 'Node.js 18+ required'}
foreach($f in @($adapter,$agent,(Join-Path $Lab 'nexus-agent-command.ps1'),(Join-Path $Lab 'bin\nexus-live-wasapi.exe'),(Join-Path $Lab 'play-youtube-stream.ps1'))){if(!(Test-Path -LiteralPath $f -PathType Leaf)){throw "Missing client component: $f"}}
& $node --check $adapter
if($LASTEXITCODE -ne 0){throw 'Adapter syntax check failed'}
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($EnableLanFirewall){
 $role=New-Object Security.Principal.WindowsPrincipal($identity)
 if(!$role.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Firewall opt-in requires administrator privileges. No tasks changed.'}
}
if($identity.User -ne $null -and $identity.Name -notmatch '\\'){throw 'Unexpected Windows identity'}
# The interactive logon task is deliberate: WASAPI needs the user's audio desktop.
$principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$agentAction=New-ScheduledTaskAction -Execute 'C:\WINDOWS\System32\conhost.exe' -Argument ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+$agent+'" -Lab "'+$Lab+'"') -WorkingDirectory $Lab
# Use a wrapper with absolute Node path. PATH and current folder aren't guaranteed in Task Scheduler.
$launcher=Join-Path $Lab 'start-nexus-adapter.ps1'
if(!(Test-Path -LiteralPath $launcher -PathType Leaf)){throw "Missing adapter launcher: $launcher"}
$adapterAction=New-ScheduledTaskAction -Execute 'C:\WINDOWS\System32\conhost.exe' -Argument ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+$launcher+'" -NodeExe "'+$node+'" -Lab "'+$Lab+'"') -WorkingDirectory $Lab
# Check for unrelated listeners before touching scheduled tasks.
$listener=Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if($listener){
 $owner=Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue
 if(!$owner -or !$owner.CommandLine -or $owner.CommandLine -notlike "*$adapter*"){
  throw "Port $port is owned by an unknown process (PID $($listener.OwningProcess)). Stop it manually; no processes were killed."
 }
}
# Preserve previous task definitions for recovery, rather than modifying unrelated tasks.
$oldXml=@{}
foreach($name in @($agentTask,$adapterTask)){
 $old=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
 if($old){$oldXml[$name]=Export-ScheduledTask -TaskName $name}
}
$created=@()
try {
 if(!$SkipAgentRestart){
  if(Get-ScheduledTask -TaskName $agentTask -ErrorAction SilentlyContinue){Stop-ScheduledTask -TaskName $agentTask -ErrorAction SilentlyContinue}
  Register-ScheduledTask -TaskName $agentTask -Action $agentAction -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  $created+= $agentTask
  Start-ScheduledTask -TaskName $agentTask
 }
 # Existing manually started adapter needs stopping to avoid EADDRINUSE.
 if($listener){
  $p=Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue
  if(!$p -or !$p.CommandLine -or $p.CommandLine -notlike "*$adapter*"){throw 'Listener changed during installation; refusing to terminate it'}
  Stop-Process -Id $listener.OwningProcess -Force -ErrorAction Stop
 }
 if(Get-ScheduledTask -TaskName $adapterTask -ErrorAction SilentlyContinue){Stop-ScheduledTask -TaskName $adapterTask -ErrorAction SilentlyContinue}
 Register-ScheduledTask -TaskName $adapterTask -Action $adapterAction -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
 $created+= $adapterTask
 Start-ScheduledTask -TaskName $adapterTask
 $healthy=$false
 for($i=0;$i -lt 30;$i++){
  Start-Sleep -Milliseconds 500
  try {
   $r=Invoke-RestMethod -Uri "http://127.0.0.1:$port/preflight" -TimeoutSec 2
   if($r.readyForIntegration -and $r.agent.phase -eq 'IDLE'){$healthy=$true;break}
  }catch{}
 }
 if(!$healthy){throw 'Adapter/agent did not reach readyForIntegration. Inspect logs/m43-adapter.log and agent/status.json'}
 if($EnableLanFirewall){
  $admin=New-Object Security.Principal.WindowsPrincipal($identity)
  if(!$admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Firewall opt-in requires an elevated shell. No firewall rule added.'}
  $ruleName='Nexus Native Adapter TCP 32129 (Private LAN)'
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Profile Private -RemoteAddress LocalSubnet | Out-Null
 }
 Write-Host "M43 client ready on $env:COMPUTERNAME, port $port, Node $version" -ForegroundColor Green
 Write-Host 'Agent and adapter scheduled at interactive user logon. Production HOME/Chromium unchanged.'
}catch {
 foreach($name in $created){
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if($oldXml.ContainsKey($name)){Register-ScheduledTask -TaskName $name -Xml $oldXml[$name] -Force | Out-Null;Start-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue}
  else{Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue}
 }
 throw
}
