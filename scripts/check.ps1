# Runs every automated check. A pass does NOT prove that real audio works.
# Usage: pwsh scripts/check.ps1 [-Only docs,node,renderer,clock]
[CmdletBinding()]
param([string[]]$Only = @('docs', 'node', 'renderer', 'clock'))
$ErrorActionPreference = 'Stop'
# "pwsh -File" passes "a,b" as one string, so split it here.
$Only = @($Only -split ',')
$unknown = @($Only | Where-Object { $_ -notin 'docs', 'node', 'renderer', 'clock' })
if ($unknown) { throw "Unknown check: $($unknown -join ', ')" }
$root = Split-Path $PSScriptRoot -Parent
$failed = @()

function Invoke-Step([string]$Name, [scriptblock]$Body) {
  Write-Host "== $Name"
  $global:LASTEXITCODE = 0
  & $Body
  if ($LASTEXITCODE -ne 0) { $script:failed += $Name }
}

# Compares the "Code layout" section of the architecture document with the files.
function Test-CodeLayout {
  $text = Get-Content (Join-Path $root 'docs/architecture.md') -Raw
  $section = [regex]::Match($text, '(?ms)^## Code layout\r?$(.*?)(?=^## |\z)').Groups[1].Value
  $listed = @([regex]::Matches($section, '(?m)^\| `((?:home|client/renderer/include/nexus)/[^`]+)` \|') |
    ForEach-Object { $_.Groups[1].Value })
  # New files count before they are committed; ignored and deleted files do not.
  $files = git -C $root ls-files --cached --others --exclude-standard -- home client/renderer/include/nexus
  if ($LASTEXITCODE -ne 0) { return }
  $sources = @($files | Where-Object {
      $_ -match '\.(mjs|js|html|css|hpp)$' -and $_ -notlike 'home/tests/*' -and (Test-Path (Join-Path $root $_))
    })
  $problems = @(
    $sources | Where-Object { $_ -cnotin $listed } | ForEach-Object { "No row in Code layout: $_" }
    $listed | Where-Object { $_ -cnotin $sources } | ForEach-Object { "Row without a source file: $_" }
  )
  $problems | ForEach-Object { Write-Host $_ }
  if ($problems) { $global:LASTEXITCODE = 1 }
}

if ($Only -contains 'docs') {
  Invoke-Step 'Code layout' { Test-CodeLayout }
}
if ($Only -contains 'node') {
  Invoke-Step 'HOME syntax' { node --check (Join-Path $root 'home/server.mjs') }
  Invoke-Step 'Node tests' {
    $tests = Get-ChildItem (Join-Path $root 'home/tests'), (Join-Path $root 'client/adapter/tests'), (Join-Path $root 'song-store/tests') -Filter *.test.mjs
    node --test $tests.FullName
  }
}
if ($Only -contains 'renderer') {
  $source = Join-Path $root 'client/renderer'
  $build = Join-Path $root 'build/renderer'
  Invoke-Step 'Renderer configure' { cmake -S $source -B $build -A x64 }
  if ($failed -notcontains 'Renderer configure') {
    Invoke-Step 'Renderer build' { cmake --build $build --config Release }
    if ($failed -notcontains 'Renderer build') {
      Invoke-Step 'Renderer tests' { ctest --test-dir $build -C Release --output-on-failure }
    }
  }
}
if ($Only -contains 'clock') {
  Invoke-Step 'Clock image build' { docker build -t nexus-clock:check (Join-Path $root 'clock') }
}

if ($failed) { Write-Host "FAILED: $($failed -join ', ')"; exit 1 }
Write-Host "PASSED: $($Only -join ', ')"
