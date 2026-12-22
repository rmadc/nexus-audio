# Removes the container of a Linux service that the current commit no longer has,
# and records that commit in deployments.log. Volumes, images, release folders
# and certificates stay, so an earlier commit can deploy the service again.
# Usage: pwsh scripts/retire-service.ps1 -Service <name> -Target <ssh host>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Service,
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

function Assert-Success([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

$changed = @(git -C $root status --porcelain --untracked-files=no)
if ($changed) { throw "Commit or discard these changes first:`n$($changed -join "`n")" }
$commit = git -C $root rev-parse HEAD
Assert-Success 'git rev-parse'
if (git -C $root ls-tree --name-only $commit -- "$Service/compose.yaml") {
  throw "$Service is still part of this commit. Deploy it instead."
}

$container = "nexus-audio-$Service-1"
ssh -o BatchMode=yes $Target "docker rm -f $container && echo `"`$(date -Is) retired-$Service $commit`" >> nexus-audio/deployments.log"
Assert-Success "Retiring $container"
ssh -o BatchMode=yes $Target "docker ps --filter label=com.docker.compose.project=nexus-audio --format '{{.Names}} {{.Image}} {{.Status}}'"
Assert-Success 'Listing the remaining services'
