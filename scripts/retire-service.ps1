# Removes a Linux service that the current commit no longer has: its container,
# images, release folders and its folder under ~/nexus-audio (certificates and
# keys). Records that commit in deployments.log. Volumes stay. An earlier commit
# can deploy the service again, with new certificates.
# Usage: pwsh scripts/retire-service.ps1 -Service <name> -Target <ssh host>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string]$Service,
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if ($Service -in 'releases', 'event-log-backups') { throw "$Service is not a service" }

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

$remove = @(
  'set -e'
  'cd "$HOME/nexus-audio"'
  "docker rm -f nexus-audio-$Service-1 >/dev/null 2>&1 || true"
  "docker images nexus-$Service --format '{{.Repository}}:{{.Tag}}' | xargs -r docker rmi"
  "rm -rf -- releases/$Service $Service"
  "echo `"`$(date -Is) retired-$Service $commit`" >> deployments.log"
) -join "`n"
# PowerShell ends piped text with CRLF, so the last line is a comment.
"$remove`n#" | ssh -o BatchMode=yes $Target 'sh -s'
Assert-Success "Retiring $Service"
ssh -o BatchMode=yes $Target "docker ps --filter label=com.docker.compose.project=nexus-audio --format '{{.Names}} {{.Image}} {{.Status}}'"
Assert-Success 'Listing the remaining services'
