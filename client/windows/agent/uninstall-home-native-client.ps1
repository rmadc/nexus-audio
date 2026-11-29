# Stops/removes M43 managed tasks only. Keeps native binaries, logs, backups and HOME intact.
$ErrorActionPreference='Stop'
foreach($name in @('NexusNativeSyncAdapter','NexusNativeSyncAgent')){
 $task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
 if($task){Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue;Unregister-ScheduledTask -TaskName $name -Confirm:$false}
}
Write-Host 'Nexus native tasks unregistered; binaries, HOME, logs and backups retained.'
