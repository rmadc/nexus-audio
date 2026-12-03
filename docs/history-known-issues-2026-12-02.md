# Historical issue log

Snapshot retained for evidence. It contains superseded instructions and is not a current status report. See the current [known issues](known-issues.md) and [roadmap](roadmap.md).

The original used `6f` twice: **6f-solo** below is the fixed solo-start
restriction; **6f-restart** is the adapter observation-sequence issue. The
original labels are left unchanged in the snapshot.

# Known issues

State on 2026-11-29. Evidence is in the
[handoff](handoffs/2026-11-29-fresh-repository.md), sections 12, 17 and 20.

## Synchronization

1. **Clients got different start values** (fixed in source 2026-11-29, see 6a).
   Phase error could not show this, because each client measures against its
   own target.
2. **Per-speaker delay did nothing for native clients** (fixed in source
   2026-11-29). It now moves that speaker's start time, once, from the next
   play, resume or seek. The graph shows each speaker against its own schedule,
   so it does not show the delay.
3. **Phase error spikes on INTEL (dropped 2026-11-29).** Not seen again in the
   short checks after a reboot of INTEL, so no more work unless it comes back.
   The cause was never proven. History: seen in two playbacks with different clock
   servers: maximum 61.7 and 33.4 ms, rate correction up to 20000 ppm.
   THINKPAD stayed under 0.9 ms in both. Cause unknown.
   Worst so far in the first
   [cast through the HOME container](measurements/2026-11-29-first-cast-home-container.md):
   318 ms, with long stretches at the 20000 ppm limit, and the user heard bad
   sync. THINKPAD stayed within 0.6 ms.
   Mechanism found in that cast: INTEL's audio output
   [lost time](measurements/2026-11-29-first-cast-home-container.md#intel-spike-analysis)
   at each jump. Why it stalled is not proven. Leads: nothing raises the
   renderer's priority (THINKPAD runs the same way without stalls), other load on
   INTEL, and its audio driver.
   **Back on 2026-11-29** (cast on `7c3e6db`, after the mute limit was added):
   INTEL muted several times, THINKPAD never. In all seven different mute
   traces the renderer woke late around the mute: 16 to 72 ms between wake-ups
   instead of 10, and the audio queue was empty in three. Errors reached 6 to
   50 ms. In some, the error fell back within one or two blocks. Late wake-ups
   are shown; their cause is not. The agent's scheduled task runs below normal
   priority, which the renderer likely inherited. At `c5cbd80` the renderer
   raises its priority and uses MMCSS. Both speakers then logged an inherited
   BelowNormal class, raised, with MMCSS registered. The one renderer log kept
   from that test (about 160 telemetry lines each) has no mute on either; the
   other renderer runs were not checked.
   HOME repeated an old trace after a new start (fixed at `c5cbd80`).
3b. **HOME's sync monitor never got a usable sample** (fixed in source
    2026-11-29): the adapter sends no `sampledAt`. Native speakers now report
    their own phase error and mute state, which the dashboard graphs.
3a. **Starting partway through a song** was refused until 2026-11-29. It is now
    implemented (see 6); not yet tested by ear.
3c. **A restarted adapter made HOME stop every song** about 10 s after the
    commit (2026-11-29, after a reboot of INTEL, the lead speaker). The
    adapter's observation sequence restarted, but HOME kept the old one and
    ignored each report as a duplicate, so `playing` was never confirmed. The
    cause was read from code and HOME's state. HOME now compares sequences only
    within one playback; a retest after an adapter restart is still needed. An
    earlier attempt that day also failed with INTEL's `Renderer exited
    unexpectedly`; that is not explained.

## Playback

4. Starting playback takes several seconds. Agent logs on INTEL for
   2026-11-29 show about 5 s from PREPARE to START (two starts). A silent test
   the same day (one track, three runs) took 0.4-0.5 s to launch PowerShell and
   3.9-4.1 s for `yt-dlp` and FFmpeg to deliver 1 s of audio. `yt-dlp --version`
   alone took 1.3 s. In one verbose run `deno` also failed to solve YouTube's
   challenges (`yt-dlp` 2026.10.26); audio format 251 still downloaded. In
   the same test, 2 of 6 runs of that version gave no data (error not
   captured). The unpacked 2026.11.23 build started about 0.8 s faster and its
   `deno` step passed, but 1 s of audio took 8.5-9.7 s (six runs): its log
   showed `Sleeping 5.00 seconds as required by the site`. Updating `yt-dlp`
   with default options may therefore slow every start. A second test added
   `--extractor-args youtube:player_client=visionos` (one track, five runs
   each, time to 1 s of audio): installed build 3.6-3.7 s default and
   2.4-2.5 s with `visionos`; unpacked build 7.9-9.2 s and 1.8-2.0 s. All used
   format 251, and one full decode per case gave 268.4 s of audio. No run
   failed. Eight tracks on the installed build then matched: seven decoded the
   same length with both clients, `visionos` about 1.1 s sooner to 1 s of
   audio. `XqZsoesa55w` failed with both (`yt-dlp` exit 1 after the `deno`
   error). The renderer source now asks for `visionos` only, with no fallback.
   It built and its 20 tests passed. Deployed to both speakers at
   `5d98a13`; silent PREPARE then took 3.3-3.5 s on INTEL (three runs) and
   3.6 and 4.1 s on THINKPAD (one in each of two runs). No cast since.
4a. Removed: a fault in the earlier PowerShell agent (fixed 2026-11-29).
5. One start failed at `START commit` for an unknown reason. Extra logging
   exists but has not captured a failure.
6. **Pause, resume, seek and mid-song start.** Pause holds the speakers: the
   renderer keeps running with the decoded song and outputs silence. Resume and
   seek in the same song start again from the new position without a relaunch or
   download. A new song, a stopped renderer (it ends after 3600 s) or a position
   not yet decoded needs a full prepare, which launches the renderer and decodes
   from the beginning of the song; a late position can then exceed the adapter's
   28 s limit on a slow download (not measured). Each start also waits 1.8 s
   (3.5 s before 2026-11-29). The phone accepts pause only after HOME reports
   the song as playing. If a speaker rejects pause, HOME stops all speakers.
   On 2026-11-29, playing from the phone, the user reported the speakers in
   sync, asked to include resume and seek. Heard by one listener, not measured.
6a. **Start timing was redesigned** (2026-11-29). Before, a start waited 1.8 s,
    the adapter rejected less than 1.1 s (no recorded basis), the renderer less
    than 0.5 s, each adapter command launched PowerShell, and each client
    converted a Windows time itself: committed start times differed by 1.3, 2.9
    and 12.3 ms between speakers. On a cast at `5be2aed` a new song took about
    6 s from HOME's send to the scheduled start and a seek about 2.6 s. Now see
    [architecture](architecture.md). The 5 ms limit, 200 ms hold and 0.5 s wait
    are starting values, to be tuned by ear. A failed speaker is tried again at
    the next play, resume or seek. Joining mid-song came later (6c). The dashboard
    graph samples each speaker once a second; the Events column counts mutes.
6b. **Open on 2026-11-30, at `1725188`.**
    - Per-speaker mute from the dashboard did not mute (user). HOME's commands
      succeeded and INTEL's agent logged them; the code up to the renderer's
      gain showed no fault on reading. Cause unknown: telemetry has no gain.
    - THINKPAD's renderer exited about 3.5 s into a new song's prepare
      (00:02:13). No Windows crash event or dump; the agent and adapter stayed
      up. The reason is lost: the renderer prints fatal errors, and `yt-dlp` its
      own, to a hidden window, and the next start overwrites the renderer log.
    - A new song takes about 4.5 s from the phone's request to the scheduled
      start (one case), about 3.5 s of it preparing. Restarting a loaded song
      prepares in 0.03-0.14 s.
6c. **Added 2026-11-30, not yet heard.**
    - The adapter now runs the renderer through its pipes; the PowerShell agent
      is gone ([architecture](architecture.md#adapter-and-renderer)). This
      removes 4a and the agent parts of 7a and 7b. Muted test on INTEL: a new
      song ready in about 3 s, start applied in 31 ms, a seek in 5 plus 8 ms;
      killing the renderer or the adapter left no process behind.
    - The mute limit now closes only after about 30 ms over 5 ms.
    - If the `visionos` client gives no audio, the renderer retries with
      `yt-dlp`'s default clients.
    - 4 s into a start, HOME asks the speakers to load the next song in the
      queue. In the muted test its prepare then took 2 ms. Whether the queue
      reports the next song during real casts is untested.
    - On a real cast at `61ecb4b`, the next song in the queue then prepared in
      9 ms (INTEL) and 11 ms (THINKPAD), seen once in HOME's log.
    - A selected speaker that is not reporting joins the running song, at most
      three times per start. Rejoin works (user, 2026-11-30, at `61ecb4b`), but
      felt slow. HOME then joined a just-selected speaker at once, but it
      still took about 3 s (user, and HOME's log: prepare 2.9-3.0 s), because
      deselecting sent `stop`, which closes the renderer. Deselecting now pauses
      a native speaker so the song stays loaded. At `fa52845` rejoin was instant
      (user, heard, not timed).
    - A speaker stops its own audio after 15 s without HOME. This does not help
      while an adapter is stuck. Untested on speakers.
    Heard on 2026-11-30 at `7453cfe` (user): everything better, volume seems
    to work, and delay seemed to do nothing. At the last start INTEL's start
    time was exactly 30 ms after THINKPAD's, so a delay does reach the
    renderers at a start. A change during playback waits for the next play,
    resume or seek, and nothing says so at the time. Not verified by ear with a
    large delay.
    Later the same day, deployed, not yet heard or seen by the user: a delay
    change now applies while playing (that speaker drops out for about 0.2 s);
    the dashboard shows each speaker's volume in percent; the pinned unpacked
    `yt-dlp` 2026.11.23 is installed. With it, three silent prepares per speaker
    took 2.9-3.3 s, no faster than about 3.0 s measured with 2026.10.26 through
    the same renderer on INTEL, so the hoped-for 0.5 s was not seen. An install
    that failed on a locked renderer file is fixed.
6d. **Output device changes stopped a speaker** (2026-11-30, THINKPAD:
    headphones, remote desktop and standby). The renderer failed with
    `0x88890004` (device invalidated) several times. The adapter task also ended
    with result `0x8007042B`; why is unknown, and Task Scheduler history was
    off. Changed, deployed to both speakers at `bc3b817`, not yet tried with a real
    device change: the
    renderer opens the device only after START, and opens the current default
    device again when it is lost, stalls or stops being the default, then
    rejoins the song. A preloaded renderer so holds no device (before, the
    volume mixer showed two). The install now lets the task start and keep
    running on battery. A muted start of the new renderer on INTEL stayed within
    0.3 ms. The same change removes the renderer's 0.05 test ceiling: at HOME
    level 100 a speaker had played at 5% of the song's amplitude, and now plays
    it unchanged.
    Heard on 2026-11-30 after the install (user): playback survived a switch
    from speakers to headphones, and the volume was right. Remote desktop,
    standby and battery were not reported then. Later the same day (user): battery
    power played without a glitch, and remote desktop caused a glitch of about
    1 s, which is acceptable. Standby was not reported.
6e. **A speaker on battery can drop out** (2026-11-30, THINKPAD). Windows
    logged Modern Standby on idle timeout, a keyboard wake at 10:06:40 and a
    power source change 2 s later; audio came back then (user). On battery it
    sleeps after 10 minutes idle. No logged event explains the first loss at
    09:39:48. The user accepts this if it was ordinary standby.
6f. **A start with one selected speaker was refused** until 2026-11-30 (`Native
    solo play not yet integrated`). The check is removed; playback with one
    speaker then worked (user, 2026-11-30).
6f. **An adapter restarted during a song is ignored by HOME** (seen 2026-11-30,
    after a deploy to both speakers). The new adapter numbers its reports from
    zero again, so HOME drops them as duplicates until the next song
    (`server.mjs`, the observation sequence check). INTEL was rejoined and played,
    but did not count as reporting, so HOME made no attempt to rejoin THINKPAD.
7a. **Audio can keep playing with no controller.** On 2026-11-29 both renderers
    were still playing when HOME and both adapters were no longer running. They
    had to be killed with `taskkill`. The earlier agent asked the renderer to run
    for up to 3600 s unless told otherwise.
    On 2026-11-29 it happened again after a phone pause: HOME's capability probe
    of THINKPAD timed out, HOME did not retry the stop, and THINKPAD played on
    until its renderer was killed. Its adapter task had stopped with result 1.
    [Record](measurements/2026-11-29-first-cast-home-container.md).
7b. **Both adapter tasks stopped during that playback**, with task result 0 on
    INTEL (THINKPAD's result was not read). Cause unknown. Starting the tasks
    again restored them.
    Seen again the same day during a cast to the HOME container: both adapter
    tasks stopped (result 0 on INTEL, 1 on THINKPAD) and one renderer on each
    PC kept playing.
    Seen again on 2026-11-29 at `b6da93b`: INTEL's adapter stopped answering
    about 3 s into a prepare that followed the first automatic next song. Its
    task ended with result 0; its log, which includes stderr, showed no error,
    and no matching Windows event was found. Cause unknown. HOME started
    THINKPAD alone, but the next pause failed on INTEL and stopped every
    speaker, and later plays failed at INTEL's capability check. So one dead
    speaker still stops playback (not fixed). The song-end report worked: HOME
    moved to the next song.
    **Cause found and fixed (2026-11-29).** The launch script ran Node with
    `2>&1` under `$ErrorActionPreference='Stop'`. In Windows PowerShell the
    first line on standard error then ends the script and Node, and that line is
    not logged. Any logged warning killed the adapter. In the last case HOME held
    its reply to `ended` while it started the next song, the adapter's 3 s
    timeout logged a line, and it died at that moment. Reproduced with the
    installed script and a program that printed one error line. That the earlier
    exits had the same cause is likely, not proven. Now the launcher logs every
    line with a time, logs each exit with its code, restarts Node and passes the
    exit to HOME, which shows `ADAPTER CRASHED` in Events. HOME answers
    `ended` at once. One speaker out of reach no longer stops the others: it is
    left out at the next play, and HOME keeps telling it to stop.
7e. **A client install could leave the old adapter running** (fixed 2026-11-29).
    Stopping the task left `node.exe` on port 32129, and the install took that as
    success. It now stops that process and requires a new one. Adapter changes
    installed earlier that day may not have been live until a reboot.
7c. Removed: concerned the earlier PowerShell agent.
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
9. **Some addresses are still hardcoded.** `home/server.mjs` contains a default
   client address. `home/home-config.example.json` lists the speaker addresses.
   The client scripts take the HOME address, clock host and client ID from
   `client.json`, but port 32129 and the client folder are fixed in code.
10. **Client packaging is partial.** `scripts/deploy-client.ps1` installs the
    scripts and configuration only. The renderer
    (`bin\nexus-live-wasapi.exe`) and the scheduled tasks must already exist.
    `install-home-native-client.ps1` was not changed or run.
11. No CI job exists yet.
11a. **A speaker that did not answer used to crash HOME** (fixed 2026-11-29).
    With both adapters down, a `BackendError` ("Native INTEL capability probe
    failed") escaped the command queue and Node exited. A thrown error is now a
    group failure. Reproduced before and after with the real `server.mjs`, a stub
    cast library and unreachable speakers; not retried with real speakers down.
    Only the command queue was covered. Other unawaited calls in `server.mjs`
    were not all audited. A renderer can still keep playing (see 7a).
11b. **The HOME healthcheck needs YouTube.** The container is healthy only while
    HOME has a pairing code and reports no pairing or receiver error. Without
    internet access it should turn unhealthy (not tested). Docker does not
    restart it for that.
11c. **Casting stopped for good after an internet outage** (fix written
    2026-12-02, not deployed). During a router reboot at 09:50:47 UTC the cast
    library lost YouTube (`(YouTube) Failed to establish session`), stopped the
    receiver and reported `terminate`. HOME only logged it, so the phone could
    not cast again until HOME was restarted, although pairing codes kept
    coming. `home/receiver-restart.mjs` now starts the receiver again after
    5 s, doubling the wait up to 5 min. Unit tests only; no outage was
    reproduced with the fix.
11d. **The router stopped delivering IPv4 from `octopi` to `raptop`**
    (2026-12-02). After `raptop` moved from 2.4 GHz back to 5 GHz on the same
    SSID at 08:37:46 UTC, every IPv4 packet from `octopi` to `192.168.1.43` was
    lost, so HOME could not reach RAPTOP from 08:39:02 until the router was
    rebooted at about 09:50. In the same period IPv6 and ARP between the two
    worked, `raptop` reached `octopi`, and INTEL and THINKPAD reached `raptop`.
    A capture on `raptop` showed none of `octopi`'s IPv4 frames and no driver
    drops. Two minutes without traffic, a gratuitous ARP and a Wi-Fi
    reconnect on `raptop` did not clear it; the router reboot did. Taken to be
    a fault in the router's IPv4 forwarding state; its cause inside the router
    is unknown. The router's admin page was not checked.

## Housekeeping

12. Version strings are wrong: the renderer reports `M28 0.28.0` and
    `CMakeLists.txt` says `0.26.0`.
13. HOME's HTTP API has not had a security review. An earlier version of the
    registration endpoint accepted LAN requests without a token. Anyone who can
    reach TCP 32127 can read the pairing code from `/api/state`.
14. `npm ci --omit=dev` in `home/` reported 5 vulnerabilities (2 moderate,
    3 high) on 2026-11-29. Not audited.
15. `NCLK1` is unauthenticated.
