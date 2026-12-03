# Historical roadmap

Snapshot retained for evidence. It contains superseded instructions and is not a current status report. See the current [known issues](known-issues.md) and [roadmap](roadmap.md).

# Roadmap

## First release: basic playback, organized and documented

Scope: cast from the phone, synchronized start on both speakers, stop, switch
songs, play the next queued song automatically, control volume, pause and
resume. The dashboard only needs speaker status, selection and volume.
Per-speaker delay is a configuration value that is verified to work. No general
seeking. Pause and resume were first left out and added on 2026-11-29 after real
use.

| # | Step | Done when |
|---|---|---|
| 1 | Baseline import | The code is in Git and `scripts/check.ps1` passes |
| 2 | Clock server on the Linux host | Done 2026-11-29: both PCs got every reply; [figures](measurements/2026-11-29-clock-on-octopi.md). Lab playback [worked](measurements/2026-11-29-first-playback-new-clock.md) |
| 3 | HOME container | Starts from a clean build, keeps pairing state in a volume, pairs with the phone. Done 2026-11-29 |
| 3a | Remove Chromium-era code from HOME | Native playback still works on real hardware afterwards. Done 2026-11-30: playback worked on real hardware (user) |
| 4 | Client configuration and packaging | Clock host, HOME address and client ID come from configuration; one command installs and rolls back a client. Scripts and configuration done 2026-11-29; the renderer is built and installed too since 2026-11-29; the scheduled tasks are not packaged |
| 5 | One start value | Both clients log the same start value; phase error measured before and after |
| 6 | Fixed delay | A nonzero delay shifts that speaker once, confirmed by measurement |
| 6a | Speakers stop without a controller (proposed) | Stopping HOME or an adapter during playback silences the speakers within a stated time |
| 6b | Start partway through a song | Both speakers start in sync at a nonzero position, including a cast of a song already in progress |
| 6c | Pause and resume | Phone pause silences both speakers; resume continues from that position in sync |
| 7 | Deploy script (clock, HOME, client scripts and renderer done) | Refuses uncommitted changes, restarts only Nexus, records the commit and file hashes |
| 8 | Acceptance test | The scope above works on real hardware |

Import first, then change one thing at a time and measure it.

## After basic playback works

- Jenkins checks for this repository, with a native Windows agent. Do not build
  pull requests from forks.
- Automated deployment, with the manual script as fallback.
- A Windows container build agent, as a Jenkins exercise.
- Investigate the INTEL phase error spikes (may move earlier).
- Song cache (wanted by the user, 2026-11-30): play a song heard before from a
  stored file instead of `yt-dlp`, so a new song that is not the preloaded next
  one starts sooner. First measure how much sooner a local file prepares.
  Undecided: one cache on each speaker, or one shared cache on the Pi. A Pi
  cache must not make HOME send audio.
  - Proposed policy: first, with no account access, cache every played song
    under a size limit, delete the least recently played first, and keep songs
    played at least twice longer.
  - Wanted: keep liked and playlist songs cached. In five casts on 2026-11-30
    from different places, `listId` was the same `RQ…` value, so it does not
    name the source playlist. In a second run,
    `videoEntry.sourceContainerPlaylistId` held a `PL…` playlist ID for the cast
    from the user's own playlist (taken to be the first, by the requested order).
    The three other casts, including the one asked for from Liked music, had no
    such value. No like status was seen in `params`, `playerParams`,
    `videoEntry` or `eventDetails`; some of their values are opaque. One cast of
    each kind. So a cast can name a source playlist, but likes need another
    source. Options for them,
    later: links to public or unlisted playlists, then read-only sign-in through
    the YouTube Data API (its token stays out of the repository). Not browser
    cookies: they give broad account access. Downloading these before a first
    play would need a background job.

## Later, if wanted

Sync graphs and calibration in the dashboard; seeking; Chromium as an optional
backend.

- Easier speaker management (wanted by the user, 2026-12-02): HOME keeps each
  client's `url` as a fixed IP in `home-config.json` (gitignored, on octopi),
  validated at `home/server.mjs:36`, and has no discovery. After THINKPAD
  changed IP, HOME kept calling the old address, and the deploy command in
  `operations.md` also holds an IP. Wanted, in this order:
  1. Add, remove and re-address a client from the dashboard, with no hand edit
     of the file and no HOME restart. A new URL is checked against
     `/capabilities` before it is saved.
  2. Autodetect: the client announces itself (ID and port) to HOME, or HOME
     finds it by name or mDNS, so an IP change needs no action. Undecided:
     announce from the adapter, or mDNS; the Windows firewall and Wi-Fi
     isolation may block multicast.
  3. Use host names instead of IPs in the example config and deploy commands,
     or give each speaker a DHCP reservation (no code needed, works today).
- Acoustic delay calibration (wanted by the user, 2026-11-30): use the built-in
  microphone of one of the laptops to measure the real delay between speakers,
  as heard, and use it to set each per-speaker delay. The delay stays a manual
  HOME setting applied once and is never fed into the sync loop. The listening
  position affects the result, because sound takes about 3 ms per metre.
  Undecided: the test signal, which laptop listens, and whether HOME applies
  the result or only suggests it.

## ALSA client (started 2026-11-30)

A native speaker on the NixOS laptop `raptop`, on branch `linux-client`. Plain
ALSA without a sound server, on `plughw:0,0` unless `--device` names another.
It takes the sound card for itself.

1. Done: the renderer code is in `client/renderer/`.
2. Done: Linux decoder and pipe link in `client/renderer/linux/`. On `raptop`,
   22 tests passed in a `nix-shell` with `cmake`, `gcc` and `gnumake`. The
   decoder ran stand-in programs, not real `yt-dlp` or `ffmpeg`.
3. Done: `nexus-live-alsa`, with command handling and stream start shared with
   the WASAPI renderer. Muted tests on `raptop` on 2026-11-30, about 38 s each:
   - `default` (shared mixer): 2 periods of 1024 frames, 398 underruns,
     repeated jumps of about 42 ms. Unusable.
   - `plughw:0,0`: no underrun, phase error at most 0.14 ms in the lines read
     before a deliberate 20 ms move, which caused the one mute. Pause and
     restart worked. Estimated clock uncertainty 1.8 ms. It ran without
     real-time priority. Nothing was heard.
   - 200 pings to the clock host during the first test: none lost, average
     11 ms, maximum 213 ms.
   - `yt-dlp` came from nixpkgs (2026.10.26), older than the version the
     Windows speakers pin. Not yet pinned for Linux.
4. Done: the adapter is in `client/adapter/` and picks program names and the
   output from the system. On Linux it reads `NEXUS_CLIENT_DIR` (default
   `~/nexus-client`) and `NEXUS_ALSA_DEVICE`.
   Muted test on `raptop` on 2026-11-30, without HOME: prepare, start, preload,
   pause, resume, the preloaded next song and stop worked through the adapter,
   with no underrun.
Layout cleanup before step 5 (2026-11-30): shared pipe handling and failure log,
the Windows decoder in its own file, flatter client folders, and no more file
playback, test pulse, chime or grid start in the WASAPI renderer. Windows and
Linux tests and muted playback on both passed. Not deployed. Version names such
as `m28-stream` and `home-v2-adapter` remain (known issue 12).

Second cleanup (2026-11-30): both main programs now have the same shape, with
the audio output in its own header and the command line and stream start
shared. The three log-only diagnostics and the `--experimental-scheduler`
switch are gone; the timing estimate behind it, now `queue_estimate.hpp` and
`queue_scheduler.hpp`, is always on. In a muted run on INTEL it was in use in
36 of 38 log lines. The renderer log is shorter: older measurements name
fields it no longer writes. Not deployed; no real device change was tried.

5. Written: `scripts/deploy-client-linux.ps1`, `client/linux/`, the pinned Linux
   `yt-dlp` and the [NixOS settings](raptop-nixos.md). On `raptop`, from
   uncommitted files into a scratch folder: install, reinstall, rollback,
   rejection of a changed release and muted playback under a temporary service
   worked. On 2026-11-30 the settings were applied to `raptop`, and the whole
   deploy script installed `f55c0fb` there.
6. Done: `raptop` was added to HOME on 2026-11-30. It played in the group, and
   the user accepted its volume and judged it in sync by ear. See
   [operations](operations.md).

NixOS settings (the `audio` group, TCP 32129, packages, the service, no sleep)
belong to the `nixos-config` repository.
