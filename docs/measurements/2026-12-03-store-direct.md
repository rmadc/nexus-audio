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
