# Operations: the installed setup

HOME, the clock server and the speakers' client files come from this repository.
The speaker folders began as an earlier **lab installation**. Inspect the
machines before relying on this document.

## Machines

| Machine | Role | Network |
|---|---|---|
| `octopi` | Linux host: NixOS, Docker. Runs HOME and the clock | Wired, `192.168.1.81` |
| INTEL | Speaker, development PC, Jenkins lab. Windows 11 Home | Wired, `192.168.1.37` |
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

## Speaker PCs

- Folder: `%USERPROFILE%\Code\nexus-wasapi-lab`. The adapter files,
  `client.json` and the renderer `bin\nexus-live-wasapi.exe` come from this
  repository. `installed.json` records the commit and hashes.
  `deploy-client.ps1` builds the renderer on the PC that runs it, so that PC
  needs CMake and the MSVC build tools.
- On 2026-11-30 the lab files, old renderer builds, all but the two newest
  backups and, on THINKPAD, all but the two newest folders in
  `~\nexus-audio\client-releases\` were moved, not deleted, into the folder
  `archive-20261130` there; its `MOVED.txt` lists them. Both adapters answered
  `/status` afterwards; no new playback was checked. Installs do not remove old
  backups or release folders. On THINKPAD, `nexus-trigger-receiver.ps1` and a
  request file stay for the old lab task `NexusNativeSyncPlay`. That task, and
  `Nexus MPV Lab ThinkPad`, which runs from another folder, were left as they
  were.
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
- Renderer log: `logs\m28-stream-<computername>.log`, overwritten at each new
  song. Failures are kept in `logs\renderer-errors.log`. Adapter output and
  exits are in `logs\m43-adapter.log`.

The HOME address, clock host and known client IDs are in
`client/client-config.json`. Install the current commit, on INTEL:

```powershell
pwsh scripts/deploy-client.ps1 -ClientId INTEL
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

HOME `4a454bd`, without the browser code, was deployed on 2026-11-30. The
previous release on the host is `cb2ccef`. HOME was healthy and both adapters
were idle afterwards. The user then reported that all works.
Later that day HOME `5075afa`, which allows a start with one speaker, was
deployed; `4a454bd` is now the previous release. The user then reported that
all works.

Installed on 2026-11-30: both speakers at `988432b` (branch `linux-client`);
both installs reported ready. INTEL then played in sync. THINKPAD stayed idle
during that song (known issue 6f) and joined after the next song command. A
headphone test then worked (user). Remote desktop, standby and battery were
not tried on this version.

Installed on 2026-11-30: both speakers at `bc3b817`; both adapters reported
ready. No playback or device change was tried afterwards. The first try, at
`61400ac`, failed after copying the files and left both adapters stopped.

Installed on 2026-11-29: both speakers at `23987f9` and HOME at `61ecb4b`, with the renderer (silent
prepares only, no cast; see known issues 4 and 4a). Run the deploy script from
PowerShell: from Git Bash its `tar` step fails. Earlier at `17e183b`, a muted
test on each then played, paused and restarted at 100, 30 and 200 s without a
relaunch: pause took about 0.45 s, a reusing prepare about 0.33 s and `startAt`
about 0.5 s; INTEL's phase error stayed within 1.1 ms over 26 telemetry lines.
A first prepare took about 5 s. HOME was not part of this test, and nothing was
heard. Install and
rollback were tested earlier on a copy of INTEL's client folder; no rollback was
run on a speaker, and rollback of the renderer is untested. Observations from both speakers
reach the new HOME during playback, but its sync monitor cannot use them (known
issue 3b).

## Linux speaker

`raptop` runs `f55c0fb`, first installed on 2026-11-30. After the install,
`nexus-adapter` was active, and `/preflight` from INTEL reported the renderer,
`yt-dlp`, FFmpeg and the audio device as ready. Rollback of this install has not
been run.

It was added to HOME on 2026-11-30 while music was playing. It joined that song
and followed a later song change. The user accepted the volume with `Master` at
75%; `Master` is the first thing to check if `raptop` is very quiet. Its renderer
logs showed no underrun and no gate mute in 37 telemetry lines. The user judged
it in sync by ear with `RAPTOP` at delay 0, `INTEL` at 20 ms and `THINKPAD` at 0.
That was a short listen; it was not measured.

```powershell
pwsh scripts/deploy-client-linux.ps1 -ClientId RAPTOP -Target raptop
```

The script builds a release from the commit, with the pinned `yt-dlp`. On the
speaker, `apply-client.sh` checks the hashes, builds and tests the renderer with
Nix from that machine's nixpkgs, installs into `~/nexus-client` and restarts the
`nexus-adapter` service. `installed.json` records the commit, hashes, Nix store
path and nixpkgs version. Add `-Rollback` to restore the previous install. The
service and other system settings come from [NixOS settings](raptop-nixos.md).
Without the service, an install only copies files. The adapter logs to the
journal (`journalctl -u nexus-adapter`); renderer logs are in
`~/nexus-client/logs/`. Old releases and backups are not removed.

## HOME

Deployed from this repository to `octopi` as the container `nexus-audio-home-1`:
host networking, restarts unless stopped. The dashboard, with the TV code for
phone pairing, is at `http://192.168.1.81:32127/`.

```powershell
pwsh scripts/deploy.ps1 -Service home -Target octoprint
```

The volume `nexus-audio_home-data` (`/data`) holds the pairing state and
`home-config.json`. The first deploy copies
`home/home-config.example.json` into an empty volume. Later deploys leave the
file alone, so change clients in the dashboard. Removing the volume unpairs HOME.
Pairing state from older installations was not copied.

HOME's saved screen and device IDs stayed the same across a container restart
(2026-11-29, hashes compared). The code on the dashboard changes about every
5 minutes and is only for linking. Whether the phone can reconnect after a
restart without a new code is not verified.

HOME needs only TCP 32127 inbound; pairing by TV code connects out to YouTube.
It does not start the cast library's DIAL server, so 3000/TCP and 1900/UDP are
not used and the phone does not find HOME by itself.

Checked on 2026-11-29: clean build, healthy with a pairing code, no error,
`/data` identical after a container restart, dashboard reachable from INTEL, and
both adapters answered the container on 32129. About 75 MiB of memory when idle.
The other containers kept their IDs and start times. The phone then paired with
a TV code. The [first cast](measurements/2026-11-29-first-cast-home-container.md)
started on both speakers with bad sync. Good playback and a host reboot are not
verified.

Stop, on `octopi`: `docker stop nexus-audio-home-1`.

The lab HOME on INTEL was run by hand. Its folders are now in
`Code\multiroom_cleanup`; the command has not been run since the move. Do not use
it together with the container:

```powershell
node "$HOME\Code\multiroom_cleanup\nexus-native-sync-m51\start-isolated-home.mjs" "$HOME\Code\multiroom_cleanup\nexus-home-isolated-m51" --native
```

The dashboard's **Events** list shows what HOME saw, newest on top, with one column for HOME and
one per speaker. The clock entries are the last part of the HOME column. It shows phone
actions, each command to a speaker with its duration, speaker state changes,
slow or missing replies, and whether the clock server answers. HOME asks each
selected speaker for `/status` and sends the clock server one request every 3 s.
That adds a little load on the speakers, also during playback. The clock entries
are HOME's view; the clock server logs no requests. The list is kept in memory
(200 events per source), so a HOME restart clears it. It is also at `/api/log`.

## Clock server

Deployed from this repository to `octopi` on 2026-11-29 as the container
`nexus-audio-clock-1` (host networking, restarts unless stopped). Native
playback needs it. [First measurement](measurements/2026-11-29-clock-on-octopi.md).
Behavior after a reboot has not been tested.

Deploy the current commit (`octoprint` is the SSH alias for `octopi` on INTEL;
use PowerShell, because Git Bash's SSH was refused):

```powershell
pwsh scripts/deploy.ps1 -Service clock -Target octoprint
```

For either service, the script builds `release/nexus-<service>/` from the commit
and copies it to `~/nexus-audio/releases/<service>/<commit>/` with `COMMIT` and
`FILES.sha256`. It checks the hashes on the host, restarts only that service and
adds a line to `~/nexus-audio/deployments.log`. It then deletes that service's
older release folders and images, keeping the two newest commits in that log
(`scripts/prune-releases.sh`). Volumes and other containers are not touched. The
clock still runs from the older layout `releases/<commit>/`, which this does not
remove. Do not edit files on the host.
To roll back, check out an earlier commit that contains the script and run it
again.

The running clock was deployed by the earlier `deploy-clock.ps1`, so its release
is in `~/nexus-audio/releases/<commit>/`.

Status and stop, on `octopi`:

```sh
docker ps --filter label=com.docker.compose.project=nexus-audio
docker stop nexus-audio-clock-1
```

The old server in `octopi-buster` must stay stopped: both use UDP 48790 on the
host network.

NixOS settings, including the firewall, belong to the separate `nixos-config`
repository.
