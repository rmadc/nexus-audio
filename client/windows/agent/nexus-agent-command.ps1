param(
 [Parameter(Mandatory=$true)][ValidateSet('PREPARE','START','PAUSE','STOP','STATUS','GAIN')][string]$Action,
 [string]$Track='DpNa6b61daw', [long]$HomeNs=0,
 [long]$PositionMs=0,
 [int]$Seconds=3600, [double]$Volume=0.05, [double]$Gain=1.0,
 [string]$Lab=(Join-Path $HOME 'Code\nexus-wasapi-lab')
)
$ErrorActionPreference='Stop'
$dir=Join-Path $Lab 'agent'; New-Item -ItemType Directory -Force $dir | Out-Null
$seq=[DateTime]::UtcNow.Ticks
$cmd=[ordered]@{seq=$seq;action=$Action;track=$Track;homeNs=$HomeNs;seconds=$Seconds;volume=$Volume;gain=$Gain;positionMs=$PositionMs}
$temp=Join-Path $dir 'command.pending';$file=Join-Path $dir 'command.json'
$cmd | ConvertTo-Json -Compress | Set-Content -LiteralPath $temp -Encoding ASCII
Move-Item -LiteralPath $temp -Destination $file -Force
Write-Output "SENT seq=$seq action=$Action"
