# Known issues and verification gaps

Open problems and traps only, not a live health report. Inspect the installed
systems before relying on it. Fixed bugs belong in git history; older item
numbers are in the [historical issue log](history-known-issues-2026-12-02.md).

## Playback and synchronization

- **Acoustic synchronization is unmeasured.** The user judged the group in sync
  by ear. A renderer's phase error is relative to its own target, not to what
  the other speakers play. INTEL once had large, unexplained phase spikes
  ([cast record](measurements/2026-11-29-first-cast-home-container.md)).
- **Slow starts:** a new song can take several seconds, depending on the song,
  network and `yt-dlp` (historical item 4).
- **Phone with the screen off** can drop the cast link; why is unproven. HOME
  keeps playing unless someone taps disconnect, so a phone that leaves the
  network leaves the music on until it is stopped.
- **Sleeping speaker:** THINKPAD sleeps when its lid is closed and nothing
  plays, and HOME cannot wake it (RDP port and Wake-on-LAN tried). HOME waits
  for it once, then stops waiting until it answers again. The phone once showed
  0:00 and ignored updates during such a stall; why is unknown.
- **START failure:** one start failed at commit for an unknown reason
  (historical item 5).
- **Per-speaker mute** from the dashboard failed in one 2026-11-30 test. Whether
  the current design fixes it is unverified.
- **Adapter process:** stopping its scheduled task does not end it.
- **Phone progress:** the ReVanced progress bar was once reported to run beyond
  the screen; not reproduced.
- **Unconfirmed scenarios:** Windows standby, fresh-PC installation, speaker
  rollback and a Linux host reboot. See [operations](operations.md) and
  [README](../README.md).

## Network and services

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
- **Router IPv4 failure:** on 2026-12-02 packets from `octopi` to `raptop` were
  lost until a router reboot; cause unknown (historical item 11d).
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
- Verify current CI before depending on one. Renderer version strings were once
  inconsistent.
- HOME's API has not had a security review; `/api/state` exposes the pairing
  code to devices that can reach it. Client commands and `NCLK1` are also
  unauthenticated. Use the system on a trusted network.
- `npm ci --omit=dev` reported five vulnerabilities on 2026-11-29; not audited
  since.
