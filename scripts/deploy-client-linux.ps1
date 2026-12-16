# Builds a Linux speaker release from the current commit, copies it to one
# machine and installs it there. The installed files are never edited by hand.
# The renderer is built on that machine with Nix, from the release's source. The
# Windows counterpart is deploy-client.ps1.
# Usage: pwsh scripts/deploy-client-linux.ps1 -ClientId RAPTOP -Target raptop
# Roll back the last install: add -Rollback.
# ARM targets build on octoprint by default. Override with -ArmBuilder or use
# -BuildLocally. Both machines need matching nixpkgs and root SSH access.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]{1,40}$')][string]$ClientId,
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target,
  [switch]$Rollback,
  [switch]$SkipTests,
  [ValidateRange(1, 256)][int]$MaxJobs,
  [ValidateRange(1, 256)][int]$BuildCores,
  [ValidatePattern('^/nix/store/[a-z0-9]{32}-nexus-client-runtime$')][string]$Runtime,
  [ValidatePattern('^[\w.@-]+$')][string]$ArmBuilder = 'octoprint',
  [switch]$BuildLocally
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'component-version.ps1')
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
$source = Join-Path $root 'release/nexus-client-source'
$archive = Join-Path $root 'release/nexus-client.tar'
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
Copy-Item (Join-Path $source 'client/renderer') $release -Recurse
Remove-Item -LiteralPath $archive, $source -Recurse -Force

# The pinned yt-dlp, from its official release: the platform-independent file,
# run with the runtime's Python. Its checksum is committed.
$pin = $config.ytDlp.linux
$cached = Join-Path $root "release/cache/yt-dlp-linux-$($pin.version)"
if (!(Test-Path -LiteralPath $cached)) {
  New-Item -ItemType Directory -Path (Split-Path $cached) -Force | Out-Null
  Invoke-WebRequest "https://github.com/yt-dlp/yt-dlp/releases/download/$($pin.version)/yt-dlp" -OutFile $cached
}
if ((Get-FileHash -LiteralPath $cached -Algorithm SHA256).Hash.ToLower() -ne $pin.sha256) {
  Remove-Item -LiteralPath $cached
  throw "yt-dlp $($pin.version) does not match its committed checksum"
}
Copy-Item -LiteralPath $cached -Destination (Join-Path $release 'yt-dlp')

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

# Build ARM releases on Octopi by default; the target never evaluates the build.
# Both hosts must use the same nixpkgs source. Nix store export/import is a
# native byte stream (PowerShell 7.4+), and each side needs root SSH access.
if (!$Rollback -and !$Runtime -and !$BuildLocally) {
  $arch = (ssh -o BatchMode=yes $Target 'uname -m').Trim()
  Assert-Success 'Reading target architecture'
  if ($arch -eq 'aarch64') {
    if ($PSVersionTable.PSVersion -lt [version]'7.4') { throw 'ARM builder transfers require PowerShell 7.4 or newer' }
    $targetPkgs = (ssh -o BatchMode=yes $Target 'nix-instantiate --find-file nixpkgs').Trim()
    Assert-Success 'Reading target nixpkgs'
    $builderPkgs = (ssh -o BatchMode=yes $ArmBuilder 'nix-instantiate --find-file nixpkgs').Trim()
    Assert-Success 'Reading builder nixpkgs'
    if ($targetPkgs -ne $builderPkgs) { throw "Nixpkgs differs: target $targetPkgs; builder $builderPkgs" }
    $buildDir = "nexus-audio/client-builds/$commit-$ClientId"
    ssh -o BatchMode=yes $ArmBuilder "mkdir -p $buildDir"
    Assert-Success 'Creating builder release folder'
    scp -o BatchMode=yes -q -r "$release/." "${ArmBuilder}:$buildDir/"
    Assert-Success 'Copying release to builder'
    $jobs = if ($MaxJobs) { $MaxJobs } else { 1 }
    $cores = if ($BuildCores) { $BuildCores } else { 1 }
    $checks = if ($SkipTests) { 'false' } else { 'true' }
    $built = @(ssh -o BatchMode=yes $ArmBuilder "cd $buildDir && sha256sum --quiet -c FILES.sha256 && nix-build runtime.nix --no-out-link --arg runChecks $checks --max-jobs $jobs --cores $cores")
    Assert-Success 'Building ARM runtime'
    $Runtime = [string]($built | Select-Object -Last 1)
    if ($Runtime -notmatch '^/nix/store/[a-z0-9]{32}-nexus-client-runtime$') { throw 'Builder returned an invalid runtime path' }
    $builderHost = $ArmBuilder -replace '^.*@', ''
    $targetHost = $Target -replace '^.*@', ''
    $closure = @(ssh -o BatchMode=yes "root@$builderHost" "nix-store --query --requisites $Runtime")
    Assert-Success 'Reading builder runtime closure'
    $missing = @($closure | ssh -o BatchMode=yes "root@$targetHost" "tr -d '\r' | xargs -r nix-store --check-validity --print-invalid")
    Assert-Success 'Checking target runtime closure'
    if ($missing) {
      if (@($missing | Where-Object { $_ -notmatch '^/nix/store/[a-z0-9]{32}-[A-Za-z0-9+._?=-]+$' }).Count) { throw 'Invalid Nix store path from target' }
      $paths = $missing -join ' '
      ssh -o BatchMode=yes "root@$builderHost" "nix-store --export $paths" |
        ssh -o BatchMode=yes "root@$targetHost" 'nix-store --import' | Out-Null
      Assert-Success 'Importing runtime on target'
    }
    ssh -o BatchMode=yes "root@$targetHost" "nix-store --check-validity $Runtime"
    Assert-Success 'Checking imported runtime'
  }
}

# 3. Copy to a new folder on the machine and install there. apply-client.sh
#    verifies the hashes before it changes anything.
$remote = "nexus-audio/client-releases/$commit-$ClientId"
ssh -o BatchMode=yes $Target "rm -rf $remote && mkdir -p $remote"
Assert-Success 'Creating the release folder'
scp -o BatchMode=yes -q -r "$release/." "${Target}:$remote/"
Assert-Success 'scp'
$switches = if ($Rollback) { '--rollback' } elseif ($SkipTests) { '--skip-tests' } else { '' }
if ($PSBoundParameters.ContainsKey('MaxJobs')) { $switches += " --max-jobs $MaxJobs" }
if ($PSBoundParameters.ContainsKey('BuildCores')) { $switches += " --cores $BuildCores" }
if ($Runtime) { $switches += " --runtime $Runtime" }
# A speaker without Nix (Raspberry Pi OS) builds with its own system packages.
$installer = ssh -o BatchMode=yes $Target 'command -v nix-build >/dev/null && echo apply-client.sh || echo apply-client-debian.sh'
Assert-Success 'Checking for Nix'
ssh -o BatchMode=yes $Target "sh $remote/$installer $switches"
Assert-Success 'Installing'
if (!$Rollback) { ssh -o BatchMode=yes $Target "sh $remote/prune-client.sh nexus-client nexus-audio/client-releases $ClientId $commit"; Assert-Success 'Pruning old client releases' }
Write-Host "Done: $ClientId $(if ($Rollback) { 'rolled back' } else { "at $commit" })"
