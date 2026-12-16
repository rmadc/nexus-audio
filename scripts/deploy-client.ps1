# Builds a speaker client release from the current commit and installs it on one
# Windows PC. The installed files are never edited by hand. The renderer is
# built here from the same commit, so this PC needs CMake and the MSVC build
# tools. The client folder and the scheduled tasks must already exist.
# Usage: pwsh scripts/deploy-client.ps1 -ClientId INTEL        (this PC)
#        pwsh scripts/deploy-client.ps1 -ClientId THINKPAD -Target <ssh host>
#        If its name does not resolve: -Target <user>@<ip> -HostKeyAlias <ssh name>
# Roll back the last install: add -Rollback.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]{1,40}$')][string]$ClientId,
  [ValidatePattern('^[\w.@-]*$')][string]$Target,
  [ValidatePattern('^[\w.-]*$')][string]$HostKeyAlias,  # when -Target is an IP address
  [switch]$Rollback
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'component-version.ps1')
$paths = $Components['client-windows']

function Assert-Success([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

# 1. Only committed code is deployed.
$changed = @(git -C $root status --porcelain --untracked-files=no)
$changed += @(git -C $root status --porcelain -- $paths)
if ($changed) { throw "Commit or discard these changes first:`n$(($changed | Sort-Object -Unique) -join "`n")" }
$commit = git -C $root rev-parse HEAD
Assert-Success 'git rev-parse'

# 2. Build a flat release folder from the commit, add this client's
#    configuration and record hashes.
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
$windows = Join-Path $source 'client/windows'
$config = Get-Content (Join-Path $source 'client/client-config.json') -Raw | ConvertFrom-Json
if ($ClientId -cnotin $config.clients.windows) { throw "Unknown Windows client ID. Known: $($config.clients.windows -join ', ')" }
Get-ChildItem $windows -File | Where-Object Name -notlike '*install*' |
  Copy-Item -Destination $release
Get-ChildItem (Join-Path $source 'client/adapter') -File | Copy-Item -Destination $release
# Build the renderer from the committed source, outside the working tree.
$build = Join-Path $source 'renderer-build'
cmake -S (Join-Path $source 'client/renderer') -B $build -A x64 | Out-Null
Assert-Success 'Renderer configure'
cmake --build $build --config Release --target nexus-live-wasapi | Out-Null
Assert-Success 'Renderer build'
Copy-Item (Join-Path $build 'Release/nexus-live-wasapi.exe') $release
Remove-Item -LiteralPath $archive, $source -Recurse -Force

# The pinned yt-dlp, from its official release. The unpacked build starts faster
# than the single-file one. Its checksum is committed, and checked on every use.
$ytName = "yt-dlp_win-$($config.ytDlp.windows.version).zip"
$cached = Join-Path $root "release/cache/$ytName"
if (!(Test-Path -LiteralPath $cached)) {
  New-Item -ItemType Directory -Path (Split-Path $cached) -Force | Out-Null
  Invoke-WebRequest "https://github.com/yt-dlp/yt-dlp/releases/download/$($config.ytDlp.windows.version)/yt-dlp_win.zip" -OutFile $cached
}
if ((Get-FileHash -LiteralPath $cached -Algorithm SHA256).Hash.ToLower() -ne $config.ytDlp.windows.sha256) {
  Remove-Item -LiteralPath $cached
  throw "yt-dlp $($config.ytDlp.windows.version) does not match its committed checksum"
}
Copy-Item -LiteralPath $cached -Destination (Join-Path $release 'yt-dlp_win.zip')

$client = [ordered]@{ clientId = $ClientId; homeUrl = $config.homeUrl; clockHost = $config.clockHost; storeUrl = $config.storeUrl }
[IO.File]::WriteAllText((Join-Path $release 'client.json'), (($client | ConvertTo-Json) + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'version.json'), ((Get-ComponentVersion $root 'client-windows' $commit | ConvertTo-Json) + "`n"))
$hashes = Get-ChildItem $release -File | Sort-Object Name | ForEach-Object {
  "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)"
}
[IO.File]::WriteAllText((Join-Path $release 'FILES.sha256'), (($hashes -join "`n") + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'COMMIT'), "$commit`n")
Write-Host "Release $commit for $ClientId ($($hashes.Count) files) in $release"

# 3. Install here, or copy to the target PC and install there. apply-client.ps1
#    verifies the hashes before it changes anything.
$switches = @(if ($Rollback) { '-Rollback' })
$ssh = @('-o', 'BatchMode=yes')
if ($HostKeyAlias) { $ssh += '-o', "HostKeyAlias=$HostKeyAlias", '-o', 'StrictHostKeyChecking=yes' }
if (!$Target) {
  powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $release 'apply-client.ps1') @switches
  Assert-Success 'Installing'
  if (!$Rollback) { powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $release 'prune-client.ps1') -Lab (Join-Path $HOME 'Code/nexus-wasapi-lab') -ReleaseRoot (Join-Path $HOME 'nexus-audio/client-releases') -ClientId $ClientId -Commit $commit; Assert-Success 'Pruning old client releases' }
} else {
  $remote = "nexus-audio/client-releases/$commit-$ClientId"
  ssh @ssh $Target "powershell -NoProfile -Command New-Item -ItemType Directory -Force $remote" | Out-Null
  Assert-Success 'Creating the release folder'
  scp @ssh -q -r "$release/." "${Target}:$remote/"
  Assert-Success 'scp'
  ssh @ssh $Target "powershell -NoProfile -ExecutionPolicy Bypass -File $remote/apply-client.ps1 $switches"
  Assert-Success 'Installing'
  if (!$Rollback) { ssh @ssh $Target "powershell -NoProfile -ExecutionPolicy Bypass -File $remote/prune-client.ps1 -Lab Code/nexus-wasapi-lab -ReleaseRoot nexus-audio/client-releases -ClientId $ClientId -Commit $commit"; Assert-Success 'Pruning old client releases' }
}
Write-Host "Done: $ClientId $(if ($Rollback) { 'rolled back' } else { "at $commit" })"
