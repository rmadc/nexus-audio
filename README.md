# Nexus Audio

Multiroom playback controlled from YouTube Music ReVanced. You cast from the
phone, and several speakers play the same song in sync.

## Status

**HOME, the clock server and the Windows client scripts deploy from this
repository.** The code was copied from a working lab setup. In that setup,
ReVanced → HOME → two Windows speakers played once on 2026-11-29 (user report).
The phone has paired with the HOME container on the Linux host. **Good playback
with this HOME is not verified**: the one cast tried so far failed, with the
speaker adapters still pointing at the old HOME, and HOME crashed. The crash is
fixed; no cast has been tried since. The renderer is not yet built or installed
from here. Read [known issues](docs/known-issues.md) first.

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
