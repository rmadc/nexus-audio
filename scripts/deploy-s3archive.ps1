# Installs the S3 archive (one Garage node) on this PC from the current commit,
# and gives the song store's host the settings to use it. Restart the store with
# scripts/deploy.ps1 -Service song-store afterwards.
# Usage: pwsh scripts/deploy-s3archive.ps1 -StoreTarget <ssh host>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$StoreTarget,
  # This PC's address as the store's host reaches it.
  [string]$Address = '192.168.1.37',
  [string]$DataDir = 'D:\NexusS3Archive\data',
  [ValidateRange(1, 1000)][int]$LimitGB = 20
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

function Assert-Success([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}
function New-Hex([int]$Bytes) {
  [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes($Bytes)).ToLower()
}

# 1. Only committed code is deployed.
$changed = @(git -C $root status --porcelain --untracked-files=no)
$changed += @(git -C $root status --porcelain -- s3archive)
if ($changed) { throw "Commit or discard these changes first:`n$(($changed | Sort-Object -Unique) -join "`n")" }
$commit = git -C $root rev-parse HEAD
Assert-Success 'git rev-parse'

# 2. Build the release folder from the commit and record hashes.
$release = Join-Path $root 'release/nexus-s3archive'
if (Test-Path $release) { Remove-Item -LiteralPath $release -Recurse -Force }
New-Item -ItemType Directory -Path $release -Force | Out-Null
foreach ($name in 'compose.yaml', 'garage.toml') {
  # git show gives the committed bytes, not the working copy.
  cmd /c "git -C `"$root`" show $commit`:s3archive/$name > `"$(Join-Path $release $name)`""
  Assert-Success "git show $name"
}
$hashes = Get-ChildItem $release -File | Sort-Object Name | ForEach-Object {
  "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)"
}
[IO.File]::WriteAllText((Join-Path $release 'FILES.sha256'), (($hashes -join "`n") + "`n"))
[IO.File]::WriteAllText((Join-Path $release 'COMMIT'), "$commit`n")

# 3. Keys are made once and kept outside git, in .home-state.
$secrets = Join-Path $root '.home-state/s3archive'
$garageEnv = Join-Path $secrets 'garage.env'
if (-not (Test-Path $garageEnv)) {
  New-Item -ItemType Directory -Path $secrets -Force | Out-Null
  [IO.File]::WriteAllText($garageEnv, (@(
        "GARAGE_RPC_SECRET=$(New-Hex 32)"
        "GARAGE_DEFAULT_ACCESS_KEY=GK$(New-Hex 12)"
        "GARAGE_DEFAULT_SECRET_KEY=$(New-Hex 32)"
        'GARAGE_DEFAULT_BUCKET=nexus-songs'
      ) -join "`n") + "`n")
}
$values = @{}
foreach ($line in Get-Content $garageEnv) { $key, $value = $line -split '=', 2; if ($value) { $values[$key] = $value } }

# 4. Start and wait for the healthcheck.
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
$env:S3ARCHIVE_DATA = $DataDir
docker compose --env-file $garageEnv -f (Join-Path $release 'compose.yaml') up -d --force-recreate --wait --wait-timeout 120
Assert-Success 'docker compose up'
Write-Host "Archive $commit is running, data in $DataDir"

# 5. The store's settings, readable by its owner only.
$storeEnv = Join-Path $secrets 'store-s3archive.env'
[IO.File]::WriteAllText($storeEnv, (@(
      'S3ARCHIVE_NAMES=intel'
      "S3ARCHIVE_INTEL_ENDPOINT=http://${Address}:3900"
      'S3ARCHIVE_INTEL_REGION=garage'
      "S3ARCHIVE_INTEL_BUCKET=$($values.GARAGE_DEFAULT_BUCKET)"
      "S3ARCHIVE_INTEL_LIMIT_GB=$LimitGB"
      "AWS_ACCESS_KEY_ID=$($values.GARAGE_DEFAULT_ACCESS_KEY)"
      "AWS_SECRET_ACCESS_KEY=$($values.GARAGE_DEFAULT_SECRET_KEY)"
    ) -join "`n") + "`n")
scp -o BatchMode=yes -q $storeEnv "${StoreTarget}:nexus-audio/store-s3archive.env"
Assert-Success 'scp'
ssh -o BatchMode=yes $StoreTarget 'chmod 600 nexus-audio/store-s3archive.env'
Assert-Success 'chmod'
Add-Content (Join-Path $root 'release/nexus-s3archive-deployments.log') "$(Get-Date -Format o) $commit"
Write-Host "Store settings copied to $StoreTarget. Deploy the song store to use them."
