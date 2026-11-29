# Experimental resident desktop-session controller. M28 renderer remains unchanged.
param([string]$Lab = (Join-Path $HOME 'Code\nexus-wasapi-lab'))
$ErrorActionPreference='Stop'
$dir=Join-Path $Lab 'agent'; $logs=Join-Path $Lab 'logs'
New-Item -ItemType Directory -Force $dir,$logs | Out-Null
$commands=Join-Path $dir 'command.json';$status=Join-Path $dir 'status.json'
$pidFile=Join-Path $dir 'agent.pid';$agentLog=Join-Path $logs 'm29-agent.log'
$ready=Join-Path $Lab 'm27-ready.txt';$start=Join-Path $Lab 'm27-start.txt';$gainFile=Join-Path $Lab 'agent\gain.txt';$gainValue=1.0
$child=$null;$track='';$phase='IDLE';$lastSeq=-1;$lastError=''
# Never replay a stale PREPARE/START after an agent restart.
if (Test-Path -LiteralPath $commands) {
 try { $lastSeq=[long]((Get-Content -LiteralPath $commands -Raw | ConvertFrom-Json).seq) } catch {}
}
Set-Content -LiteralPath $pidFile -Value $PID
function Write-Status {
  $buffered=Test-Path -LiteralPath $ready
  $alive=($null -ne $child -and -not $child.HasExited)
  if ($phase -eq 'PREPARING' -and $buffered) {$script:phase='READY'}
  # A paused renderer ends after its run limit; that is not a failure.
  if ($phase -eq 'PAUSED' -and !$alive) {$script:phase='IDLE';$script:track=''}
  if ($phase -in @('PREPARING','READY','PLAYING') -and !$alive) {
     $script:phase='ERROR';$script:lastError='Renderer exited unexpectedly; inspect m28-stream log'
  }
  $obj=[ordered]@{seq=$lastSeq;phase=$phase;track=$track;ready=$buffered;rendererAlive=$alive;gain=$gainValue;error=$lastError;agentPid=$PID;updated=(Get-Date).ToString('o')}
  # The replace fails while a reader such as Get-Content has the file open. The
  # loop writes again in 100 ms, so skip this write instead of ending the agent.
  try {
    $tmp="$status.tmp"; $obj | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmp -Encoding ASCII
    Move-Item -LiteralPath $tmp -Destination $status -Force
  } catch { }
}
# The renderer reads the start file all the time. Set-Content fails while another
# process has it open; this write allows readers, and retries the rest.
function Write-Transport([string]$Line) {
  for ($try=1; ; $try++) {
    try { [IO.File]::WriteAllText($start,$Line,[Text.Encoding]::ASCII); return }
    catch { if ($try -ge 40) {throw}; Start-Sleep -Milliseconds 25 }
  }
}
function Stop-Renderer {
  if ($null -ne $child -and !$child.HasExited) {
    # taskkill /T kills the child's spawned native renderer as well.
    try { & taskkill.exe /T /F /PID $child.Id 2>$null | Out-Null } catch { }
  }
  $script:child=$null
  Remove-Item -LiteralPath $ready,$start -Force -ErrorAction SilentlyContinue
}
Add-Content $agentLog "$(Get-Date -Format o) START PID=$PID"
try {
 while ($true) {
   if (Test-Path -LiteralPath $commands) {
    try {
      $request=Get-Content -LiteralPath $commands -Raw | ConvertFrom-Json
      $seq=[long]$request.seq
      if ($seq -gt $lastSeq) {
       $lastSeq=$seq; $lastError=''
       $action=[string]$request.action
       Add-Content $agentLog "$(Get-Date -Format o) seq=$seq action=$action"
       switch ($action) {
        'PREPARE' {
          $id=[string]$request.track
          if ($id -cnotmatch '^[A-Za-z0-9_-]{11}$') {throw 'Invalid YouTube track ID'}
          $positionMs=if($request.positionMs){[long]$request.positionMs}else{0}
          if ($positionMs -lt 0 -or $positionMs -gt 43200000) {throw 'Invalid start position'}
          Stop-Renderer
          $track=$id;$phase='PREPARING'
          $sec=if($request.seconds){[int]$request.seconds}else{3600}
          $vol=if($null -ne $request.volume){[double]$request.volume}else{0.05}
          'GAIN 1' | Set-Content -LiteralPath $gainFile -Encoding ASCII
          $gainValue=1.0
          $scriptPath=Join-Path $Lab 'play-youtube-stream.ps1'
          $command="& '$scriptPath' -Track '$id' -Seconds $sec -Volume $vol -StartFile '$start' -ReadyFile '$ready' -GainFile '$gainFile' -PositionMs $positionMs"
          $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
          $child=Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$encoded)
        }
        'START' {
          if ($phase -notin @('READY','PAUSED') -or !(Test-Path -LiteralPath $ready)) {throw 'START requires READY or PAUSED renderer'}
          $homeNs=[long]$request.homeNs
          if ($homeNs -le 0){throw 'Invalid HOME epoch'}
          $startMs=if($request.positionMs){[long]$request.positionMs}else{0}
          Write-Transport "NS $homeNs $startMs ;"
          $phase='PLAYING'
        }
        'GAIN' {
          $value=[double]$request.gain
          if ([double]::IsNaN($value) -or [double]::IsInfinity($value) -or $value -lt 0 -or $value -gt 1) {throw 'Invalid gain'}
          $gainValue=$value
          $tmpGain="$gainFile.tmp"
          "GAIN $value" | Set-Content -LiteralPath $tmpGain -Encoding ASCII
          Move-Item -LiteralPath $tmpGain -Destination $gainFile -Force
        }
        'PAUSE' {
          if ($phase -notin @('READY','PLAYING','PAUSED')) {throw 'PAUSE requires a loaded renderer'}
          # Before the first start there is nothing to hold.
          if ($phase -ne 'READY') {
            Write-Transport 'HOLD ;'
            $phase='PAUSED'
          }
        }
        'STOP' {Stop-Renderer;$phase='IDLE';$track=''}
        'STATUS' { }
        default {throw "Unsupported action: $action"}
       }
      }
    } catch {
      $lastError=[string]$_;$phase='ERROR'
      Add-Content $agentLog "$(Get-Date -Format o) ERROR $lastError"
    }
   }
   Write-Status
   Start-Sleep -Milliseconds 100
 }
} finally {Stop-Renderer;Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue}
