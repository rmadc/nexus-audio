# First cast through the HOME container, 2026-11-29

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

Phase error comes from each renderer's `songPhaseErrorMs` and is measured against
that client's own target. It does not show the offset between the speakers.
