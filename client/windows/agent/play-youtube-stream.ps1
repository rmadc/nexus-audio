param(
  [Parameter(Mandatory=$true)][string]$Track,
  [long]$StartId = -1,
  [int]$Seconds = 300,
  [double]$Volume = 0.05,
  [string]$StartFile = '',
  [string]$ReadyFile = '',
  [string]$GainFile = '',
  [long]$PositionMs = 0
)
$ErrorActionPreference='Stop'
$Lab=Join-Path $HOME 'Code\nexus-wasapi-lab'
$Exe=Join-Path $Lab 'bin\nexus-live-wasapi.exe'
if (!(Test-Path $Exe)) { throw "Missing $Exe" }
$ClockHost=(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'client.json') -Raw | ConvertFrom-Json).clockHost
if (!$ClockHost) { throw 'client.json lacks clockHost' }
if ($Track -notmatch '^[A-Za-z0-9_-]{11}$') { throw 'Track must be an eleven-character YouTube ID' }
New-Item -ItemType Directory -Force "$Lab\logs" | Out-Null
$argsList=@('--host',$ClockHost,'--seconds',[string]$Seconds,'--stream-track',$Track,'--volume',([string]$Volume), '--experimental-scheduler','--log',"$Lab\logs\m28-stream-$env:COMPUTERNAME.log")
if ($PositionMs -gt 0) { $argsList+=@('--start-position-ms',[string]$PositionMs) }
if ($GainFile) { $argsList+=@('--gain-file',$GainFile) }
if ($StartFile) {
 if (!$ReadyFile) { throw 'ReadyFile required with StartFile' }
 $argsList+=@('--start-file',$StartFile,'--ready-file',$ReadyFile)
} else {
 if ($StartId -lt 0) {throw 'StartId required without StartFile'}
 $argsList+=@('--song-start-id',[string]$StartId)
}
& $Exe @argsList
# A STOP kills this script too, so a line here means the renderer ended by itself.
# The exit code also covers a crash that left no message of its own.
$code=$LASTEXITCODE
Add-Content -LiteralPath "$Lab\logs\renderer-errors.log" -Encoding ascii -Value "$(Get-Date -Format s) renderer ended by itself, exit code $code"
if ($code -ne 0) {throw "Nexus player exit=$code"}
