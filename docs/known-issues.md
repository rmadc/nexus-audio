# Known issues and verification gaps

Open problems and traps only, not a live health report. Inspect the installed
systems before relying on it. Fixed bugs belong in git history; older item
numbers are in the [historical issue log](history-known-issues-2026-12-02.md).

## Playback and synchronization

- **Acoustic synchronization is unmeasured.** The user judged the group in sync
  by ear. A renderer's phase error is relative to its own target, not to what
  the other speakers play. INTELI7 once had large, unexplained phase spikes
  ([cast record](measurements/2026-11-29-first-cast-home-container.md)).
- **Slow starts:** a new song can take several seconds, depending on the song,
  network and `yt-dlp` (historical item 4).
- **Songs over 10 minutes** outgrow the decoded-audio reservation. Each regrowth
  copies the song under the renderer's lock, which can mute a slow Pi briefly.
- **Joining mid-song** decodes from the song's start. A Pi 1B+ (2x realtime)
  missed HOME's 30 s limit; a Pi 2B decodes at 14x.
- **Phone with the screen off** can drop the cast link; why is unproven. HOME
  keeps playing unless someone taps disconnect, so a phone that leaves the
  network leaves the music on until it is stopped.
- **Sleeping speaker:** THINKPAD sleeps when its lid is closed and nothing
  plays, and HOME cannot wake it (RDP port and Wake-on-LAN tried). HOME waits
  for it once, then stops waiting until it answers again. The phone once showed
  0:00 and ignored updates during such a stall; why is unknown.
- **Deploying TAPEPI:** use `-Target ra@tapepi`. The `tapepi` alias logs in as
  `root`, so a plain deploy installs into `/root/nexus-client`, which no service
  runs, and still reports success.
- **Adapter process:** stopping its scheduled task does not end it.
- **Unconfirmed scenarios:** Windows standby, fresh-PC installation, speaker
  rollback and a Linux host reboot. See [operations](operations.md) and
  [README](../README.md).

## Network and services

- **YouTube changes its cast protocol without notice.** Since December 2026 a
  screen id needs a secret; without it the receiver fails with "Failed to start
  YouTubeApp" (cause "Query string test failed"), or YouTube Music ignores the
  playback state. `home/build/receiver-library-patch.mjs` carries
  [upstream PR #12](https://github.com/patrickkfkan/yt-cast-receiver/pull/12),
  still unmerged; drop it when a release has the fix.
- **After a network outage** HOME restarts its receiver and keeps the queue.
  - If the phone looks connected but nothing plays, restart the HOME container
    and keep the pairing state.
  - A reconnecting phone can start paused music again. Accepted on 2026-12-08.
  - A restart of HOME itself loses the queue until the phone loads a song again.
  - Still open: a skipped queue entry, lag of up to 6 seconds after resume, and
    one case where Play gave no audio but Next did.
- **Slow sends to the phone:** single state updates took up to 2.7 seconds, for
  an unknown reason. HOME sends the position at most every 10 seconds to avoid a
  backlog, and logs slow sends.
- **Age-restricted songs** fail on every speaker and in the song store, which
  are not signed in to YouTube. HOME skips at most two in a row.
- **HOME healthcheck** depends on a pairing code and receiver state. It is
  untested without internet, and Docker does not restart an unhealthy container.
- **Client addresses** are fixed URLs in HOME's configuration; the dashboard
  cannot add, remove or change them. See the [roadmap](roadmap.md).
- **Phone shows `Music Nexus 2`, `3`, ...:** the YouTube Music app numbers a
  screen whose name it already saved under another screen ID, so do not reset
  HOME's pairing state without need. Fix: clear the app's data (not only its
  cache), set **Hide cast button** off again, then link with the TV code.

## Packaging, security and maintenance

- The Windows deployment script builds and installs the renderer, but expects
  the client folder and scheduled task to exist.
- HOME's API has not had a security review; `/api/state` exposes the pairing
  code to devices that can reach it. Client commands and `NCLK1` are also
  unauthenticated. Use the system on a trusted network.
- `npm ci --omit=dev` reported five vulnerabilities on 2026-11-29; not audited
  since.
