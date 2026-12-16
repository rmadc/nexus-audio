# Fetches what CI built from a commit. The deploy scripts install these files and
# compile nothing, so a commit without a green build cannot be deployed.
# Needs the GitHub CLI, signed in. Dot-sourced by the deploy scripts.
function Get-Build([string]$Root, [string]$Commit, [string]$Artifact, [string]$Destination) {
  $cache = Join-Path $Root "release/builds/$Commit/$Artifact"
  if (!(Test-Path -LiteralPath (Join-Path $cache 'SHA256SUMS'))) {
    Push-Location $Root
    try {
      $run = gh run list --workflow build.yml --commit $Commit --status success --limit 1 --json databaseId --jq '.[0].databaseId'
      if ($LASTEXITCODE -ne 0) { throw 'Could not ask GitHub for the build (is gh signed in?)' }
      if (!$run) { throw "No green build of $Commit. Push it and wait for the build workflow to pass." }
      if (Test-Path -LiteralPath $cache) { Remove-Item -LiteralPath $cache -Recurse -Force }
      # Downloaded aside and moved, so an interrupted download is not used later.
      $partial = "$cache.$PID"
      gh run download $run --name $Artifact --dir $partial
      if ($LASTEXITCODE -ne 0) { throw "Could not download $Artifact from run $run" }
      try { Move-Item -LiteralPath $partial -Destination $cache }
      catch { if (!(Test-Path -LiteralPath $cache)) { throw }; Remove-Item -LiteralPath $partial -Recurse -Force }
    } finally { Pop-Location }
  }
  if ((Get-Content -LiteralPath (Join-Path $cache 'COMMIT') -Raw).Trim() -ne $Commit) { throw "$Artifact was not built from $Commit" }
  foreach ($line in Get-Content -LiteralPath (Join-Path $cache 'SHA256SUMS')) {
    # Windows marks each name with "*", for a file read as binary.
    $hash, $name = $line -split '\s+\*?', 2
    $file = Join-Path $cache $name
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower() -ne $hash) { throw "$Artifact/$name does not match its hash" }
    if ($name -ne 'COMMIT') { Copy-Item -LiteralPath $file -Destination (Join-Path $Destination $name) }
  }
}
