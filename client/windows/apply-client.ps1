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
$managed = 'home-v2-adapter.mjs', 'renderer-process.mjs', 'start-nexus-adapter.ps1',
  'client.json', 'yt-dlp.txt', 'nexus-live-wasapi.exe', 'installed.json'
# Files of the earlier PowerShell agent. An install disables its task and leaves
# them in place, so that a rollback has everything it needs.
$agentFiles = 'nexus-agent.ps1', 'nexus-agent-command.ps1', 'play-youtube-stream.ps1'
$agentTask = 'NexusNativeSyncAgent'
$backups = Join-Path $Lab 'nexus-backups'
if (!(Test-Path -LiteralPath $Lab -PathType Container)) { throw "No client folder: $Lab" }

# Releases and backups are flat; only the renderer lives in a subfolder.
function Get-InstallPath([string]$Name) {
  if ($Name -eq 'nexus-live-wasapi.exe') { Join-Path $Lab "bin\$Name" }
  elseif ($Name -eq 'yt-dlp.txt') { Join-Path $Lab "tools\$Name" }
  else { Join-Path $Lab $Name }
}
function Get-Sha([string]$Path) {
  if (Test-Path -LiteralPath $Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower() } else { '' }
}

function Stop-Matching([string]$Image, [string]$Pattern, [string]$What) {
  Get-CimInstance Win32_Process -Filter "Name='$Image'" |
    Where-Object { $_.CommandLine -like $Pattern -and $_.ProcessId -ne $PID } |
    ForEach-Object { taskkill.exe /T /F /PID $_.ProcessId 2>$null | Out-Null; Write-Host "Stopped $What $($_.ProcessId)" }
}
# Nothing may run while files are replaced: a loaded renderer locks its program
# file. Stopping a task can leave its processes running.
function Stop-Client {
  if ($NoRestart) { return }
  Stop-ScheduledTask -TaskName NexusNativeSyncAdapter
  Stop-Matching 'powershell.exe' '*start-nexus-adapter.ps1*' 'the old adapter launcher'
  Stop-Matching 'node.exe' '*home-v2-adapter.mjs*' 'the old adapter'
  # A renderer left behind would keep playing.
  Get-Process nexus-live-wasapi -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 500
}

if ($Rollback) {
  $backup = Get-ChildItem -LiteralPath $backups -Directory -ErrorAction SilentlyContinue |
    Where-Object Name -match '^\d{8}-\d{9}$' | Sort-Object Name | Select-Object -Last 1
  if (!$backup) { throw 'Nothing to roll back' }
  Stop-Client
  foreach ($name in $managed) {
    $saved = Join-Path $backup.FullName $name
    $target = Get-InstallPath $name
    if (Test-Path -LiteralPath $saved) { Copy-Item -LiteralPath $saved -Destination $target -Force }
    # Older backups lack the renderer. Keep it rather than leave none.
    elseif ($name -ne 'nexus-live-wasapi.exe' -and (Test-Path -LiteralPath $target)) { Remove-Item -LiteralPath $target }
  }
  foreach ($name in $agentFiles) {
    $saved = Join-Path $backup.FullName $name
    if (Test-Path -LiteralPath $saved) { Copy-Item -LiteralPath $saved -Destination (Join-Path $Lab $name) -Force }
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
  $install = @($managed | Where-Object { $_ -notin 'installed.json', 'yt-dlp.txt' })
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
  foreach ($name in @($managed) + $agentFiles) {
    $current = Get-InstallPath $name
    if (Test-Path -LiteralPath $current) { Copy-Item -LiteralPath $current -Destination $saveTo }
  }
  Stop-Client
  $record = [ordered]@{ commit = $commit; installedAt = (Get-Date -Format o); files = [ordered]@{} }
  foreach ($name in $install) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Get-InstallPath $name) -Force
    if ((Get-Sha (Get-InstallPath $name)) -ne $hashes[$name]) { throw "Copy does not match: $name" }
    $record.files[$name] = $hashes[$name]
  }
  # yt-dlp is unpacked into its own folder, named by the zip's hash. A release
  # points at its folder with tools\yt-dlp.txt, so a rollback finds the old one.
  if ($hashes['yt-dlp_win.zip']) {
    $folder = "yt-dlp-$($hashes['yt-dlp_win.zip'].Substring(0, 12))"
    $unpacked = Join-Path $Lab "tools\$folder"
    if (!(Test-Path -LiteralPath (Join-Path $unpacked 'yt-dlp.exe'))) {
      New-Item -ItemType Directory -Path $unpacked -Force | Out-Null
      Expand-Archive -LiteralPath (Join-Path $PSScriptRoot 'yt-dlp_win.zip') -DestinationPath $unpacked -Force
    }
    if (!(Test-Path -LiteralPath (Join-Path $unpacked 'yt-dlp.exe'))) { throw 'yt-dlp.exe is missing after unpacking' }
    Set-Content -LiteralPath (Join-Path $Lab 'tools\yt-dlp.txt') -Value $folder -Encoding ascii
    $record.files['yt-dlp_win.zip'] = $hashes['yt-dlp_win.zip']
  }
  $record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Lab 'installed.json') -Encoding ascii
  Write-Host "Installed $commit as $newId into $Lab (previous files in $saveTo)"
}

if ($NoRestart) { return }
# 3. The agent is part of the setup only before the pipe design.
$wantsAgent = !(Test-Path -LiteralPath (Join-Path $Lab 'renderer-process.mjs'))
$task = Get-ScheduledTask -TaskName $agentTask -ErrorAction SilentlyContinue
if ($task -and !$wantsAgent) {
  Stop-ScheduledTask -TaskName $agentTask
  Disable-ScheduledTask -TaskName $agentTask | Out-Null
  Stop-Matching 'powershell.exe' '*nexus-agent.ps1*' 'the old agent'
  Write-Host "Disabled $agentTask"
}
if ($task -and $wantsAgent) {
  Enable-ScheduledTask -TaskName $agentTask | Out-Null
  Start-ScheduledTask -TaskName $agentTask
  Write-Host "Restored $agentTask"
}
# A speaker may be a laptop: by default Windows does not start a task on battery
# and stops it when the charger is unplugged.
$adapterTask = Get-ScheduledTask -TaskName NexusNativeSyncAdapter
if ($adapterTask.Settings.DisallowStartIfOnBatteries -or $adapterTask.Settings.StopIfGoingOnBatteries) {
  $adapterTask.Settings.DisallowStartIfOnBatteries = $false
  $adapterTask.Settings.StopIfGoingOnBatteries = $false
  # Only the settings: passing the whole task fails on its account name.
  Set-ScheduledTask -TaskName NexusNativeSyncAdapter -Settings $adapterTask.Settings | Out-Null
  Write-Host 'Allowed the adapter task to run on battery'
}
$restartedAt = Get-Date
Start-ScheduledTask -TaskName NexusNativeSyncAdapter
# 4. The new adapter must listen and report ready: renderer present, yt-dlp and
# ffmpeg found, and the audio device opens from its desktop session.
$problem = 'No new adapter process listens on 32129'
for ($try = 0; $try -lt 25; $try++) {
  Start-Sleep -Seconds 1
  $listener = Get-NetTCPConnection -LocalPort 32129 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$listener -or (Get-Process -Id $listener.OwningProcess).StartTime -lt $restartedAt) { continue }
  try {
    $health = Invoke-RestMethod http://127.0.0.1:32129/preflight -TimeoutSec 12
    if ($health.readyForIntegration) { Write-Host 'The new adapter is ready'; return }
    $problem = "The new adapter is not ready: $($health.items | ConvertTo-Json -Compress)"
  } catch { $problem = "The new adapter does not answer: $_" }
}
throw "$problem. To go back, run again with -Rollback."
