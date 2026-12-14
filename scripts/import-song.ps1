# Import a previously downloaded yt-dlp audio file and its info JSON.
# Usage: pwsh scripts/import-song.ps1 -Target octoprint -AudioFile <file> -MetadataFile <info.json>
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidatePattern('^[\w.@-]+$')][string]$Target,
 [Parameter(Mandatory)][string]$AudioFile,
 [Parameter(Mandatory)][string]$MetadataFile
)
$ErrorActionPreference='Stop'
$audio=Get-Item -LiteralPath $AudioFile
if($audio.Length -le 0 -or $audio.Length -gt 100MB){throw 'Audio must be between 1 byte and 100 MiB'}
$info=Get-Content -LiteralPath $MetadataFile -Raw | ConvertFrom-Json
if($info.id -cnotmatch '^[A-Za-z0-9_-]{11}$'){throw 'Invalid video ID'}
$ext=$audio.Extension.TrimStart('.').ToLowerInvariant()
if($ext -cnotmatch '^[a-z0-9]{1,6}$'){throw 'Invalid audio extension'}
# Send only useful fields: yt-dlp info JSON can contain expiring URLs.
$metadata=@{id=$info.id;title=$info.title;track=$info.track;artist=$info.artist;uploader=$info.uploader;album=$info.album;duration=$info.duration;thumbnail=$info.thumbnail;ext=$ext} | ConvertTo-Json -Compress
$encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($metadata))
$remote='nexus-audio/imports/'+[guid]::NewGuid().ToString('N')+'.audio'
try{
 ssh -o BatchMode=yes $Target 'mkdir -p nexus-audio/imports'
 if($LASTEXITCODE -ne 0){throw 'Cannot prepare import directory'}
 scp -o BatchMode=yes -q -- $audio.FullName "${Target}:$remote"
 if($LASTEXITCODE -ne 0){throw 'Audio copy failed'}
 $expected=(Get-FileHash -LiteralPath $audio.FullName -Algorithm SHA256).Hash.ToLower()
 ssh -o BatchMode=yes $Target "test `"`$(sha256sum $remote | cut -d' ' -f1)`" = $expected && docker exec -i nexus-audio-song-store-1 node /app/import.mjs $encoded < $remote"
 if($LASTEXITCODE -ne 0){throw 'Import or hash verification failed'}
} finally {
 ssh -o BatchMode=yes $Target "rm -f -- $remote"
}
