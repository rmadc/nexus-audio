# First playback with the clock server on octopi (2026-11-29, about 17:56)

## Setup

- Clock: `nexus-audio-clock-1`, commit
  `cbfbd6edd0e243a813eee154828841361a7a871c`.
- HOME and both clients: the **lab installation**, not code from this
  repository.
- One ReVanced cast. The logs were copied while the song was still playing and
  cover about the first minute. Raw logs are not in the repository.
- "Previous run" is the playback at about 16:11 with the old clock server in
  `octopi-buster` ([handoff](../handoffs/2026-11-29-fresh-repository.md),
  section 20).

## Renderer phase error, absolute, in milliseconds

| | INTEL now | INTEL previous | THINKPAD now | THINKPAD previous |
|---|---|---|---|---|
| Samples | 53 | 41 | 54 | 41 |
| Median | 0.10 | 0.36 | 0.24 | 0.17 |
| 90th percentile | 5.4 | 25.3 | 0.41 | 0.55 |
| Maximum | 33.4 | 61.7 | 0.86 | 0.73 |
| Samples above 1 ms | 14 | 18 | 0 | 0 |
| Largest rate correction, ppm | 20000 | 19000 | 777 | 648 |

## Clock

Last complete telemetry line: INTEL 204 accepted and 0 rejected replies,
uncertainty 0.20 ms; THINKPAD 199 accepted and 0 rejected, 1.55 ms. No timeouts
or late replies on either.

## Start values

| | `absoluteHomeNs` |
|---|---|
| INTEL | `428386316069588` |
| THINKPAD | `428386315832700` |

INTEL's value was 0.237 ms later. In the previous run it was 2.853 ms later, so
the difference changes between playbacks.

## Also seen

HOME's recent events show a first play attempt that failed with `Native start at
nonzero position requires seek support`. The next attempt started.

## Reading these results

- INTEL showed repeated phase spikes with both clock servers. THINKPAD showed
  none with either. This points to something local to INTEL, but does not prove
  it. The cause is unknown.
- One run per server is not enough to say which clock server is better.
- Phase error is each renderer's own estimate against its own start value. It is
  not the audible offset between the speakers, which was not measured.
