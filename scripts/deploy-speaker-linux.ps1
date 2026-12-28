# Builds a Linux speaker release from the current commit, copies it to one
# machine and installs it there. The installed files are never edited by hand.
# The renderer and runtime are the ones CI built from the same commit
# (get-build.ps1); nothing is compiled here or on the speaker. The Windows
# counterpart is deploy-speaker-windows.ps1.
# Usage: pwsh scripts/deploy-speaker-linux.ps1 -ClientId RAPTOP -Target raptop
# Roll back the last install: add -Rollback.
# A NixOS speaker needs sudo without a password, to import what CI built.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]{1,40}$')][string]$ClientId,
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target,
  [switch]$Rollback
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'component-version.ps1')
. (Join-Path $PSScriptRoot 'get-build.ps1')
$paths = $Components['client-linux']

function Assert-Success([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

# 1. Only committed code is deployed.
$changed = @(git -C $root status --porcelain --untracked-files=no)
$changed += @(git -C $root status --porcelain -- $paths)
if ($changed) { throw "Commit or discard these changes first:`n$(($changed | Sort-Object -Unique) -join "`n")" }
$commit = git -C $root rev-parse HEAD
Assert-Success 'git rev-parse'

# 2. Build the release folder from the commit, add this client's configuration
#    and record hashes.
$release = Join-Path $root "release/nexus-client-$ClientId"
$source = Join-Path $root "release/nexus-client-$ClientId.source"
$archive = Join-Path $root "release/nexus-client-$ClientId.tar"
foreach ($old in $release, $source) { if (Test-Path $old) { Remove-Item -LiteralPath $old -Recurse -Force } }
New-Item -ItemType Directory -Path $release, $source -Force | Out-Null
git -C $root archive --format=tar --output=$archive $commit -- $paths
Assert-Success 'git archive'
# Under Git Bash, tar is GNU tar. It reads "C:" as a host and "\" as an escape,
# so unpack from inside the folder and name the archive with a relative path.
Push-Location $source
tar -xf (Resolve-Path -Relative $archive).Replace('\', '/')
Pop-Location
Assert-Success 'tar'
$config = Get-Content (Join-Path $source 'client/client-config.json') -Raw | ConvertFrom-Json
if ($ClientId -cnotin $config.clients.linux) { throw "Unknown Linux client ID. Known: $($config.clients.linux -join ', ')" }
Get-ChildItem (Join-Path $source 'client/linux'), (Join-Path $source 'client/adapter') -File |
  Copy-Item -Destination $release
Copy-Item -LiteralPath (Join-Path $source 'client/nexus-files.alloy') -Destination $release
Remove-Item -LiteralPath $archive, $source -Recurse -Force

# The pinned yt-dlp, from its official release: the platform-independent file,
# run with the runtime's Python. Its checksum is committed.
$pin = $config.ytDlp.linux
$cached = Join-Path $root "release/cache/yt-dlp-linux-$($pin.version)"
if (!(Test-Path -LiteralPath $cached)) {
  New-Item -ItemType Directory -Path (Split-Path $cached) -Force | Out-Null
  # Downloaded aside: deploys run side by side and share this cache.
  Invoke-WebRequest "https://github.com/yt-dlp/yt-dlp/releases/download/$($pin.version)/yt-dlp" -OutFile "$cached.$PID"
  Move-Item -LiteralPath "$cached.$PID" -Destination $cached -Force
}
if ((Get-FileHash -LiteralPath $cached -Algorithm SHA256).Hash.ToLower() -ne $pin.sha256) {
  Remove-Item -LiteralPath $cached
  throw "yt-dlp $($pin.version) does not match its committed checksum"
}
Copy-Item -LiteralPath $cached -Destination (Join-Path $release 'yt-dlp')

# The service decides which user's folder is installed, whatever user the SSH
# alias logs in as.
$user = ssh -o BatchMode=yes $Target 'systemctl show --property=User --value nexus-adapter'
Assert-Success 'Reading the service user'
$as = @(if ($user) { '-o', "User=$($user.Trim())" })
$nix = (ssh -o BatchMode=yes @as $Target 'command -v nix-store >/dev/null && echo yes || echo no') -eq 'yes'
Assert-Success 'Checking for Nix'
if (!$Rollback) {
  $arch = (ssh -o BatchMode=yes $Target 'uname -m').Trim()
  Assert-Success 'Reading target architecture'
  $artifact = if ($nix -and $arch -in 'x86_64', 'aarch64') { "nexus-nixos-$arch" }
    elseif (!$nix -and $arch -eq 'armv7l') { 'nexus-debian-armhf' }
    else { throw "CI builds nothing for this speaker: $arch, Nix $nix" }
  Get-Build $root $commit $artifact $release
}

$client = [ordered]@{ clientId = $ClientId; homeUrl = $config.homeUrl; clockHost = $config.clockHost; storeUrl = $config.storeUrl }
[IO.File]::WriteAllText((Join-Path $release 'client.json'), (($client | ConvertTo-Json) + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'version.json'), ((Get-ComponentVersion $root 'client-linux' $commit | ConvertTo-Json) + "`n"))
$hashes = Get-ChildItem $release -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = [IO.Path]::GetRelativePath($release, $_.FullName).Replace('\', '/')
  "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $relative"
}
[IO.File]::WriteAllText((Join-Path $release 'FILES.sha256'), (($hashes -join "`n") + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'COMMIT'), "$commit`n")
Write-Host "Release $commit for $ClientId ($($hashes.Count) files) in $release"

# 3. Copy to a new folder on the machine and install there. apply-client.sh
#    verifies the hashes before it changes anything.
$remote = "nexus-audio/client-releases/$commit-$ClientId"
ssh -o BatchMode=yes @as $Target "rm -rf $remote && mkdir -p $remote"
Assert-Success 'Creating the release folder'
scp -o BatchMode=yes @as -q -r "$release/." "${Target}:$remote/"
Assert-Success 'scp'
if ($nix -and !$Rollback) {
  # The public cache supplies the rest; then sudo imports CI's two paths, which
  # carry no signature.
  $folder = ssh -o BatchMode=yes @as $Target "cd $remote && sha256sum --quiet -c FILES.sha256 && pwd"
  Assert-Success 'Checking the copied release'
  ssh -o BatchMode=yes @as $Target "xargs nix-store --realise < $folder/runtime.requires >/dev/null && sudo -n nix-store --import < $folder/runtime.nar >/dev/null"
  Assert-Success 'Importing the runtime'
}
$switches = if ($Rollback) { '--rollback' } else { '' }
$installer = if ($nix) { 'apply-client.sh' } else { 'apply-client-debian.sh' }
ssh -o BatchMode=yes @as $Target "sh $remote/$installer $switches"
Assert-Success 'Installing'
if (!$Rollback) { ssh -o BatchMode=yes @as $Target "sh $remote/prune-client.sh nexus-client nexus-audio/client-releases $ClientId $commit"; Assert-Success 'Pruning old client releases' }
Write-Host "Done: $ClientId $(if ($Rollback) { 'rolled back' } else { "at $commit" })"
