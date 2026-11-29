# Known issues

State on 2026-11-29. Evidence is in the
[handoff](handoffs/2026-11-29-fresh-repository.md), sections 12, 17 and 20.

## Synchronization

1. **Clients get different start values.** INTEL's target was 2.853 ms later
   than THINKPAD's in one playback and 0.237 ms later in another. Phase error cannot show this, because each
   client measures against its own target. The audible offset was not measured.
2. **Per-speaker delay does nothing for native clients.** HOME passes
   `delayMs` to the native group, which never applies it. Both values were 0.
3. **Phase error spikes on INTEL.** Seen in two playbacks with different clock
   servers: maximum 61.7 and 33.4 ms, rate correction up to 20000 ppm.
   THINKPAD stayed under 0.9 ms in both. Cause unknown.
3a. **A cast that starts partway through a song fails** with `Native start at
    nonzero position requires seek support`. Seen once; a second attempt
    started.

## Playback

4. Starting playback takes several seconds.
5. One start failed at `START commit` for an unknown reason. Extra logging
   exists but has not captured a failure.
6. Pause, resume, seek and nonzero start positions are not implemented. Seek is
   out of scope for the first release; the others are in it. Until then, pause on
   the phone does not stop the speakers. The change that makes HOME reject them
   was loaded in the lab HOME but not tested.
7. A change that gives HOME a timestamp-based first epoch, so clients do not
   reject it as stale, has not been tested.
7a. **Audio can keep playing with no controller.** On 2026-11-29 both renderers
    were still playing when HOME and both adapters were no longer running. They
    had to be killed with `taskkill`. The agent asks the renderer to run for up
    to 3600 s unless told otherwise.
7b. **Both adapter tasks stopped during that playback**, with task result 0 on
    INTEL (THINKPAD's result was not read). Cause unknown. Starting the tasks
    again restored them.
7c. **A command right after an agent error can report the old error.** A `stop`
    returned HTTP 409 with the previous error, although the agent then went
    idle. Likely a race in `agentAccept`; the same may affect `prepare`.
7d. **The progress bar in ReVanced on the phone keeps moving until it leaves the
    screen** (user report, seen before). Not reproduced or diagnosed. Lead from
    the code: HOME advances the position with elapsed time while not paused, and
    caps it only when the song duration is above 0 (`currentPosition` in
    `home/server.mjs`). Whether the duration was missing is not known.

## Running from this repository

8. Outside the container, HOME needs `npm ci` before it starts. It writes
   `.home-state/` and `home-config.json` to `HOME_DATA_DIR`, or to `home/` if
   that is unset. Without `home-config.json` (see
   `home/home-config.example.json`) it starts with no clients.
8a. **Chromium-era code remains in HOME**, for example its sync correction and
   old labels. It shares `server.mjs` with the native path.
9. **Addresses and identity are hardcoded.**
   `client/windows/agent/play-youtube-stream.ps1` sets the clock host.
   `start-nexus-adapter.ps1` sets the HOME address (the Linux host) and the
   client ID **`INTEL`**. Do not install it unchanged on another speaker.
   `home/server.mjs` also contains a default client address.
10. **No client packaging.** The installer expects one flat folder with
    `bin\nexus-live-wasapi.exe`. This repository does not assemble it.
11. The Windows clients have no deploy script. No CI job exists yet.
11a. **Installed adapters do not report to the new HOME.** On 2026-11-29 the
    installed launcher on INTEL still set the observation URL to the lab HOME
    (`192.168.1.37`). THINKPAD's was not read. The repository launcher points at
    the Linux host, but nothing installs it yet (roadmap step 4). Do not expect
    correct playback state or next-song from the new HOME until then.
11b. **The HOME healthcheck needs YouTube.** The container is healthy only while
    HOME has a pairing code and reports no pairing or receiver error. Without
    internet access it should turn unhealthy (not tested). Docker does not
    restart it for that.

## Housekeeping

12. Version strings are wrong: the renderer reports `M28 0.28.0` and
    `CMakeLists.txt` says `0.26.0`.
13. HOME's HTTP API has not had a security review. An earlier version of the
    registration endpoint accepted LAN requests without a token. Anyone who can
    reach TCP 32127 can read the pairing code from `/api/state`.
14. `npm ci --omit=dev` in `home/` reported 5 vulnerabilities (2 moderate,
    3 high) on 2026-11-29. Not audited.
15. `NCLK1` is unauthenticated.
