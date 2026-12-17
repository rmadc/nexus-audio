# History

Detailed snapshots: [issue investigations](history-known-issues-2026-12-02.md),
[roadmap and ALSA tests](history-roadmap-2026-12-02.md), and
[deployment notes](history-deployments-2026-11-30.md), and
[operations notes](history-operations-2026-12-17.md). These are historical,
not instructions or a current status report.

Before Git, work was delivered as numbered ZIP releases and patches. Early
dates come partly from file timestamps (2026).

| When | Step |
|---|---|
| ~30 Oct | A first coordinator and a TV-code pairing probe |
| ~30–31 Oct | HOME v2 with a Chromium player: HOME-driven sync correction, graphs, calibration, volume, mute, rejoin, dashboard revisions |
| 31 Oct | Clock lab: standalone `NCLK1` clock exchange |
| ~1 Nov | Native WASAPI renderer. M28: both PCs sounded synchronized |
| ~1 Nov | M42.1: two-PC playback and stop over HTTP. M43: scheduled-task install on both PCs |
| Nov | M44–M51: installers, registration, an isolated test HOME. Much of this was tested only with mocks |
| 29 Nov | First real ReVanced → HOME → two native speakers playback, after observation forwarding was enabled |
| 29 Nov | Repository created. The need to keep the old system running alongside was dropped |

## Removed Chromium backend

The first version played through a Chromium player, with HOME correcting
playback rate and position. The user found its sync loose, inconsistent and
sometimes drifting. The cause was not measured. The native client replaced it.
Its code was removed from HOME after v0.1.0; Git has it. Chromium could return
later as an optional backend.
