# Operations: the setup as installed on 2026-11-29

This describes the **lab installation**, which does not come from this
repository. Inspect the machines before relying on it.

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

It last ran by hand inside `octopi-buster` and was stopped on 2026-11-29.
Native playback needs a clock server. The container in `compose.yaml` was built
and queried on INTEL, but it has not been built or run on `octopi`.

NixOS settings, including the firewall, belong to the separate `nixos-config`
repository.
