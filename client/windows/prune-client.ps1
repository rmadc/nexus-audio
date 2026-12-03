# Keep two rollback backups and two copied releases after a successful install.
# Windows PowerShell 5.1. -DryRun prints candidates without removing anything.
param([Parameter(Mandatory=$true)][string]$Lab,[Parameter(Mandatory=$true)][string]$ReleaseRoot,
      [Parameter(Mandatory=$true)][string]$ClientId,[Parameter(Mandatory=$true)][string]$Commit,[switch]$DryRun)
$ErrorActionPreference='Stop'
if($ClientId -notmatch '^[A-Za-z0-9_-]{1,40}$' -or $Commit -notmatch '^[0-9a-f]{40}$'){throw 'Invalid client or commit'}
$installed=Get-Content -LiteralPath (Join-Path $Lab 'installed.json') -Raw | ConvertFrom-Json
$config=Get-Content -LiteralPath (Join-Path $Lab 'client.json') -Raw | ConvertFrom-Json
if($installed.commit -cne $Commit -or $config.clientId -cne $ClientId){throw 'Installed client does not match; nothing removed'}
function Remove-Old([string]$Root,[object[]]$Items){
  if(!(Test-Path -LiteralPath $Root -PathType Container)){return}
  $resolvedRoot=(Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')+'\'
  foreach($item in $Items){
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Refusing linked folder $($item.FullName)"}
    $resolved=(Resolve-Path -LiteralPath $item.FullName).Path
    if(!$resolved.StartsWith($resolvedRoot,[StringComparison]::OrdinalIgnoreCase)){throw "Outside retention folder: $resolved"}
    Write-Host "$(if($DryRun){'Would remove'}else{'Removing'}) $resolved"
    if(!$DryRun){Remove-Item -LiteralPath $resolved -Recurse -Force}
  }
}
$backups=Join-Path $Lab 'nexus-backups'
if(Test-Path -LiteralPath $backups){
  $items=@(Get-ChildItem -LiteralPath $backups -Directory | Where-Object Name -match '^\d{8}-\d{9}$' | Sort-Object Name -Descending)
  Remove-Old $backups @($items | Select-Object -Skip 2)
}
if(Test-Path -LiteralPath $ReleaseRoot){
  $pattern='^[0-9a-f]{40}-'+[regex]::Escape($ClientId)+'$'
  $items=@(Get-ChildItem -LiteralPath $ReleaseRoot -Directory | Where-Object Name -cmatch $pattern | Sort-Object LastWriteTimeUtc -Descending)
  $current=$items | Where-Object Name -ceq "$Commit-$ClientId" | Select-Object -First 1
  if($current){$others=@($items | Where-Object Name -cne $current.Name);Remove-Old $ReleaseRoot @($others | Select-Object -Skip 1)}
  elseif($items.Count){throw 'Current copied release is missing; release cleanup skipped'}
}
