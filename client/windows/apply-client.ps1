# Runs on a speaker PC, from a release folder made by scripts/deploy-client.ps1.
# Installs the release into the client folder, or restores the files that the
# last install replaced. Must work in Windows PowerShell 5.1.
[CmdletBinding()]
param(
  [string]$Lab = (Join-Path $HOME 'Code\nexus-wasapi-lab'),
  [switch]$Rollback,
  [switch]$NoRestart  # copy files only; for testing against a scratch folder
)
$ErrorActionPreference = 'Stop'
$managed = 'home-v2-adapter.mjs', 'nexus-agent.ps1',
  'nexus-agent-command.ps1', 'play-youtube-stream.ps1', 'start-nexus-adapter.ps1',
  'client.json', 'nexus-live-wasapi.exe', 'installed.json'
$backups = Join-Path $Lab 'nexus-backups'
if (!(Test-Path -LiteralPath $Lab -PathType Container)) { throw "No client folder: $Lab" }

# Releases and backups are flat; only the renderer lives in a subfolder.
function Get-InstallPath([string]$Name) {
  if ($Name -eq 'nexus-live-wasapi.exe') { Join-Path $Lab "bin\$Name" } else { Join-Path $Lab $Name }
}
function Get-Sha([string]$Path) {
  if (Test-Path -LiteralPath $Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower() } else { '' }
}
$agentFile = Join-Path $Lab 'nexus-agent.ps1'
$agentBefore = Get-Sha $agentFile

if ($Rollback) {
  $backup = Get-ChildItem -LiteralPath $backups -Directory -ErrorAction SilentlyContinue |
    Where-Object Name -match '^\d{8}-\d{9}$' | Sort-Object Name | Select-Object -Last 1
  if (!$backup) { throw 'Nothing to roll back' }
  foreach ($name in $managed) {
    $saved = Join-Path $backup.FullName $name
    $target = Get-InstallPath $name
    if (Test-Path -LiteralPath $saved) { Copy-Item -LiteralPath $saved -Destination $target -Force }
    # Older backups lack the renderer. Keep it rather than leave none.
    elseif ($name -ne 'nexus-live-wasapi.exe' -and (Test-Path -LiteralPath $target)) { Remove-Item -LiteralPath $target }
  }
  Rename-Item -LiteralPath $backup.FullName -NewName "$($backup.Name)-restored"
  Write-Host "Restored the files saved at $($backup.Name)"
} else {
  # 1. The whole release must match its recorded hashes before anything changes.
  $hashes = @{}
  foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'FILES.sha256')) {
    $hash, $name = $line -split '  ', 2
    if ((Get-Sha (Join-Path $PSScriptRoot $name)) -ne $hash) { throw "Release file does not match its hash: $name" }
    $hashes[$name] = $hash
  }
  $install = @($managed | Where-Object { $_ -ne 'installed.json' })
  foreach ($name in $install) { if (!$hashes[$name]) { throw "Release lacks $name" } }
  $commit = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'COMMIT') -Raw).Trim()

  # A PC keeps its client ID. This catches a wrong -ClientId or -Target.
  $newId = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'client.json') -Raw | ConvertFrom-Json).clientId
  $launcher = Join-Path $Lab 'start-nexus-adapter.ps1'
  $installedConfig = Join-Path $Lab 'client.json'
  $oldId = $null
  if (Test-Path -LiteralPath $installedConfig) {
    $oldId = (Get-Content -LiteralPath $installedConfig -Raw | ConvertFrom-Json).clientId
  } elseif (Test-Path -LiteralPath $launcher) {
    $match = Select-String -LiteralPath $launcher -Pattern "NEXUS_OBSERVATION_CLIENT_ID='([^']+)'"
    if ($match) { $oldId = $match.Matches[0].Groups[1].Value }
  }
  if ($oldId -and $oldId -cne $newId) { throw "This PC is client $oldId, but the release is for $newId" }

  # 2. Save what is about to be replaced, then copy and verify.
  $saveTo = Join-Path $backups (Get-Date -Format 'yyyyMMdd-HHmmssfff')
  New-Item -ItemType Directory -Path $saveTo -Force | Out-Null
  foreach ($name in $managed) {
    $current = Get-InstallPath $name
    if (Test-Path -LiteralPath $current) { Copy-Item -LiteralPath $current -Destination $saveTo }
  }
  $record = [ordered]@{ commit = $commit; installedAt = (Get-Date -Format o); files = [ordered]@{} }
  foreach ($name in $install) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Get-InstallPath $name) -Force
    if ((Get-Sha (Get-InstallPath $name)) -ne $hashes[$name]) { throw "Copy does not match: $name" }
    $record.files[$name] = $hashes[$name]
  }
  $record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Lab 'installed.json') -Encoding ascii
  Write-Host "Installed $commit as $newId into $Lab (previous files in $saveTo)"
}

if ($NoRestart) { return }
# The agent writes this file about ten times a second while it runs.
function Test-NewAgent([datetime]$Since) {
  try {
    $status = Get-Content -LiteralPath (Join-Path $Lab 'agent\status.json') -Raw | ConvertFrom-Json
    $process = Get-Process -Id $status.agentPid
    return $process.StartTime -ge $Since -and ((Get-Date) - [datetime]$status.updated).TotalSeconds -lt 3
  } catch { return $false }
}
# 3. Restart the adapter. Restart the agent only if its script changed.
$tasks = @('NexusNativeSyncAdapter')
if ((Get-Sha $agentFile) -ne $agentBefore) { $tasks += 'NexusNativeSyncAgent' }
$restartedAt = Get-Date
foreach ($task in $tasks) {
  Stop-ScheduledTask -TaskName $task
  if ($task -eq 'NexusNativeSyncAdapter') {
    # Stopping the task can leave its Node process running. It would keep the
    # port, so the new adapter could not start and the old code would stay live.
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
      Where-Object { $_.CommandLine -like '*start-nexus-adapter.ps1*' -and $_.ProcessId -ne $PID } |
      ForEach-Object { taskkill.exe /T /F /PID $_.ProcessId | Out-Null; Write-Host "Stopped the old adapter launcher $($_.ProcessId)" }
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
      Where-Object CommandLine -like '*home-v2-adapter.mjs*' |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "Stopped the old adapter process $($_.ProcessId)" }
    Start-Sleep -Milliseconds 500
  } else {
    # The same applies to the agent: a second one exits, and then none is left
    # once the old one ends. Its renderer is stopped with it.
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
      Where-Object { $_.CommandLine -like '*nexus-agent.ps1*' -and $_.ProcessId -ne $PID } |
      ForEach-Object { taskkill.exe /T /F /PID $_.ProcessId | Out-Null; Write-Host "Stopped the old agent process $($_.ProcessId)" }
    Start-Sleep -Milliseconds 500
  }
  Start-ScheduledTask -TaskName $task
  Write-Host "Restarted $task"
}
for ($try = 0; $try -lt 20; $try++) {
  Start-Sleep -Seconds 1
  $listener = Get-NetTCPConnection -LocalPort 32129 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener -and (Get-Process -Id $listener.OwningProcess).StartTime -ge $restartedAt) {
    Write-Host 'A new adapter process listens on 32129'
    if ($tasks -notcontains 'NexusNativeSyncAgent') { return }
    # Give a second agent time to fail before trusting the new one.
    Start-Sleep -Seconds 6
    if (!(Test-NewAgent $restartedAt)) { throw 'No new agent is running. Start NexusNativeSyncAgent, or run again with -Rollback.' }
    Write-Host 'A new agent is running'
    return
  }
}
throw 'No new adapter process listens on 32129. To go back, run again with -Rollback.'
