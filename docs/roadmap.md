# Roadmap

## First release: basic playback, organized and documented

Scope: cast from the phone, synchronized start on both speakers, stop, switch
songs, play the next queued song automatically, and control volume. The
dashboard only needs speaker status, selection and volume. Per-speaker delay is
a configuration value that is verified to work. No pause, resume or seek.

| # | Step | Done when |
|---|---|---|
| 1 | Baseline import | The code is in Git and `scripts/check.ps1` passes |
| 2 | Clock server on the Linux host | Done 2026-11-29: both PCs got every reply; [figures](measurements/2026-11-29-clock-on-octopi.md). Lab playback [worked](measurements/2026-11-29-first-playback-new-clock.md) |
| 3 | HOME container | Starts from a clean build, keeps pairing state in a volume, pairs with the phone |
| 3a | Remove Chromium-era code from HOME | Native playback still works on real hardware afterwards |
| 4 | Client configuration and packaging | Clock host, HOME address and client ID come from configuration; one command installs and rolls back a client |
| 5 | One start value | Both clients log the same start value; phase error measured before and after |
| 6 | Fixed delay | A nonzero delay shifts that speaker once, confirmed by measurement |
| 7 | Deploy script (clock done; HOME and clients open) | Refuses uncommitted changes, restarts only Nexus, records the commit and file hashes |
| 8 | Acceptance test | The scope above works on real hardware |

Import first, then change one thing at a time and measure it.

## After basic playback works

- Jenkins checks for this repository, with a native Windows agent. Do not build
  pull requests from forks.
- Automated deployment, with the manual script as fallback.
- A Windows container build agent, as a Jenkins exercise.
- Investigate the INTEL phase error spikes (may move earlier).

## Later, if wanted

Sync graphs and calibration in the dashboard; pause, resume and seek; Chromium
as an optional backend; an ALSA client.
