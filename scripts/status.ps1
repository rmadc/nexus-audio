# Read-only. Shows which commit each part runs and whether HEAD has changed it since.
# Usage: pwsh scripts/status.ps1
# Run it in PowerShell: Git Bash's ssh cannot reach the Windows ssh-agent.
# It does not check health. A current commit does not prove that anything works.
[CmdletBinding()]
param([string]$ServiceHost = 'octoprint', [int]$Max = 8)
$root = Split-Path $PSScriptRoot -Parent
$head = (git -C $root rev-parse HEAD).Trim()
$ssh = '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'
. (Join-Path $PSScriptRoot 'component-version.ps1')

function Write-Part([string]$Name, [string]$Commit, [string]$Component) {
  if (-not $Commit) { Write-Host ('{0,-11} unreachable or not recorded' -f $Name) -ForegroundColor Yellow; return }
  git -C $root cat-file -e "$Commit^{commit}" 2>$null
  if ($LASTEXITCODE -ne 0) { Write-Host ('{0,-11} {1}  not in this repo' -f $Name, $Commit.Substring(0, 7)) -ForegroundColor Yellow; return }
  $what = git -C $root log -1 --format='%ad  %s' --date=format:'%m-%d %H:%M' $Commit
  Write-Host ('{0,-11} {1}  {2}' -f $Name, $Commit.Substring(0, 7), $what)
  # Commits since that touched this part's folder, oldest last.
  $behind = @(git -C $root log --format='%h %s' "$Commit..$head" -- $Components[$Component])
  if (-not $behind.Count) { return }
  Write-Host ("            BEHIND by {0} commit(s):" -f $behind.Count) -ForegroundColor Yellow
  $behind | Select-Object -First $Max | ForEach-Object { Write-Host "              $_" -ForegroundColor Yellow }
  if ($behind.Count -gt $Max) { Write-Host ("              ... {0} more (git log {1}..HEAD -- {2})" -f ($behind.Count - $Max), $Commit.Substring(0, 7), ($Components[$Component] -join ' ')) -ForegroundColor Yellow }
}
function Get-InstalledCommit([string[]]$Lines) {
  try { (($Lines -join "`n") | ConvertFrom-Json).commit } catch { $null }
}

Write-Host "HEAD $($head.Substring(0, 7))" -ForegroundColor Cyan

$log = ssh @ssh $ServiceHost 'cat ~/nexus-audio/deployments.log' 2>$null
foreach ($svc in 'home', 'song-store', 'clock', 'https') {
  $m = @($log) | ForEach-Object { [regex]::Match($_, "\s$svc\s+([0-9a-f]{40})") } | Where-Object Success | Select-Object -Last 1
  Write-Part $svc $m.Groups[1].Value $svc
}

# Every speaker the client config names. Its SSH alias is its ID in lower case;
# the speaker this script runs on is read directly. Its client.json says which.
$lab = Join-Path $HOME 'Code/nexus-wasapi-lab'
$here = try { (Get-Content (Join-Path $lab 'client.json') -Raw -ErrorAction Stop | ConvertFrom-Json).clientId } catch { $null }
$clients = (Get-Content (Join-Path $root 'client/client-config.json') -Raw | ConvertFrom-Json).clients
foreach ($id in $clients.windows) {
  $file = if ($id -eq $here) {
    $local = Join-Path $lab 'installed.json'
    if (Test-Path $local) { Get-Content $local }
  } else { ssh @ssh $id.ToLower() 'powershell -NoProfile -Command "Get-Content $HOME\Code\nexus-wasapi-lab\installed.json"' 2>$null }
  Write-Part $id (Get-InstalledCommit $file) 'client-windows'
}
foreach ($id in $clients.linux) {
  # Linux clients run as ra even when an SSH alias (e.g. tapepi) defaults to root.
  Write-Part $id (Get-InstalledCommit (ssh @ssh "ra@$($id.ToLower())" 'cat ~/nexus-client/installed.json' 2>$null)) 'client-linux'
}
