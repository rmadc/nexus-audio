# Builds a release of one Linux service from the current commit, copies it to the
# Linux host and starts it. Only that service of the nexus-audio Compose project
# is touched. The copy on the host is never edited by hand.
# Usage: pwsh scripts/deploy-server.ps1 -Service clock|home|song-store|https -Target <ssh host>
# Roll back: check out an earlier commit and run this script again.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('clock', 'home', 'https', 'song-store', IgnoreCase = $false)][string]$Service,
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'component-version.ps1')
$paths = $Components[$Service]

function Assert-Success([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

# 1. Only committed code is deployed.
$changed = @(git -C $root status --porcelain --untracked-files=no)
$changed += @(git -C $root status --porcelain -- $paths)
if ($changed) { throw "Commit or discard these changes first:`n$(($changed | Sort-Object -Unique) -join "`n")" }
$commit = git -C $root rev-parse HEAD
Assert-Success 'git rev-parse'

# 2. Build the release folder from the commit and record hashes.
$release = Join-Path $root "release/nexus-$Service"
if (Test-Path $release) { Remove-Item -LiteralPath $release -Recurse -Force }
New-Item -ItemType Directory -Path $release -Force | Out-Null
$archive = Join-Path $root "release/nexus-$Service.tar"
git -C $root archive --format=tar --output=$archive $commit -- $paths
Assert-Success 'git archive'
# Under Git Bash, tar is GNU tar. It reads "C:" as a host and "\" as an escape,
# so unpack from inside the folder and name the archive with a relative path.
Push-Location $release
tar -xf (Resolve-Path -Relative $archive).Replace('\', '/')
Pop-Location
Assert-Success 'tar'
Remove-Item -LiteralPath $archive

# The version HOME and the song store report. HOME also gets the latest version
# of every part, and the clock's installed one, which cannot report itself.
if ($Service -in 'home', 'song-store') {
  $stamp = Get-ComponentVersion $root $Service
  if ($Service -eq 'home') {
    $stamp.latest = [ordered]@{}
    foreach ($name in $Components.Keys) { $stamp.latest[$name] = (Get-ComponentVersion $root $name).version }
    $log = ssh -o BatchMode=yes $Target 'cat nexus-audio/deployments.log 2>/dev/null'
    $last = @($log) | ForEach-Object { [regex]::Match($_, '\sclock\s+([0-9a-f]{40})') } | Where-Object Success | Select-Object -Last 1
    if ($last) { $stamp.clock = Get-ComponentVersion $root 'clock' $last.Groups[1].Value }
  }
  [IO.File]::WriteAllText((Join-Path $release "$Service/version.json"), (($stamp | ConvertTo-Json -Depth 4) + "`n"))
}

$hashes = Get-ChildItem $release -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = [IO.Path]::GetRelativePath($release, $_.FullName).Replace('\', '/')
  "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $relative"
}
[IO.File]::WriteAllText((Join-Path $release 'FILES.sha256'), (($hashes -join "`n") + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'COMMIT'), "$commit`n")
Write-Host "Release $commit ($($hashes.Count) files) in $release"

# 3. Copy to a new folder named after the commit, then verify the copy.
$remote = "nexus-audio/releases/$Service/$commit"
ssh -o BatchMode=yes $Target "test ! -e $remote || echo exists" | Tee-Object -Variable existing | Out-Null
Assert-Success 'ssh'
if ($existing -ne 'exists') {
  ssh -o BatchMode=yes $Target "mkdir -p $remote"
  Assert-Success 'Creating the release folder'
  scp -o BatchMode=yes -q -r "$release/." "${Target}:$remote/"
  Assert-Success 'scp'
}
ssh -o BatchMode=yes $Target "cd $remote && sha256sum --quiet -c FILES.sha256 && test `"`$(cat COMMIT)`" = $commit"
Assert-Success 'Hash verification on the host'
Write-Host 'Hashes verified on the host'

# 4. Build. For HOME, give an empty volume the client list from the commit. An
#    existing home-config.json holds dashboard settings and is left alone.
$compose = "NEXUS_COMMIT=$commit docker compose -f $Service/compose.yaml"
# The HTTPS front end runs as the deploying account, with a certificate made once.
if ($Service -eq 'https') {
  $who = -split (ssh -o BatchMode=yes $Target 'id -u; id -g')
  Assert-Success 'Reading the account on the host'
  $compose = "NEXUS_UID=$($who[0]) NEXUS_GID=$($who[1]) $compose"
  $address = (ssh -G $Target | Select-String '^hostname ').Line.Split(' ')[1]
  $certScript = (Get-Content (Join-Path $PSScriptRoot 'https-cert.sh') -Raw).Replace("`r", '') + "`n#"
  $certScript | ssh -o BatchMode=yes $Target "if command -v openssl >/dev/null; then sh -s $address; else nix-shell -p openssl --run 'sh -s $address'; fi"
  Assert-Success 'Making the certificate'
}
ssh -o BatchMode=yes $Target "cd $remote && $compose build $Service"
Assert-Success 'docker compose build'
if ($Service -eq 'home') {
  $seed = 'if test -e /data/home-config.json; then cat >/dev/null; else cat > /data/home-config.json; fi'
  ssh -o BatchMode=yes $Target "cd $remote && $compose run --rm --no-deps -T home sh -c '$seed' < home/home-config.example.json"
  Assert-Success 'Seeding home-config.json'
}

# 5. Start and wait for the healthcheck. Then record the deployment.
if ($Service -eq 'home') {
  ssh -o BatchMode=yes $Target 'if [ "$(docker inspect -f {{.State.Running}} nexus-audio-home-1 2>/dev/null || true)" = true ]; then umask 077; mkdir -p ~/nexus-audio/event-log-backups; curl -fsS http://127.0.0.1:32127/api/log -o ~/nexus-audio/event-log-backups/pre-deploy-$(date +%Y%m%d-%H%M%S%N).json; fi'
  Assert-Success 'Saving HOME event log before restart'
}
ssh -o BatchMode=yes $Target "cd $remote && $compose up -d --no-deps --wait --wait-timeout 120 $Service"
Assert-Success 'docker compose up'
ssh -o BatchMode=yes $Target "echo `"`$(date -Is) $Service $commit`" >> nexus-audio/deployments.log && docker ps --filter label=com.docker.compose.project=nexus-audio --format '{{.Names}} {{.Image}} {{.Status}}'"
Assert-Success 'Recording the deployment'
Write-Host "Deployed $Service $commit to $Target"

# 6. Delete older releases of this service. PowerShell ends piped text with CRLF,
#    so the last line is a comment that takes the carriage return.
$prune = (Get-Content (Join-Path $PSScriptRoot 'prune-releases.sh') -Raw).Replace("`r", '') + "`n#"
$prune | ssh -o BatchMode=yes $Target "sh -s $Service $commit"
if ($LASTEXITCODE -ne 0) { Write-Warning 'The deployment succeeded, but removing old releases failed' }
if ($Service -eq 'home') {
  $pruneEvents = (Get-Content (Join-Path $PSScriptRoot 'prune-home-events.sh') -Raw).Replace("`r", '') + "`n#"
  $pruneEvents | ssh -o BatchMode=yes $Target 'sh -s'
  if ($LASTEXITCODE -ne 0) { Write-Warning 'The deployment succeeded, but removing old event logs failed' }
}
