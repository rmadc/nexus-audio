# Nexus Audio

Multiroom playback controlled from YouTube Music ReVanced. You cast from the
phone, and several speakers play the same song in sync.

## Status

**v0.1.0 works on one home setup** (2026-11-30): a Linux host running HOME and
the clock server, and two Windows speaker PCs. All three parts are built and
installed from this repository. Playback was judged by one listener by ear, not
measured acoustically.

Limits of this release:

- **No tested install on a new PC.** `deploy-speaker-windows.ps1` updates a speaker whose
  client folder and scheduled task already exist. The task installer is not part
  of the release it builds.
- **Manual requirements.** Each speaker needs Node.js and `ffmpeg` (versions not
  pinned). The PC that deploys needs PowerShell 7 and a signed-in GitHub CLI: it
  installs what GitHub Actions built from the commit.
- **One network is built in.** Addresses and client IDs are in
  `client/client-config.json` and `home/home-config.example.json`.
- **Rollback** was not run on a speaker, and not across the current adapter and
  renderer design. A reboot of the Linux host is untested.
- **Not confirmed on speakers:** automatic next song, speakers stopping after
  they lose HOME, the phone's time position on a song change, and muting one
  speaker from the dashboard.
- Source only: no built files are attached.

Read [known issues](docs/known-issues.md) for details and historical evidence.

## Components

| Component | Folder | Runs on | Job |
|---|---|---|---|
| HOME | [`home/`](home/) | Linux host, Docker | Phone pairing, queue, playback state, dashboard, tells speakers what to play and when |
| Clock server | [`clock/`](clock/) | Linux host, Docker | Gives all speakers one time reference (`NCLK1` over UDP) |
| Windows client | [`client/windows/`](client/windows/) | Each speaker PC, natively | Windows launcher and install scripts. Shared settings are in [`client/client-config.json`](client/client-config.json) |
| Adapter | [`client/adapter/`](client/adapter/) | Each speaker PC, natively | Receives commands from HOME and controls the renderer. Windows and Linux |
| Renderer | [`client/renderer/`](client/renderer/) | Each speaker PC, natively | Plays audio and keeps it in sync. WASAPI on Windows, ALSA on Linux |
| Linux client | [`client/linux/`](client/linux/) | A NixOS speaker, natively | Package, start script and installer. Installed on one laptop from branch `linux-client`; judged in sync by ear, not measured ([operations](docs/operations.md#linux-speaker), [settings](docs/raptop-nixos.md)) |

## Check the code

Requirements: PowerShell 7, Node.js, Visual Studio Build Tools 2022 (C++),
CMake and Docker. From the repository root:

```powershell
pwsh scripts/check.ps1
```

To run some checks only:

```powershell
pwsh scripts/check.ps1 -Only node,renderer
```

| Check | What it covers |
|---|---|
| `docs` | Each source file in `home/` and the shared renderer headers has a row in [Code layout](docs/architecture.md#code-layout), and each row has a file |
| `node` | HOME syntax check; Node tests with mocked clients |
| `renderer` | Windows build of the renderer and its C++ tests |
| `clock` | Docker build of the clock server |

**A pass does not prove that audio, phone pairing or synchronization work.**

## Documentation

- [Architecture](docs/architecture.md)
- [Known issues](docs/known-issues.md)
- [Roadmap](docs/roadmap.md)
- [Operations: the installed setup](docs/operations.md)
- [Measurements](docs/measurements/)
- [History](docs/history.md)
- [Decision records](docs/adr/)
- [Where the imported files came from](docs/provenance/README.md)
- [Original handoff](docs/handoffs/INDEX.md)

## License

No license has been chosen. The code is visible, but no permission to reuse it
is granted.
