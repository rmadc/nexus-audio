# Operations: the installed setup

HOME, the clock server and the speakers' client files come from this repository.
The speaker folders began as an earlier **lab installation**. Inspect the
machines before relying on this document.

`pwsh scripts/status.ps1`, run in PowerShell, shows the deployed commits and
how they differ from HEAD. It only reads.

Nexus has no users yet, so its services may restart at any time. A test that
leaves audio playing must stop it.

## Machines

| Machine | Role | Network |
|---|---|---|
| `octopi` | Linux host: NixOS, Docker. Runs HOME and the clock | Wired, `192.168.1.81` |
| INTELI7 | Speaker, development PC. Windows | Wired, `192.168.1.37` |
| THINKPAD | Speaker. Windows | Wi-Fi, `192.168.1.38` |
| `raptop` | Speaker laptop, NixOS x86_64. In HOME as `RAPTOP` | Wi-Fi, `192.168.1.43` |
| TAPEPI | Speaker, NixOS aarch64 | `192.168.1.45` |
| BEDDY | Speaker, Raspberry Pi 2 B, 32-bit Arm | `192.168.1.47` |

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
| `nexus-debian-armhf` | BEDDY | Base image digest and snapshot date in `ci/build-debian.sh` |

The Windows runner image is updated by GitHub, so its compiler is not pinned.
Each artifact records its commit and file hashes, and GitHub keeps it for 90
days; push or re-run the workflow to build an older commit again. A deploy
downloads the artifact of the current commit with the GitHub CLI and refuses a
commit without a green build. To install on every speaker at once:

```powershell
pwsh scripts/deploy-all-speakers.ps1
```

HOME, the song store and the clock server are still built on their host.

## Speaker PCs

- Folder: `%USERPROFILE%\Code\nexus-wasapi-lab`. The adapter files,
  `client.json` and the renderer `bin\nexus-live-wasapi.exe` come from this
  repository. `installed.json` records the commit and hashes.
  `deploy-speaker-windows.ps1` installs the renderer [CI built](#builds).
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
pwsh scripts/deploy-speaker-windows.ps1 -ClientId INTELI7
```

```powershell
pwsh scripts/deploy-speaker-windows.ps1 -ClientId THINKPAD -Target thinkpad
```

Windows did not always resolve `thinkpad`. Then connect by address; the host key
must still match the one stored for that name:

```powershell
pwsh scripts/deploy-speaker-windows.ps1 -ClientId THINKPAD -Target ra@192.168.1.38 -HostKeyAlias thinkpad
```

Add `-Rollback` to restore the files the last install replaced (kept in
`nexus-backups\` in the client folder). The install refuses a client ID that
differs from the PC's current one. It stops the adapter and any
running renderer, then restarts the adapter task.

## Linux speaker

```powershell
pwsh scripts/deploy-speaker-linux.ps1 -ClientId RAPTOP -Target raptop
```

The script makes a release from the commit, with the pinned `yt-dlp` and the
runtime [CI built](#builds). On a NixOS speaker it fetches the public packages,
imports CI's store paths, and `apply-client.sh` checks the hashes, installs into
`~/nexus-client` of the service's user and restarts `nexus-adapter`.
`installed.json` records the commit, hashes and Nix store path. Add `-Rollback`
to restore the previous install. The service and other system settings come
from [NixOS settings](raptop-nixos.md). A speaker without Nix (BEDDY)
gets `apply-client-debian.sh` instead, with the renderer built for its own
distribution and the system's Node, FFmpeg and Python. Every installer fails unless the
running adapter reports the installed commit.
Without the service, an install only copies files. The adapter logs to the
journal (`journalctl -u nexus-adapter`); renderer logs are in
`~/nexus-client/logs/`. Successful installs retain two client backups and two copied releases.

## HOME

Deployed from this repository to `octopi` as the container `nexus-audio-home-1`:
host networking, restarts unless stopped. The dashboard, with the TV code for
phone pairing, is at `http://192.168.1.81:32127/`.

```powershell
pwsh scripts/deploy-server.ps1 -Service home -Target octoprint
```

The volume `nexus-audio_home-data` (`/data`) holds the pairing state and
`home-config.json`. The first deploy copies
`home/home-config.example.json` into an empty volume. Later deploys leave the
file alone. The speaker list is changed with `PUT /api/clients`. Removing the volume unpairs HOME.
Pairing state from older installations was not copied.

HOME's saved screen and device IDs stayed the same across a container restart
(2026-11-29, hashes compared). The code on the dashboard changes about every
5 minutes and is only for linking. Whether the phone can reconnect after a
restart without a new code is not verified.

HOME needs only TCP 32127 inbound; pairing by TV code connects out to YouTube.
It does not start the cast library's DIAL server, so 3000/TCP and 1900/UDP are
not used and the phone does not find HOME by itself.

Stop, on `octopi`: `docker stop nexus-audio-home-1`.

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
pwsh scripts/deploy-server.ps1 -Service clock -Target octoprint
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
pwsh scripts/deploy-server.ps1 -Service song-store -Target octoprint
```

Its keys are in `.home-state/s3archive/` in this repository and in
`~/nexus-audio/store-s3archive.env` on octopi. Traffic is plain HTTP on the LAN,
and the port is open to the whole LAN. Losing the octopi volume loses no
archived song; restoring the database means copying the newest
`catalog/library-<date>.sqlite` back, which has not been rehearsed.

HOME counts one group play after 80% of a song has been reported playing, using
a fresh reporting speaker's observations. Any selected speaker can confirm a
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

Deploy committed source with `pwsh scripts/deploy-server.ps1 -Service song-store -Target
octoprint`. Import a downloaded audio file and its yt-dlp info JSON with
`pwsh scripts/import-song.ps1 -Target octoprint -AudioFile <audio> -MetadataFile
<info.json>`. Import verifies the copied audio hash and refuses duplicates and
files larger than 100 MiB. Keep an eye on host disk space: this is not a total
library size limit. The metadata includes the YouTube video ID, title, artist,
album, duration and artwork URL where available; artwork is not downloaded.
Do not commit audio, metadata dumps, database files or logs.

## Dashboard over HTTPS

HTTPS is not part of this repository. The `gateway` stack in
[homelab-compose](https://github.com/rmadc/homelab-compose) serves the dashboard
at `https://nexus.ra.mad` and passes requests to HOME on port 32127. HOME accepts
changes only from its own page, so the gateway must keep the `Host` header.
