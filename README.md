# Nexus Audio

Multiroom playback controlled from YouTube Music ReVanced. You cast from the
phone, and several speakers play the same song in sync.

## Status

**HOME and the clock server deploy to the Linux host. The Windows clients do not
deploy yet.** The code was copied from a working lab setup. In that setup,
ReVanced → HOME → two Windows speakers played once on 2026-11-29 (user report).
From this repository, the clock server has served that lab playback. The HOME
container runs on the host and offers a pairing code; **phone pairing and
playback with it are not verified**. Read [known issues](docs/known-issues.md)
first.

## Components

| Component | Folder | Runs on | Job |
|---|---|---|---|
| HOME | [`home/`](home/) | Linux host, Docker | Phone pairing, queue, playback state, dashboard, tells speakers what to play and when |
| Clock server | [`clock/`](clock/) | Linux host, Docker | Gives all speakers one time reference (`NCLK1` over UDP) |
| Windows client | [`client/windows/`](client/windows/) | Each speaker PC, natively | `agent/`: receives commands and controls playback. `renderer/`: plays audio through WASAPI and keeps it in sync |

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
| `node` | HOME syntax check; Node tests with mocked clients and agents |
| `renderer` | Windows build of the renderer and its C++ tests |
| `clock` | Docker build of the clock server |

**A pass does not prove that audio, phone pairing or synchronization work.**

## Documentation

- [Architecture](docs/architecture.md)
- [Known issues](docs/known-issues.md)
- [Roadmap](docs/roadmap.md)
- [Operations: the setup as installed today](docs/operations.md)
- [Measurements](docs/measurements/)
- [History](docs/history.md)
- [Decision records](docs/adr/)
- [Where the imported files came from](docs/provenance/README.md)
- [Original handoff](docs/handoffs/INDEX.md)

## License

No license has been chosen. The code is visible, but no permission to reuse it
is granted.
