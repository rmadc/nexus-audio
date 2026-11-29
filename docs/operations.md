# Operations: the setup as installed on 2026-11-29

Except for the clock server, this describes the **lab installation**, which does
not come from this repository. Inspect the machines before relying on it.

## Machines

| Machine | Role | Network |
|---|---|---|
| `octopi` | Linux host: NixOS, Docker. Planned home of HOME and the clock | Wired, `192.168.1.81` |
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

Run by hand on INTEL:

```powershell
node "$HOME\Code\nexus-native-sync-m51\start-isolated-home.mjs" "$HOME\Code\nexus-home-isolated-m51" --native
```

## Clock server

Deployed from this repository to `octopi` on 2026-11-29 as the container
`nexus-audio-clock-1` (host networking, restarts unless stopped). Native
playback needs it. [First measurement](measurements/2026-11-29-clock-on-octopi.md).
Behavior after a reboot has not been tested.

Deploy the current commit (`octoprint` is the SSH alias for `octopi` on INTEL):

```powershell
pwsh scripts/deploy-clock.ps1 -Target octoprint
```

The script builds `release/nexus-clock/` from the commit and copies it to
`~/nexus-audio/releases/<commit>/` with `COMMIT` and `FILES.sha256`. It checks
the hashes on the host and adds a line to `~/nexus-audio/deployments.log`.
Do not edit files on the host. To roll back, check out an earlier commit that
contains the script and run it again.

Status and stop, on `octopi`:

```sh
docker ps --filter label=com.docker.compose.project=nexus-audio
docker stop nexus-audio-clock-1
```

The old server in `octopi-buster` must stay stopped: both use UDP 48790 on the
host network.

NixOS settings, including the firewall, belong to the separate `nixos-config`
repository.
