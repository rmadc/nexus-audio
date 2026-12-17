# Operations: the installed setup

HOME, the clock server and the speakers' client files come from this repository.
The speaker folders began as an earlier **lab installation**. Inspect the
machines before relying on this document.

## Machines

| Machine | Role | Network |
|---|---|---|
| `octopi` | Linux host: NixOS, Docker. Runs HOME and the clock | Wired, `192.168.1.81` |
| INTELI7 | Speaker, development PC, Jenkins lab. Windows 11 Home | Wired, `192.168.1.37` |
| THINKPAD | Speaker. Windows 11 Pro | Wi-Fi, `192.168.1.38` |
| `raptop` | Speaker laptop, NixOS. In HOME as `RAPTOP` | Wi-Fi, `192.168.1.43` on 2026-11-30 |

Nexus shares `octopi` with unrelated Docker services. Do not disturb them.
The old `octopi-buster` nspawn container holds the earlier HOME and clock
server. It is kept for now.

## Ports

| Port | Protocol | Service |
|---|---|---|
| 32127 | TCP | HOME API and dashboard |
| 32129 | TCP | Client adapter |
| 48790 | UDP | Clock server |
| 32130 | TCP | Song store |
| 3900 | TCP | S3 archive (Garage) on INTELI7 |

## Logs

Where each log is, how to read it and which clock stamps it. Every Nexus log
line is stamped in UTC, as ISO 8601 with milliseconds and a `Z`, for example
`2026-12-03T14:12:07.274Z`. The Linux journal keeps its own local stamp; read
it with `journalctl --utc`.

| Machine | Source | Read it with | Timestamps |
|---|---|---|---|
| octopi | HOME container | `docker logs -t nexus-audio-home-1` | Epoch ms inside the traces, UTC from `-t` |
| octopi | HOME dashboard events (in memory, 200 per source, cleared by a HOME restart) | `http://192.168.1.81:32127/api/log` | Epoch ms in `at`, HOME's clock |
| octopi | Saved event logs, copied before a HOME update | `~/nexus-audio/event-log-backups/` | As the dashboard events |
| octopi | Song store container. It writes only `cached <id>` lines and no per-request log | `docker logs -t nexus-audio-song-store-1` | UTC from `-t` |
| octopi | Clock server container. It logs no requests | `docker logs -t nexus-audio-clock-1` | UTC from `-t` |
| INTELI7, THINKPAD | Adapter output, audio source choice, exits, `TIMING` lines. Rolls over to `adapter.1.log` at 5 MB | `logs\adapter.log` | UTC. `TIMING` lines also carry epoch ms in `at` |
| INTELI7, THINKPAD | Renderer: telemetry, `GATE` mutes | `logs\renderer.log`, `renderer-b.log` | UTC |
| INTELI7, THINKPAD | Loop iterations after a synchronization mute | `logs\audio-incidents.log` | UTC |
| INTELI7, THINKPAD | Kept failures | `logs\renderer-errors.log` | UTC |
| RAPTOP | Adapter output, same lines as `adapter.log` | `journalctl --utc -u nexus-adapter` | UTC from the adapter, journal stamp local |
| RAPTOP | Renderer and kept failures | `~/nexus-client/logs/` (`renderer.log`, `renderer-errors.log`) | UTC |

The Windows logs are in `logs\` under the client folder
(`C:\Users\Ra\Code\nexus-wasapi-lab` on INTELI7). An install removes the old file names `m43-adapter.log` and
`m28-stream-<name>.log`.

- Collection: the `nixos-config` repository, `containers/observability/`, runs
  Loki, Grafana and Alloy on INTELI7 with Docker Desktop (pull request 18,
  merged on 2026-12-03). Grafana is at `http://localhost:3000`, with a Nexus
  start timing dashboard built on the `TIMING` lines. Loki keeps 30 days. Only
  INTELI7, THINKPAD, RAPTOP and octopi are collected (pull requests 19 and 20). Tested on 2026-12-03: with Loki stopped, lines written on RAPTOP arrived after it was started again. A change to a log name, a
  `TIMING` event name or the UTC stamp needs a matching change there.
- `TIMING` lines come from the adapter. Each has an event name, `at` in epoch
  ms (the clock HOME's traces use) and, for some, a duration in `ms`. They show
  where the time between play and sound goes: `cmd` and `cmd-start`
  (`queueMs`), `source` (store or YouTube, and the check time), `load-sent`,
  `track-ready` (`sincePrepareMs`), `start-acked` and `cmd-done` or
  `cmd-fail`. They were first installed on INTELI7 at `2030079`. A song that is
  already loaded and held logs no `track-ready`, and a preloaded song logs its
  `source` and `load-sent` under the earlier `preload` command.
- `startHomeNs` in `GATE` lines and incident entries is the clock server's own
  time reference, not wall-clock time. It only identifies the same song start
  across speakers.
- HOME's slow start for a song that is not in the song store is the speakers'
  YouTube path, not the store's own download. The store caches the song in the
  background and does not delay the start.
  Measured on 2026-12-03 from the `TIMING` lines in Loki: a cold start takes
  2.2 to 4.0 s from `prepare` to `track-ready` on every speaker, and the song
  reaches the store 10 to 14 s after its first play, so a song heard for the
  first time always takes the YouTube path. A preloaded next track is ready in
  5 to 18 ms.

## Builds

`.github/workflows/build.yml` builds and tests every push on GitHub's runners.
It reaches nothing on the home network.

| Artifact | For | Toolchain pin |
| --- | --- | --- |
| `nexus-windows-x64` | INTELI7, THINKPAD | `windows-2025` runner; the C++ runtime is linked in |
| `nexus-nixos-x86_64` | RAPTOP | nixpkgs revision in `client/linux/runtime.nix` |
| `nexus-nixos-aarch64` | TAPEPI | the same revision |
| `nexus-debian-armhf` | BEDDY | Debian image digest and snapshot date in `ci/build-debian.sh` |

The Windows runner image is updated by GitHub, so its compiler is not pinned.
Each artifact records its commit and file hashes, and GitHub keeps it for 90
days; push or re-run the workflow to build an older commit again. A deploy
downloads the artifact of the current commit with the GitHub CLI and refuses a
commit without a green build. To install on every speaker at once:

```powershell
pwsh scripts/deploy-speakers.ps1
```

HOME, the song store and the clock server are still built on their host.

## Speaker PCs

- Folder: `%USERPROFILE%\Code\nexus-wasapi-lab`. The adapter files,
  `client.json` and the renderer `bin\nexus-live-wasapi.exe` come from this
  repository. `installed.json` records the commit and hashes.
  `deploy-client.ps1` installs the renderer [CI built](#builds).
- On 2026-11-30 the lab files, old renderer builds, all but the two newest
  backups and, on THINKPAD, all but the two newest folders in
  `~\nexus-audio\client-releases\` were moved, not deleted, into the folder
  `archive-20261130` there; its `MOVED.txt` lists them. Both adapters answered
  `/status` afterwards; no new playback was checked. Successful installs keep the two newest client backups and the current
  plus one previous copied release; rollback and failed installs do not prune. On THINKPAD, `nexus-trigger-receiver.ps1` and a
  request file stay for the old lab task `NexusNativeSyncPlay`. That task, and
  `Nexus MPV Lab ThinkPad`, which runs from another folder, were left as they
  were.
  On 2026-12-03, obsolete deployment backups and copied releases were removed
  from that archive; unrelated archived files were retained.
- The earlier PowerShell agent was removed from the repository after v0.1.0.
  `1725188` is the reference for it: it has the three agent scripts and an
  installer that registers both tasks. Restoring from it is untested.
  Checked on 2026-11-30, ignoring line endings and byte order marks: the agent
  scripts and the launcher on both speakers matched versions in Git. 40 other
  PowerShell contents in the speaker folders, mostly lab tools in the archives,
  are not in Git, including THINKPAD's `nexus-trigger-receiver.ps1`. Do not
  delete the archives expecting Git to restore them. Other file types there
  were not compared.
- One scheduled task, `NexusNativeSyncAdapter`, runs in the interactive session
  and starts at logon. The adapter runs the renderer and controls it through its
  pipes. Installs and rollbacks do not touch the earlier agent's task or files,
  so a rollback to a release from before the pipe design does not work.
  On 2026-11-30 the disabled `NexusNativeSyncAgent` task, the three agent
  scripts and the `agent` folder were removed from both speakers. Both adapters
  then reported ready; no playback was tried after the removal.
- `ffmpeg` comes from WinGet and must be on the task's `PATH`. `yt-dlp` is the
  unpacked official build pinned by version and checksum in
  `client/client-config.json`. The install unpacks it under `tools\`
  and the adapter puts it first on the renderer's `PATH`. A WinGet `yt-dlp` is
  only the fallback. To update, change the version and checksum, then deploy.
  A newer version can add delays: measure a start after updating.
- Health: `http://localhost:32129/preflight`. It checks the renderer, `yt-dlp`,
  `ffmpeg` and that the audio device opens (`renderer --probe`).
- Renderer log: `logs\renderer.log`, overwritten at each renderer start (the
  second renderer slot is `renderer-b.log`). Failures are kept in
  `logs\renderer-errors.log`. Adapter output and exits are in `logs\adapter.log`.
  See [Logs](#logs).
- Windows diagnostics deployed to INTELI7 and THINKPAD at `d620674` on
  2026-12-03: after a synchronization
  mute, `logs\audio-incidents.log` retains up to 32 recent loop iterations,
  including wait, device, rendering and telemetry timings. The background
  writer appends incidents across songs and truncates old records when the file
  reaches 1 MiB. `INCIDENT_WRITER active` and `incidentWriteFailures` in the
  renderer log indicate writer startup and write failures;
  `incidentDroppedPending` counts snapshots dropped since the last successful
  queue submission. A wait duration
  includes time waiting for the audio event and any scheduling delay: it
  cannot distinguish those causes. Telemetry timings separately record formatting,
  flushing and sending, plus audio-thread CPU time for that section; a large
  elapsed/CPU gap can mean blocking or preemption, not which one. CPU time is
  coarse and -1 means unavailable. Render time includes decoded-buffer lock
  contention. Both adapters reported ready after installation, and the user
  reported normal playback on 2026-12-03. No captured incident has yet been
  checked, and diagnostic overhead has not been measured. After a later mute
  under load, inspect the incident log on the affected speaker.

The HOME address, clock host and known client IDs are in
`client/client-config.json`. Install the current commit, on INTELI7:

```powershell
pwsh scripts/deploy-client.ps1 -ClientId INTELI7
```

```powershell
pwsh scripts/deploy-client.ps1 -ClientId THINKPAD -Target thinkpad
```

Windows did not always resolve `thinkpad`. Then connect by address; the host key
must still match the one stored for that name:

```powershell
pwsh scripts/deploy-client.ps1 -ClientId THINKPAD -Target ra@192.168.1.38 -HostKeyAlias thinkpad
```

Add `-Rollback` to restore the files the last install replaced (kept in
`nexus-backups\` in the client folder). The install refuses a client ID that
differs from the PC's current one. It stops the adapter and any
running renderer, then restarts the adapter task.

On 2026-12-03, stereo renderer `742dceb` was installed on INTELI7 and THINKPAD.
Both adapters reported ready; passive telemetry showed playback on both, and
the user reported it looked fine. Sixteen Windows renderer tests passed, including
left/right separation through timing corrections. Stereo separation and acoustic
synchronization were not independently measured. See the [deployment notes]
(history-deployments-2026-11-30.md) for earlier releases and test limits.

## Linux speaker

On 2026-12-03, `raptop` received client `5d9331b`, including stereo renderer
`742dceb`. The Nix build passed all 17 Linux renderer tests, including the Linux
decoder process test, and the restarted adapter reported ready. This install has
not been verified by listening, and its rollback has not been run. The Linux
client `9e4580f` was subsequently installed with the shared-store address;
the adapter reported ready and RAPTOP received HTTP 200 for a stored song.
Playback from that source has not yet been verified by ear.

It was added to HOME on 2026-11-30 while music was playing. It joined that song
and followed a later song change. The user accepted the volume with `Master` at
75%; `Master` is the first thing to check if `raptop` is very quiet. Its renderer
logs showed no underrun and no gate mute in 37 telemetry lines. The user judged
it in sync by ear with `RAPTOP` at delay 0, `INTELI7` at 20 ms and `THINKPAD` at 0.
That was a short listen; it was not measured.

```powershell
pwsh scripts/deploy-client-linux.ps1 -ClientId RAPTOP -Target raptop
```

The script makes a release from the commit, with the pinned `yt-dlp` and the
runtime [CI built](#builds). On a NixOS speaker it fetches the public packages,
imports CI's store paths, and `apply-client.sh` checks the hashes, installs into
`~/nexus-client` of the service's user and restarts `nexus-adapter`.
`installed.json` records the commit, hashes and Nix store path. Add `-Rollback`
to restore the previous install. The service and other system settings come
from [NixOS settings](raptop-nixos.md). A speaker without Nix (BEDDY, Raspberry
Pi OS) gets `apply-client-debian.sh` instead, with the renderer built for Debian
and the system's Node, FFmpeg and Python. Every installer fails unless the
running adapter reports the installed commit.
Without the service, an install only copies files. The adapter logs to the
journal (`journalctl -u nexus-adapter`); renderer logs are in
`~/nexus-client/logs/`. Successful installs retain two client backups and two copied releases.

## HOME

On 2026-12-03 the faster cold-clock startup was deployed to INTELI7 and THINKPAD
at `9e61816` and RAPTOP at `ff6d8bc`. Installers reported ready and the user
reported playback was good. RAPTOP's test phase was skipped at the user's
request. See the [startup measurements](measurements/2026-12-03-store-direct.md)
for the pre-deployment measurements and their limits.

On 2026-12-03 HOME commit 4234818 was deployed healthy with first-ready
speaker starts. Live logs showed INTELI7 receiving start before RAPTOP finished
preparing, followed by all three joining; the user reported playback was fine.
Late speakers join the shared timeline and can miss the beginning. Clock
calibration still requires ten accepted exchanges.


On 2026-12-03 HOME commit e0c137f was deployed healthy with its group
start lead set to zero for a listening experiment. HOME still waits for all
selected speakers to prepare and uses a shared timeline, so late commands may
skip the beginning; independent speaker start was not implemented. HOME now
uses the configured Docker local log rotation. Playback testing remains pending.


On 2026-12-03 HOME and all three speaker clients were deployed at commit
59f06da with persistent renderers enabled. HOME and all clients reported ready;
a live 404 verified HOME request logging. Nix ran all 19 Linux renderer tests.
Playback, cross-speaker synchronization and the five-minute idle period still
need a real listening check. HOME events were backed up before restarting.


Deployed from this repository to `octopi` as the container `nexus-audio-home-1`:
host networking, restarts unless stopped. The dashboard, with the TV code for
phone pairing, is at `http://192.168.1.81:32127/`.

On 2026-12-03 HOME and the song store were updated to `55cacb3` for play history.
Both reported healthy and HOME reached the store history endpoint. Automated
tests passed; on a real group playback the stored Bella Ciao track recorded one
play after passing the threshold. A muted-leader correction was then deployed
in HOME `5fc818d`; its group-audibility logic passed automated tests but has not
yet been verified in a real muted-leader playback. The recorded play survived
the HOME restart. The prior HOME release `55cacb3` and store release `b398805`
were retained for rollback. HOME event
logs were saved under `~/nexus-audio/event-log-backups/` before the update.

Earlier on 2026-12-03 HOME `a147739` deployed healthy. `/`, `/app.js` and `/style.css`
returned HTTP 200; `/api/state` reported a pairing code present, no error and
the three configured clients. The user later reported normal playback;
receiver recovery after an actual outage remains untested.
The previous HOME release was `351cdb4`; the later deployment pruned it. The
event log was saved on the host under `~/nexus-audio/event-log-backups/` before the
restart; keep those logs out of the repository.

```powershell
pwsh scripts/deploy.ps1 -Service home -Target octoprint
```

The volume `nexus-audio_home-data` (`/data`) holds the pairing state and
`home-config.json`. The first deploy copies
`home/home-config.example.json` into an empty volume. Later deploys leave the
file alone. The dashboard can change settings of existing clients, but cannot add,
remove or re-address them in the checked source. Removing the volume unpairs HOME.
Pairing state from older installations was not copied.

HOME's saved screen and device IDs stayed the same across a container restart
(2026-11-29, hashes compared). The code on the dashboard changes about every
5 minutes and is only for linking. Whether the phone can reconnect after a
restart without a new code is not verified.

HOME needs only TCP 32127 inbound; pairing by TV code connects out to YouTube.
It does not start the cast library's DIAL server, so 3000/TCP and 1900/UDP are
not used and the phone does not find HOME by itself.

Checked on 2026-11-29: clean build, healthy with a pairing code, no error,
`/data` identical after a container restart, dashboard reachable from INTELI7, and
both adapters answered the container on 32129. About 75 MiB of memory when idle.
The other containers kept their IDs and start times. The phone then paired with
a TV code. The [first cast](measurements/2026-11-29-first-cast-home-container.md)
started on both speakers with bad sync. Later playback was accepted by ear (see
the deployment notes); host reboot recovery was not verified.

Stop, on `octopi`: `docker stop nexus-audio-home-1`.

The lab HOME on INTELI7 was run by hand. Its folders are now in
`Code\multiroom_cleanup`; the command has not been run since the move. Do not use
it together with the container:

```powershell
node "$HOME\Code\multiroom_cleanup\nexus-native-sync-m51\start-isolated-home.mjs" "$HOME\Code\multiroom_cleanup\nexus-home-isolated-m51" --native
```

The dashboard's **Events** list shows what HOME saw, newest on top, with one column for HOME and
one per speaker. The clock entries are the last part of the HOME column. It shows phone
actions, each command to a speaker with its duration, speaker state changes,
slow or missing replies, and whether the clock server answers. HOME asks each
selected speaker for `/status` every 3 s. When `NEXUS_CLOCK_PROBE` is set, it
also sends a clock request at that interval; slow rounds do not overlap.
That adds a little load on the speakers, also during playback. The clock entries
are HOME's view; the clock server logs no requests. The list is kept in memory
(200 events per source), so a HOME restart clears it. It is also at `/api/log`.

HTTP failure records in HOME container logs include the method, path, status or
speaker action, and available error causes. Incoming failure IDs match dashboard
events. Query strings and request bodies are omitted. Container log retention
depends on Docker logging configuration. The Compose configuration sets the
Docker local logging driver to three files of 10 MiB per NEXUS service; the
limit takes effect when each service is next recreated. Existing containers
may still use the host journal until then. HOME deployments save the event log before restarting
and keep the two newest saved event logs after a successful deployment.

## Clock server

Deployed from this repository to `octopi` on 2026-11-29 as the container
`nexus-audio-clock-1` (host networking, restarts unless stopped). Native
playback needs it. [First measurement](measurements/2026-11-29-clock-on-octopi.md).
Behavior after a reboot has not been tested.

Deploy the current commit (`octoprint` is the SSH alias for `octopi` on INTELI7;
use PowerShell, because Git Bash's SSH was refused):

```powershell
pwsh scripts/deploy.ps1 -Service clock -Target octoprint
```

For either service, the script builds `release/nexus-<service>/` from the commit
and copies it to `~/nexus-audio/releases/<service>/<commit>/` with `COMMIT` and
`FILES.sha256`. It checks the hashes on the host, restarts only that service and
adds a line to `~/nexus-audio/deployments.log`. It then deletes that service's
older release folders and images, keeping the two newest commits in that log
(`scripts/prune-releases.sh`). Volumes and other containers are not touched.
The older clock release layout `releases/<commit>/` is not removed by this
cleanup. Do not edit files on the host.
To roll back, check out an earlier commit that contains the script and run it
again.

At the last recorded check the clock had been deployed by the earlier
`deploy-clock.ps1`, with its release in `~/nexus-audio/releases/<commit>/`.

Status and stop, on `octopi`:

```sh
docker ps --filter label=com.docker.compose.project=nexus-audio
docker stop nexus-audio-clock-1
```

The old server in `octopi-buster` must stay stopped: both use UDP 48790 on the
host network.

NixOS settings, including the firewall, belong to the separate `nixos-config`
repository.

## Song store

The optional `song-store` service keeps audio and `library.sqlite` together in
the persistent Docker volume `nexus-audio_song-store-data`. Clients probe TCP
32130 and read stored audio directly; on a failed lookup they use YouTube. HOME
does not forward audio. The HTTP service is for a trusted LAN and has no
authentication, including its endpoint for recording play events. If the store
fails after a successful lookup, that prepare can still fail. HOME asks the store to cache the current and next queued tracks. One background
download runs at a time; it uses the pinned yt-dlp and `bestaudio`. Playback
does not wait for the background download. Audio files and incomplete downloads share a 2 GiB limit; an
individual song is capped at 100 MiB. The store protects the current and next
tracks and files being streamed. When space is needed, it deletes the eligible
file with the highest age / (1 + log2(1 + completed plays)), using the storage
date for songs never played. It keeps metadata and play history after eviction.
Failures leave playback to the existing YouTube fallback.

### Archive on INTELI7

A Garage node (`dxflrs/garage`, Compose project `nexus-s3archive`) keeps the
store's songs and dated database copies in Docker volumes. Docker Desktop's disk
is at `D:\Docker`, moved there on 2026-12-14. It
runs only while INTELI7 is awake with Docker Desktop started; the store catches up
afterwards. Install it from committed code, then restart the store:

```powershell
pwsh scripts/deploy-s3archive.ps1 -StoreTarget octoprint
```

```powershell
pwsh scripts/deploy.ps1 -Service song-store -Target octoprint
```

Its keys are in `.home-state/s3archive/` in this repository and in
`~/nexus-audio/store-s3archive.env` on octopi. Traffic is plain HTTP on the LAN,
and the port is open to the whole LAN. Losing the octopi volume loses no
archived song; restoring the database means copying the newest
`catalog/library-<date>.sqlite` back, which has not been rehearsed.

HOME counts one group play after 80% of a song has been reported playing, using
a fresh reporting speaker’s observations. Any selected speaker can confirm a
start, and HOME switches its reporting reference when observations stop. Pause, seek, mute and observation gaps do not count;
reports are sampled about once per second, so the count is approximate and cannot
prove anyone heard the audio. The recorded time is when the threshold was crossed.
A HOME restart loses an unfinished listening session. Completed events wait in
HOME's persistent `/data/play-history/play-outbox.json` during a store outage and
are retried with an idempotent event ID. The store records events even for songs
not yet in its audio library. Query `GET /songs/<video-id>/plays` on port 32130
for the count and timestamps. Do not commit the outbox or listening history.

The dashboard shows the number of stored songs and the space used out of the
limit. HOME reads them from `GET /stats` on port 32130 and serves them as
`/api/store`. Opening that card lists the stored songs, the current and
next ones first and the rest most recently played first: HOME reads `GET /songs`
from the store and serves it as `/api/store/songs`.
Choosing a song there posts its ID to `/api/store/play`, which plays it over the
phone's choice; the last command wins. A song in the phone's queue is a jump in
that queue. After any other song the queue goes on, and Previous returns to the
interrupted song. What the phone shows for such a song has not been tested. The
list's height is dragged with the handle below it and kept in the browser.

Deploy committed source with `pwsh scripts/deploy.ps1 -Service song-store -Target
octoprint`. Import a downloaded audio file and its yt-dlp info JSON with
`pwsh scripts/import-song.ps1 -Target octoprint -AudioFile <audio> -MetadataFile
<info.json>`. Import verifies the copied audio hash and refuses duplicates and
files larger than 100 MiB. Keep an eye on host disk space: this is not a total
library size limit. The metadata includes the YouTube video ID, title, artist,
album, duration and artwork URL where available; artwork is not downloaded.
Do not commit audio, metadata dumps, database files or logs.

On 2026-12-03, song-store `b398805` was deployed healthy to Octopi and the
same commit installed on INTELI7 and THINKPAD; both adapters reported ready.
The imported test song `Jl2Ef5BMiZg` returned HTTP 200 on both machines. A
silent prepare logged the store as source on each: 2.97 s INTELI7, 3.12 s
THINKPAD. These are single measurements with no comparison. The user later
reported that the track played fine; acoustic synchronization was not measured.
The database and audio are not backed up.

On 2026-12-03 HOME and the store were updated to `9e4580f`. Both reported
healthy; the previous HOME `5fc818d` and store `55cacb3` were retained for
rollback. The pinned yt-dlp reported version 2026.11.23. A manual cache request
for a previously heard track completed and its audio returned HTTP 200. The
1 GiB limit and eviction were exercised with small automated fixtures, not a
full real disk. A live group test then cached the current and queued tracks; all three
speakers sent progress reports and HOME advanced to the next track. Their
preloads used YouTube because they began before the store download finished.
Reference failover and the real 1 GiB limit have not been tested on hardware. HOME's prior event log is in `~/nexus-audio/event-log-backups/`.

## Dashboard over HTTPS

`pwsh scripts/deploy.ps1 -Service https -Target octoprint` serves the dashboard at
`https://192.168.1.81`. A phone trusts it after installing the host's
`~/nexus-audio/https/ca.crt` as a CA certificate; Chrome can then install the
dashboard as an app. The certificate lasts five years.
