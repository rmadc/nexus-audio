# Handoff: review of the INTEL sync analysis, 2026-11-29

For a second reviewer. The user suspects the analysis misses something. Do not
trust its conclusions: check them against the evidence. Report before changing
code. The user wants low token use, no subagents unless asked, and a simple
process. Branch `home-container`, not pushed. Leave `.vscode/` alone.

User report on the first cast: "sync is shit", and it could not be stopped.
Stopping is fixed (`32b79f4`, phone pause stops the speakers, confirmed by the
user). Sync is open.

## Read first

- `CLAUDE.md`, `docs/known-issues.md` (items 1, 3, 3b), `docs/operations.md`
- [Cast record and spike analysis](../measurements/2026-11-29-first-cast-home-container.md)

## Evidence

Not in Git. Folder:
`%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc\side-session-notes\local_c188fd73-49fc-47ae-86bf-5e29987b388c\intel-spike-evidence\`

| File | Content |
|---|---|
| `intel.log`, `thinkpad.log` | Renderer logs of the first cast, copied after about 63 s of song |
| `watch.jsonl` | HOME and adapter state, 30 samples from 17:32:32 UTC |
| `an.ps1` | Per-line deltas from the two logs. It prints only every 8th THINKPAD line |

Cast: song `iazLhKMM_5M`, scheduled start 17:32:26 UTC. The renderer log on a
speaker is overwritten by the next playback.

## What is measured

- INTEL phase error reached 318 ms. Rate correction was at 20000 ppm in 29 of
  64 lines. THINKPAD stayed within 0.6 ms.
- At the three large jumps, INTEL had 70, 82 and 91 callbacks in a line instead
  of 101, and submitted about 315, 179 and 99 ms less audio than the line time.
  This matches the size of the jumps.
- THINKPAD lost more than 10 ms in none of 68 lines.
- Both PCs: task priority 7; adapter and agent processes `BelowNormal` (read
  afterwards; the renderer's own priority was never read).
- The renderer source has no MMCSS or thread priority call.
- `START_COMMITTED`: INTEL 2.903 ms later than THINKPAD.

## What is inference only

- "INTEL's audio output stalled." The log shows fewer callbacks and frames. It
  does not show why, or how long the longest gap was. No per-callback gaps are
  logged. `deviceDiscontinuities` stayed 0.
- Low priority, other load and the audio driver as causes. None is tested.
  That INTEL's `High Definition Audio Device` is the generic Windows driver was
  not checked.
- 35% and 17% CPU load were single readings long after the cast.

## Possible gaps

None of these has been examined.

1. **Constant acoustic offset.** All phase figures are against each client's own
   target. Output latency is not calibrated (`outputEstimate=
   padding-plus-callback (uncalibrated)`), and the two PCs have different audio
   devices and drivers. The speakers may be audibly apart with zero phase error.
   The user was not asked whether the sync was bad all the time, drifted, or was
   bad only for stretches. Nothing was measured acoustically. The 2.9 ms start
   difference does not cover device latency.
2. **Work on the render thread.** In `client/windows/renderer/windows/
   nexus_live_wasapi.cpp`, the telemetry line is formatted and written from the
   audio loop every second, and `STATUS` and `RECALIBRATED` go to `std::cout`
   there too. The renderer runs under a hidden PowerShell. Whether these can
   block on INTEL was not checked. Compare spike times with the 5 s `STATUS`
   period and with other log activity.
3. **The adapter reads the whole renderer log** with `readFileSync` about once a
   second while the renderer writes it (`home-v2-adapter.mjs`). Also check
   whether its PowerShell calls block its event loop.
4. **Clock uncertainty jumped during playback.** HOME's estimate of each
   adapter's clock had uncertainty of about 4.7 and 9 ms when idle, and 130 and
   99 ms in the samples during the cast. Offsets also moved: INTEL -58 to
   66.5 ms, THINKPAD 774 to 862.5 ms. HOME uses these offsets in `startAt`
   (the adapter uses the value only as a relative wait, see
   `native-start-bridge.mjs` and `mapNativeStart`). The samples may come from the
   moment of preparing, when the adapters were busy. Not explained.
5. **Other processes on INTEL.** It holds a lab installation. HOME's adapter log
   mentions an "existing receiver :32128"; whether anything old still runs or
   plays there was not checked. One `nexus-wasapi-lab` PowerShell (PID 10868,
   running since 23/11) had used 27321 CPU seconds. Its script was not
   identified. Check for duplicate or leftover agents. THINKPAD was not compared.
6. **Observer effect.** Claude Code ran commands on INTEL during the cast,
   including a poller that started after the first jump. The second and third
   jumps (17:33:09 and 17:33:13) fall while it ran. The poller requested
   `/preflight` from both adapters every 2 s and listed processes.
7. **One playback only.** Earlier INTEL spikes (61.7 and 33.4 ms, known issue 3)
   were not rechecked for lost frames. The second cast, paused after about 6 s,
   was too short.
8. **Experimental scheduler.** `schedulerMode` switches often on INTEL, and
   `timelineRecalibrations` rose to 4 against 0 in the sampled THINKPAD lines. It
   was dismissed because the queue substitution is limited to 0.75 ms
   (`experimental_scheduler.hpp`). Check whether the recalibrations are a result
   of the stalls or point to a driver or timestamp problem.

## Related open points

- HOME's sync monitor marks all native observations `stale-telemetry`: the
  adapter sends no `sampledAt`. Read from code; no fix tried.
- HOME's group phase stayed `starting` during a playback it had started.
- The last stored observation event stayed `playing` for THINKPAD.

## Proposed next step, not approved

Raise the renderer's priority in `play-youtube-stream.ps1` on both PCs and play
full songs. A clean run would not prove the cause. The user was asked and instead
asked for this review.

## State

HOME `32b79f4` is deployed and healthy at the last check. Both adapters were
idle with no renderer after the pause test. Renderer binaries and speaker
scripts were not changed.
