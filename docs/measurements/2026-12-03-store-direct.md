# Stored-song decoder startup, 2026-12-03

With playback paused, each speaker decoded the same cached track
`0QZCLZGp8SU` three times per pipeline, without opening an audio output. The
timer ran from spawning the decoder pipeline until it emitted 384,000 bytes
(one second of 48 kHz stereo float PCM). Each trial consumed the whole track.

| Speaker | yt-dlp -> FFmpeg (ms) | FFmpeg -> store directly (ms) |
|---|---|---|
| INTEL | 943, 922, 923 | 42, 37, 35 |
| THINKPAD | 834, 806, 804 | 56, 74, 53 |
| RAPTOP | 2190, 2190, 2188 | 47, 46, 49 |

These are decoder-only measurements, not audible or synchronized group-start
latencies. They exclude the adapter's store lookup, HOME's group preparation
and its 500 ms scheduled lead. Three repetitions of one track show a useful
local comparison, not a population-wide latency estimate. The direct path was
tested with FFmpeg's `http,tcp` protocol whitelist.

With the new renderer and its clock already synchronized, isolated load-to-ready
smoke tests measured 80 ms on INTEL and 108 ms on RAPTOP. A freshly started
renderer first had to synchronize its clock: 2777 ms and 1861 ms respectively.
The RAPTOP smoke test used ALSA's null output; neither test verified audible
group playback.

After deployment on all three speakers, a stored, non-preloaded track at
14:32:08 prepared in 96 ms (INTEL), 116 ms (THINKPAD) and 133 ms (RAPTOP).
HOME then scheduled a further 500 ms lead. A backwards jump at 14:32:11 took
3.38 s to prepare because that song was not yet in the store: the speakers
chose YouTube, and the store reported its download complete at 14:32:13.
Another group start immediately after client restarts needed about 3 s of
preparation while the new renderer clocks synchronized. These are HOME's
command timings, not measurements of audible sound.

On a later backwards jump to that now-cached song at 14:34:04, the speakers
prepared in 91 ms (INTEL), 122 ms (THINKPAD) and 164 ms (RAPTOP). HOME's
play callback was at 14:34:04.077 and its scheduled start at 14:34:04.785,
708 ms later, including a deliberate 500 ms lead. The user judged it better
but was unsure whether it was fast enough. The first periodic playing reports
arrived later and cannot be treated as the exact audible start time.

At 14:31:52 the first song after the three clients were restarted was already
in the store, yet the prepare calls took 1902 ms (RAPTOP), 2829 ms (INTEL) and
3035 ms (THINKPAD). The persistent renderer starts its clock only when the
first prepare arrives; `trackReady` is withheld until the clock is usable.
At the time, clock readiness required ten accepted exchanges 200 ms apart, so a
cold clock needed at least about 1.8 s without packet loss. Earlier isolated
tests showed cold readiness of 1861/2777 ms versus warm loading of 108/80 ms
on RAPTOP/INTEL. These observations strongly implicate cold clock calibration,
but the live event log does not separate every preparation step.

At 14:31:54 a different song was requested while that prepare was in flight.
HOME serialized the stop behind the old start: it waited 1063 ms, and the new
play waited 1082 ms. The old start was dispatched before the queued stop even
though its epoch had already been superseded. The pre-dispatch epoch check does
not cancel an already-running group transaction.

The renderer knows when it fills the first audio buffer that crosses the HOME
start time and estimates when the queued samples reach the device. It does not
currently emit a dedicated timestamp for that first buffer. Instead, it emits
telemetry roughly once per second and the adapter polls observations roughly
once per second. HOME waits for a speaker's `playing` observation before
confirming start. The receiver library reports `LOADING` before `doPlay` and
`PLAYING` on success; the user's loading icon is consistent with that sequence,
though the phone's rendering of the icon was not instrumented. The periodic
observation may lag output preparation substantially and is not an exact
speaker or acoustic start measurement.

After changing cold clock collection to a back-to-back burst of ten accepted
exchanges, an isolated silent INTEL renderer using the real clock and stored
track reported load-to-ready in 107 ms on cold start and 110 ms on the following
warm load. The earlier equivalent test was 2777 ms cold and 80 ms warm. These
are single smoke-test runs and do not establish acoustic synchronization.

The burst change was subsequently deployed to INTEL and THINKPAD at commit
`9e61816`, and RAPTOP at `ff6d8bc` (the same renderer change). All three
installers reported ready, and the user reported playback was good. RAPTOP's
deployment skipped the test phase at the user's request; no additional timing
or acoustic measurements were taken after deployment.
