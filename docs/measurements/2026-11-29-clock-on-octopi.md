# Clock server on octopi: first measurement (2026-11-29)

## Setup

- Server: `nexus-audio-clock-1`, image from commit
  `cbfbd6edd0e243a813eee154828841361a7a871c`, host networking, wired.
- Clients: INTEL (wired) and THINKPAD (Wi-Fi), running at the same time. No
  audio session was started for the test. Other load on either PC was not
  controlled.
- Tools built on INTEL from the same source tree: `nexus-clock client --count 300
  --interval 200`, then the renderer's `nexus-home-probe`. The copies on
  THINKPAD were removed afterwards.

## Results

| | INTEL (wired) | THINKPAD (Wi-Fi) |
|---|---|---|
| `nexus-clock` replies received / lost | 300 / 0 | 300 / 0 |
| Lowest round trip per 30 s window | 0.22–0.32 ms | 2.77–3.06 ms |
| Spread of the 7 best offsets per window | 0.04–0.62 ms | 0.09–0.59 ms |
| Renderer probe accepted / lost | 60 / 0 | 60 / 0 |
| Renderer probe uncertainty, last line | 0.17 ms | 1.56 ms |

Window ranges leave out the first two reports. The renderer accepts a clock with
uncertainty under 10 ms.

## Limits

- Round-trip and spread figures use only the fastest samples in each window, so
  they do not show worst-case jitter.
- No comparison with the old server or with Docker's bridge network was made.
- These figures say nothing about the audible offset between speakers.
- Playback was tested later the same day:
  [first playback](2026-11-29-first-playback-new-clock.md).
