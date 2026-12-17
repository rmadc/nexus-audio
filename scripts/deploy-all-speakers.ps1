# Installs the current commit's CI build on every speaker at the same time. A
# speaker that fails does not stop the others.
# Usage: pwsh scripts/deploy-all-speakers.ps1 [-Only INTELI7,BEDDY]
# Each speaker's SSH alias is its client ID in lower case; INTELI7 is this PC.
[CmdletBinding()]
param([string[]]$Only)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$clients = (Get-Content (Join-Path $root 'client/client-config.json') -Raw | ConvertFrom-Json).clients
$wanted = @(@($clients.windows) + @($clients.linux) | Where-Object { !$Only -or $_ -in ($Only -split ',') })
$results = $wanted | ForEach-Object -ThrottleLimit 8 -Parallel {
  $id = $_
  $scripts = $using:PSScriptRoot
  $arguments = if ($id -in ($using:clients).linux) { "$scripts/deploy-speaker-linux.ps1", '-ClientId', $id, '-Target', $id.ToLower() }
    elseif ($id -eq $env:COMPUTERNAME) { "$scripts/deploy-speaker-windows.ps1", '-ClientId', $id }
    else { "$scripts/deploy-speaker-windows.ps1", '-ClientId', $id, '-Target', $id.ToLower() }
  $output = pwsh -NoProfile -File @arguments 2>&1 | Out-String
  [pscustomobject]@{ Speaker = $id; Ok = $LASTEXITCODE -eq 0; Output = $output.TrimEnd() }
}
foreach ($result in $results | Where-Object { !$_.Ok }) { Write-Host "== $($result.Speaker) failed"; Write-Host $result.Output }
$results | Sort-Object Speaker | ForEach-Object { Write-Host "$($_.Speaker): $(if ($_.Ok) { 'done' } else { 'FAILED' })" }
if ($results | Where-Object { !$_.Ok }) { exit 1 }
