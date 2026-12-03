# First cast through the HOME container, 2026-11-29

Numbered known-issue references below refer to the
[historical issue log](../history-known-issues-2026-12-02.md).

HOME at `e641cb9` on `octopi`, with the clock server there. Speakers INTEL and
THINKPAD. HOME and both adapters were healthy and idle before the cast. Song
`iazLhKMM_5M`, 148 s. Times are UTC. User report: sync was bad, and the
playback could not be stopped from the phone.

## What happened

| Time | Event |
|---|---|
| 17:32:11 | First cast failed: `Native start at nonzero position requires seek support`. HOME stayed up |
| 17:32:15 | Next queue item started at position 0 |
| 17:32:26 | Scheduled start on both speakers. Both adapters reported `PLAYING` |
| 17:33:16 to 17:33:25 | HOME logged `native pause unsupported` four times. No `doStop` was logged. The speakers kept playing |
| later | Both renderers were force-killed. Each adapter then reported `ERROR`. One `stop` command each returned the old error and left both `IDLE` |

HOME did not restart (restart count 0). After the kill it still showed group
phase `starting` and `paused: false`.

## Worked

- HOME stayed up after the failed first cast.
- Both speakers started from one HOME command.
- Observations reached HOME from both speakers, at most 1 s old in 30 samples.
- THINKPAD renderer: phase error at most 0.6 ms over 65 s.

## Failed

- **INTEL phase error.** At most 318 ms. Rate correction was at its 20000 ppm
  limit in 29 of 64 telemetry lines. Above 2 ms from about +4 s to +22 s, +23 s
  to +30 s and +43 s to +57 s after the first line with the song started. The
  renderer logs were copied after about 63 s of song, so later playback was not
  analyzed. Cause unknown.
- **Start value.** INTEL's `START_COMMITTED` value was 2.903 ms later than
  THINKPAD's.
- **Sync monitor.** All 30 samples showed `stale-telemetry` for both speakers.
  HOME requires `sampledAt` in an observation (`syncSnapshot` in
  `home/server.mjs`). `pollObservation` in
  `client/windows/agent/home-v2-adapter.mjs` does not send it. So HOME measured
  no drift. This follows from the code; a fix has not been tried.
- **Stopping.** The phone's pause does nothing (known issue 6). It is not known
  whether the user had a way to send `stop` that was tried.

## Not explained

- HOME's group phase stayed `starting` in every sample, although it logged
  `native-group-start`.
- The last stored event stayed `playing` for THINKPAD and was `timeupdate` for
  INTEL.

## Not tested

Stop from the phone, switching songs, the end of a song, the next queued song,
volume and audible offset.

## Later the same day: pause fix

HOME `32b79f4` makes phone pause stop the speakers. A song was cast and paused
about 6 s after its scheduled start. The user heard both speakers go silent. No
renderer was left, both adapters were `IDLE` and HOME showed `stopped`, with no
restart. HOME rejected each resume with `native resume unsupported`. Before that
song, HOME also switched from one queue item to the next and started it on both
speakers; whether that was audible was not reported. This run was too short to
say anything about the INTEL phase error.

## INTEL spike analysis

From the telemetry lines (about one per second) of the first cast. Lost audio is
48000 frames per second of line time minus the frames submitted.

| Line ends (UTC) | Callbacks (normal 101) | Lost audio | Phase error change |
|---|---|---|---|
| 17:32:30.0 | 70 | 315 ms | 0 to 318 ms over this line and the next |
| 17:33:09.3 | 82 | 179 ms | 0 to 171 ms |
| 17:33:13.3 | 91 | 99 ms | 111 to 191 ms, while correction removed about 20 ms |

So INTEL's render loop missed callbacks and the output fell behind by that much.
Correction then needed about 15 s per 300 ms at its 2% limit. In those lines the
clock estimate's uncertainty and rate did not move, the song had been fully
downloaded, and no wait reached the 250 ms event timeout. A smaller jump at
17:32:49, from 1.6 to 8.7 ms, came with about 8 ms of lost audio. THINKPAD lost
more than 10 ms in none of 68 lines (at least 100 callbacks each).

Checked afterwards on INTEL: both scheduled tasks have priority 7, and the
adapter and agent processes run `BelowNormal`. The renderer was not running, so
its priority was not read; it is started from the agent. The renderer source has
no MMCSS or thread priority call. That could explain stalls on a busy PC, but it
is a hypothesis. THINKPAD has the same task priority 7 and its adapter and
agent also run `BelowNormal`, so priority alone does not explain the difference.
Two differences remain, neither tested: what else runs on the PC, and the audio
device (INTEL logs `High Definition Audio Device`, which may be the generic
Windows driver; THINKPAD logs `Realtek(R) Audio`). Total CPU load read
afterwards was 35% on INTEL and 17% on THINKPAD. INTEL is also the
development PC, and its load during the cast was not recorded. Claude Code ran
commands on INTEL during part of this cast, which may have added load.

Phase error comes from each renderer's `songPhaseErrorMs` and is measured against
that client's own target. It does not show the offset between the speakers.

## After a reboot of INTEL

The first attempts failed: one with INTEL's `Renderer exited unexpectedly`, and
one that HOME stopped itself because it ignored INTEL's reports (known issue
3c). With HOME `7a66a6b` a song played and was paused from the phone after
about 57 s.

| 20:38 UTC playback | INTEL | THINKPAD |
|---|---|---|
| Telemetry analyzed | 57 s | 162 s |
| Lines losing more than 5 ms of audio | 0 | 0 |
| Largest phase error | 0.3 ms | 0.8 ms |

INTEL's start value was 0.71 ms later than THINKPAD's. The INTEL stalls did not
appear. The run is short and single, so this does not show that the reboot
removed them. HOME's deployment had also cleared its stored sequences, so this
run does not test the 3c fix.

**Pause did not stop THINKPAD.** HOME's `stop` failed with `Native THINKPAD
capability probe failed: The operation was aborted due to timeout`. INTEL
stopped; THINKPAD kept playing until its renderer was force-killed, about
105 s of song later. Its adapter task had stopped with result 1, with no error
in the adapter log. HOME had first accepted a `playing` report from it about
47 s into the song. From INTEL, the adapter timed out and ping got no reply;
SSH connected slowly, and THINKPAD reported 99% Wi-Fi signal. The cause is
unknown. The task was started again, and one `stop` returned the old error and
left the adapter idle.
