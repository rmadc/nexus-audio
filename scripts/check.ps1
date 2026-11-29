# Runs every automated check. A pass does NOT prove that real audio works.
# Usage: pwsh scripts/check.ps1 [-Only node,renderer,clock]
[CmdletBinding()]
param([string[]]$Only = @('node', 'renderer', 'clock'))
$ErrorActionPreference = 'Stop'
# "pwsh -File" passes "a,b" as one string, so split it here.
$Only = @($Only -split ',')
$unknown = @($Only | Where-Object { $_ -notin 'node', 'renderer', 'clock' })
if ($unknown) { throw "Unknown check: $($unknown -join ', ')" }
$root = Split-Path $PSScriptRoot -Parent
$failed = @()

function Invoke-Step([string]$Name, [scriptblock]$Body) {
  Write-Host "== $Name"
  $global:LASTEXITCODE = 0
  & $Body
  if ($LASTEXITCODE -ne 0) { $script:failed += $Name }
}

if ($Only -contains 'node') {
  Invoke-Step 'HOME syntax' { node --check (Join-Path $root 'home/server.mjs') }
  Invoke-Step 'Node tests' {
    $tests = Get-ChildItem (Join-Path $root 'home/tests'), (Join-Path $root 'client/windows/agent/tests') -Filter *.test.mjs
    node --test $tests.FullName
  }
}
if ($Only -contains 'renderer') {
  $source = Join-Path $root 'client/windows/renderer'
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
