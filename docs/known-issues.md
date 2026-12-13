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
- **Phone with the screen off:** on 2026-12-12 the phone's cast link dropped
  seven times, each time with its screen off, and HOME stopped the music and lost
  the queue. In the one case with a matching phone log, the app's connection to
  Google failed with `ERR_QUIC_PROTOCOL_ERROR`; why is unproven. HOME now keeps
  playing unless someone taps disconnect. A phone that leaves the network without
  doing that leaves the music on until it is stopped.
- **Sleeping speaker:** on 2026-12-08 THINKPAD entered Modern Standby with its
  lid closed and dropped off the network. Each `stop` to it waited 30 seconds and
  held every later command, so a song change took a minute. HOME now gives
  `stop` 4 seconds. THINKPAD still sleeps when its lid is closed and nothing
  plays. A TCP connection to its RDP port (3389) woke it only for a few seconds,
  too short for HOME to rejoin it; a Wake-on-LAN magic packet did nothing. With
  it asleep, the other speakers' commands waited 1.5 to 2.5 seconds (tested).
  Since 2026-12-12 HOME waits for it once; after that it still sends it the
  command but does not wait until it answers again.
  The phone showed 0:00 during this and ignored later updates that HOME
  reported as sent; why is unknown.
- **START failure:** one start failed at commit for an unknown reason; later
  logging had not captured a recurrence (historical item 5).
- **Per-speaker mute:** the dashboard mute failed in one 2026-11-30 test; the
  cause was not established. Whether the current design fixes it is unverified.
- **Controller loss:** when observation forwarding is configured, the client has
  a 15-second HOME-loss timeout, and the renderer exits when its adapter's input
  closes. The user saw the music stop when HOME lost the network. On 2026-12-08
  a `docker restart` of HOME mid-song left both reachable speakers idle, because
  a clean shutdown stops them. A crash skips that, and any answer from the new
  HOME resets the speakers' timeout, so HOME now also sends `stop` when it
  starts. Tested with `docker kill` and `docker start` mid-song: both reachable
  speakers were still playing when HOME came back 5 seconds later, and stopped
  within 0.2 seconds of that. A stuck adapter is a separate case.
- **Adapter restart:** HOME ignored a restarted adapter's observation sequence
  during one song, delaying a speaker's rejoin (historical item 6f-restart).
  HOME now forgets the old sequence number when it rejoins a speaker. On
  2026-12-08 INTEL's adapter was killed mid-song and rejoined in about 8 seconds.
  Stopping its scheduled task alone does not end the adapter process.
- **Phone progress:** the ReVanced progress bar was reported to move beyond the
  screen; it was not reproduced or diagnosed.
- **Other unconfirmed scenarios:** Windows standby, fresh-PC installation,
  speaker rollback and a Linux host reboot. See [operations](operations.md) and [README](../README.md).

## Network and services

- **Receiver after an outage:** on 2026-12-08, unplugging Octopi's network
  cable caused receiver session failures. HOME reported the receiver running
  again, but the phone appeared connected while HOME saw no sender or play
  request. The receiver library continued logging missing session parameters
  after that readiness report. Restarting the HOME container with pairing
  state intact restored playback using the existing phone link. A shorter
  interruption did not terminate the receiver and recovered without a restart.
  The library allows failed token refreshes to return successfully and leaves
  the old RPC connection active while resetting shared session parameters.
  In a subsequent outage test, both failed sessions also remained stuck in
  shutdown and the dashboard retained a stale TV code. The patch avoids the
  disconnect message for failed or incompletely started sessions; HOME clears
  the old code on failure and restarts code refresh when the receiver starts.
  During receiver backoff HOME also probes YouTube every five seconds; an
  observed offline-to-online transition triggers an immediate retry. Unrelated
  failures retain the normal backoff.
  The receiver can restore senders during startup without emitting a connect
  event; HOME reconciles the phone count after startup. After one outage test,
  Play did not start audio but Next did; the cause remains unconfirmed.
  The phone later displayed a different track and HOME jumped from queue
  position 16 to 18. Receiver command traces record command names and whether
  the receiving session is active, without recording message payloads.
  Slow outgoing playback-state sends are logged with their elapsed time and
  message names, so delayed phone updates can be distinguished from delayed
  speaker starts.
  On 2026-12-08, position updates generated about once a second took up to
  2.7 seconds to send through the library's serial queue; later track-state
  batches waited up to 11 seconds. A queue that kept only the newest waiting
  state was removed again: it could drop the only update saying that Next was
  available, which the library does not resend.
  A controlled skip also showed HOME emitting the new queue entry with the
  previous track's position before `play()` began. HOME now reports zero for
  that transitional state, or the requested start position when available;
  the phone's behavior with this fix remains to be verified.
  HOME was itself the source of the backlog: it pushed the position to YouTube
  every 900 ms. It now pushes it at most every 10 seconds, and the phone counts
  the time between updates. A short ADB test on 2026-12-08 with two track
  changes showed the right titles, no backward position jump and the phone 0 to
  2 seconds behind HOME. Artwork was not inspected. Single sends still took up
  to 2.7 seconds, for an unknown reason.
  At the last queue entry with
  autoplay off, the phone disables Next; that is expected.
  In a later ADB test the song advanced on its own and the phone stayed within
  3 seconds of HOME. A Pause sent in the same second as that song change did
  nothing: the library acts on Pause only when already playing, and drops it
  while a song starts or resumes. HOME now keeps that Pause. Checked on the
  phone during two song changes and one resume.
  After a pause and resume the phone was once 4 to 6 seconds behind HOME. In
  two more resumes it was at most 4 seconds behind, and the next position update
  brought it within 1 second. The library never reads the response body of its
  sends; whether that slows them is untested.
  Play after an outage was reproduced on 2026-12-08: the receiver returned, but
  its restart had emptied the library's queue, so Play and Next reached HOME and
  did nothing. HOME now keeps the queue and puts it back. This is tested against
  the library only: in a second outage the phone reconnected and loaded the song
  again by itself, so the saved queue was not needed. A restart of HOME itself
  still loses the queue until the phone loads a song again.
  In that second outage two more problems appeared. The reconnect started the
  music although it had been paused. And the phone stayed paused at 0:00 on the
  first song while HOME played the second: a failed token refresh had left the
  library's send queue switched off, so the restarted session received commands
  and never answered. HOME's library patch caused this by throwing from the
  failed refresh. A fresh session now switches the queue on again. In a third
  outage the phone reconnected about 2.5 minutes after the receiver and then
  followed Next, Pause and Play within 2 seconds of HOME. The paused music
  started again on that reconnect too, without anyone touching the phone. The
  user accepted this on 2026-12-08, so it stays.
  Still open: the skipped queue entry and the lag after resume.
  HOME's image build applies targeted fixes to the pinned library. In one outage
  test on 2026-12-08 with those fixes the receiver returned within seconds of
  the network and Next played. HOME logs `receiver-session` begin
  and end calls, their overlap and completion to container stdout; these lines
  contain no receiver identity, pairing code, session token or request URL.
- **Age-restricted songs** fail on every speaker and in the song store, which
  are not signed in to YouTube. HOME now skips a song that no speaker can start,
  at most twice in a row. Seen working with a real restricted song on 2026-12-08.
- **Router IPv4 failure:** on 2026-12-02 packets from `octopi` to `raptop` were
  lost until a router reboot. Evidence points to router forwarding state, but
  the underlying cause is unknown; historical item 11d has the observations.
- **HOME healthcheck:** it depends on a pairing code and receiver state. Its
  behavior without internet was not tested; Docker does not restart a container
  solely because it becomes unhealthy.
- **Client addresses:** HOME configuration uses fixed client URLs; the dashboard
  cannot add, remove or re-address clients in the checked source. See the
  [roadmap](roadmap.md) for desired improvements.
- **Phone shows `Music Nexus 2`, `3`, ...:** the number is added by the YouTube
  Music app, not by HOME. Read from the installed app's code on 2026-12-13: it
  keeps up to 5 TV-code screens in `manual_pairing_screens.pb`, and a new screen
  ID whose name is already taken gets the next free number. A known screen ID
  keeps its stored name. So do not reset HOME's pairing state without need.
  Fix, confirmed on the phone on 2026-12-13: clear the app's data (not only its
  cache), set **Hide cast button** off again, then link. No new sign-in was
  needed.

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
