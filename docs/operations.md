# Operations: the setup as installed on 2026-11-29

Except for the HOME container and the clock server, this describes the **lab
installation**, which does not come from this repository. Inspect the machines
before relying on it.

## Machines

| Machine | Role | Network |
|---|---|---|
| `octopi` | Linux host: NixOS, Docker. Runs HOME and the clock | Wired, `192.168.1.81` |
| INTEL | Speaker, development PC, Jenkins lab. Windows 11 Home | Wired, `192.168.1.37` |
| THINKPAD | Speaker. Windows 11 Pro | Wi-Fi, `192.168.1.38` |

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

- Folder: `%USERPROFILE%\Code\nexus-wasapi-lab`.
- Scheduled tasks `NexusNativeSyncAdapter` and `NexusNativeSyncAgent` run in the
  interactive session and start at logon.
- `yt-dlp` and `ffmpeg` come from WinGet.
- Health: `http://localhost:32129/preflight`.
- Renderer log: `logs\m28-stream-<computername>.log`.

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

HOME needs only TCP 32127 inbound; pairing by TV code connects out to YouTube.
It does not start the cast library's DIAL server, so 3000/TCP and 1900/UDP are
not used and the phone does not find HOME by itself.

Checked on 2026-11-29: clean build, healthy with a pairing code, no error,
`/data` identical after a container restart, dashboard reachable from INTEL, and
both adapters answered the container on 32129. About 75 MiB of memory when idle.
The other containers kept their IDs and start times. Phone pairing, playback and
a host reboot are not verified.

Stop, on `octopi`: `docker stop nexus-audio-home-1`.

The lab HOME on INTEL was run by hand. Do not use it together with the container:

```powershell
node "$HOME\Code\nexus-native-sync-m51\start-isolated-home.mjs" "$HOME\Code\nexus-home-isolated-m51" --native
```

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
adds a line to `~/nexus-audio/deployments.log`. Do not edit files on the host.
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
