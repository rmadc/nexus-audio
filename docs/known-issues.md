# Known issues and verification gaps

This is a working list, not a live health report. Dates describe the last
recorded evidence; inspect the installed systems before relying on it. Earlier
issue numbers and detailed investigations are preserved in the
[historical issue log](history-known-issues-2026-12-02.md).

## Playback and synchronization

- **Acoustic synchronization is unmeasured.** The user judged the group in sync
  by ear. A renderer's phase error is relative to its own target and does not
  measure the audible offset between speakers. INTEL previously had large phase
  spikes; its cause was not proven. See the [cast record](measurements/2026-11-29-first-cast-home-container.md).
- **Slow starts:** preparing a new song has taken several seconds. The figures
  depend on the song, network and `yt-dlp`; see historical item 4.
- **START failure:** one start failed at commit for an unknown reason; later
  logging had not captured a recurrence (historical item 5).
- **Per-speaker mute:** the dashboard mute failed in one 2026-11-30 test; the
  cause was not established. Whether the current design fixes it is unverified.
- **Controller loss:** when observation forwarding is configured, the client has
  a 15-second HOME-loss timeout, and the renderer exits when its adapter's input
  closes. HOME-loss behavior has not
  been tested on the speakers; a stuck adapter is a separate case.
- **Adapter restart:** HOME ignored a restarted adapter's observation sequence
  during one song, delaying a speaker's rejoin (historical item 6f-restart). The current
  source still rejects lower sequence numbers in the same epoch; a real restart
  retest is needed to establish the behavior on the installed version.
- **Phone progress:** the ReVanced progress bar was reported to move beyond the
  screen; it was not reproduced or diagnosed.
- **Other unconfirmed scenarios:** automatic next song, phone position after a
  song change, Windows standby, fresh-PC installation, speaker rollback and a
  Linux host reboot. See [operations](operations.md) and [README](../README.md).

## Network and services

- **Receiver after an outage:** restart logic was written on 2026-12-02 and
  unit-tested, but has not been tested with a real outage. On 2026-12-03,
  HOME was running and healthy at image commit `351cdb4`, which predates the
  fix at `fd75ca6`; the fix was not in that deployed commit. Subsequent source
  changes also keep receiver and pairing errors separate, with mock-receiver
  HTTP coverage; neither change has been deployed or verified in a real outage.
- **Router IPv4 failure:** on 2026-12-02 packets from `octopi` to `raptop` were
  lost until a router reboot. Evidence points to router forwarding state, but
  the underlying cause is unknown; historical item 11d has the observations.
- **HOME healthcheck:** it depends on a pairing code and receiver state. Its
  behavior without internet was not tested; Docker does not restart a container
  solely because it becomes unhealthy.
- **Client addresses:** HOME configuration uses fixed client URLs; the dashboard
  cannot add, remove or re-address clients in the checked source. See the
  [roadmap](roadmap.md) for desired improvements.

## Packaging, security and maintenance

- The Windows deployment script builds and installs the renderer, but expects
  the client folder and scheduled task to exist. Fresh installation and rollback
  on a speaker have not been verified.
- The historical documentation reported no CI job; verify current CI before
  depending on one. Renderer version strings were also inconsistent.
- HOME's API has not had a security review; `/api/state` exposes the pairing
  code to devices that can reach it. Client commands and `NCLK1` are also
  unauthenticated. Use the system on a trusted network.
- `npm ci --omit=dev` reported five vulnerabilities on 2026-11-29. That is a
  historical result, not a current audit.
