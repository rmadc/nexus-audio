# The one list of which paths build each part, and the version that follows from
# them: the number of commits up to the last one that changed those paths.
# Deploy scripts and status.ps1 dot-source this file.
$Components = [ordered]@{
  'home'           = @('home', 'compose.yaml')
  'song-store'     = @('song-store', 'compose.yaml')
  'clock'          = @('clock', 'compose.yaml')
  'client-windows' = @('client/adapter', 'client/renderer', 'client/windows', 'client/client-config.json')
  'client-linux'   = @('client/adapter', 'client/renderer', 'client/linux', 'client/client-config.json')
}

function Get-ComponentVersion([string]$Root, [string]$Component, [string]$Commit = 'HEAD') {
  $last = git -C $Root log -1 --format=%H $Commit -- $Components[$Component]
  if ($LASTEXITCODE -ne 0 -or -not $last) { throw "No commit builds $Component at $Commit" }
  [ordered]@{
    component = $Component
    version   = [int](git -C $Root rev-list --count $last)
    commit    = $last.Substring(0, 7)
    date      = (git -C $Root log -1 --format=%cs $last)
  }
}
