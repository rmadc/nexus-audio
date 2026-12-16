# Architecture

## Overview

```text
 Phone (YouTube Music ReVanced, TV-code pairing)
        |  YouTube's cast relay
        v
 +------------------------------- Linux host (Docker) ----------+
 |  HOME (Node)          Song store (Node)    Clock server (C++) |
 |  :32127               :32130                UDP 48790         |
 +----|--------------------------|-------------------^-----------+
      | commands (TCP 32129)     | audio (HTTP)      | NCLK1
      | reports (TCP 32127) ^    |                   |
      v                     |    v                   |
 +------------- each speaker, Windows or Linux ------------------+
 |  adapter (Node) <-> renderer over its pipes                   |
 |        -> renderer (C++, WASAPI or ALSA)                      |
 |             <- ffmpeg, from the store or from yt-dlp          |
 +---------------------------------------------------------------+
```

HOME, the song store and the clock server run on the Linux host. The speakers run
the client scripts and the renderer from this repository. See
[operations](operations.md).

## Who is responsible for what

**HOME** is the only authority for phone pairing, queue, playback state, group
membership, the shared timeline, volume, mute, per-speaker fixed delay and the
dashboard. HOME sends no audio.

**Clock server** answers timestamp requests. It changes no clock.

**Song store** keeps a bounded copy of recent songs, their metadata, loudness and
play history. It takes no part in playback timing.

**Each client** fetches and buffers the audio itself, estimates the clock
server's monotonic time, and corrects its own playback with a local
phase-locked loop (PLL). Any selected speaker can confirm playback; HOME uses one fresh observation at
a time for its group position and switches when reports go stale. All speakers
remain independent clock-synchronized peers. The decoder produces 48 kHz stereo float
PCM; the renderer preserves left and right with one shared timing cursor. For a
mono output device it averages the channels; for outputs with more than two
channels it writes front left and right and leaves other channels silent.

## Who owns each fact in HOME

One owner per fact. Readers ask the owner and keep no copy of their own. Before
adding state, find the fact here; add a row when it is new.

| Fact | Owner | Written by | Read by |
|---|---|---|---|
| Which build a part runs | The part (`version.json` in its release); HOME keeps the last report in `.home-state/versions.json` (`versions.mjs`) | Deploy scripts, numbering from `scripts/component-version.ps1` | `GET /api/versions`, dashboard |
| Which speakers are selected, their delay, volume share, mute and balance | `config` (`selectedClients`), saved in `home-config.json` | Dashboard, `PUT /api/clients` | Commands, joining, status polls |
| What should be playing: song, position, pause, phone volume, epoch | `playback` | Phone requests, dashboard master (`PUT /api/volume`, `PUT /api/playback`), speaker reports | Commands, dashboard, phone |
| Is a speaker reachable | `speaker-state.mjs` | Command replies and `/status` polls | Starts, waits, stop retries, joining, preload |
| What a speaker's adapter is doing | `speaker-state.mjs` | `/status` polls | Joining |
| What a speaker last reported while playing | `clientTiming` | `POST /api/observation` | Joining, position reference, sync display, listening history |
| The running playback: start time, song gain, join attempts, next song sent | `runningGroup` | Group start, joining, preload | Joining, delay changes, queue follow |
| Which speakers still owe a stop | `stopRetries` | Failed stop or pause, speakers left out of a start | `retryStop` |
| The master volume across a restart | `.home-state/master-volume.json` | `doSetVolume` | HOME's start |
| How much of a song speakers hold | `audioWindow`, saved in `.home-state/audio-window.json` | Dashboard, `PUT /api/window` | `apiClient`, dashboard |
| Where the song was before a restart | `resume-point.mjs`, saved in `.home-state/resume-point.json` | Shutdown | The first play after the start |

## Rules

1. **One correction loop per client.** HOME must not apply rate or seek
   correction to a native client.
2. **Fixed delay is not drift.** The per-speaker delay is a manual setting owned
   by HOME. It is applied exactly once and never fed into the PLL.
3. **Monotonic time is local to the clock server's machine.** Clients learn the
   mapping over `NCLK1`. A host restart invalidates old values.
4. **Unsupported commands fail.** They never report success.
5. **The native client core stays platform independent.** The outputs are WASAPI
   on Windows and [ALSA](roadmap.md) on Linux. `octopi`, the HOME and clock
   host, is not a speaker; `raptop` and `tapepi` are Linux speakers.
6. **Every speaker is a native client.** HOME sends commands without asking what
   a speaker can do.

## From a tap to sound

1. The phone sends the song and its queue (`setPlaylist`) over YouTube's cast
   relay. The receiver library in HOME turns it into `play`.
2. HOME starts a new **epoch**, a number that identifies this one playback.
   Commands and reports from an older epoch are ignored or refused. HOME asks the
   store to fetch the song and its loudness.
3. The speakers start, as below.
4. Each playing speaker reports once a second (`POST /api/observation`). HOME
   takes the position from one of them and tells the phone: when the song starts
   or ends, when its length first arrives, and otherwise every 10 s. If no speaker
   reports playing within 10 s, the start has failed; HOME moves past such a song
   at most twice in a row.
5. An `ended` report moves to the next song in the queue.

Pause holds the speakers, which keep the song loaded. Resume and seek are a new
epoch and a new start at the wanted position.

### Start

1. HOME prepares selected clients in parallel. Each prebuffers and sets its own
   volume; a slow or unreachable speaker does not hold the others back.
2. The first ready speaker establishes the shared HOME clock time, with no
   added lead. HOME sends its `startAt` immediately, including its fixed delay.
3. Each remaining speaker gets that same timeline as soon as it is ready. A
   late speaker starts at the point the song should have reached, so it may
   miss the beginning rather than delay the group.
4. A speaker that fails a step is stopped; the others keep playing. HOME then
   tries to bring it into the running song. A speaker that is already
   unreachable is left out of the start and joins when it answers. A newer playback cancels pending
   starts so an obsolete song cannot be started afterwards.

**In sync or silent.** Each renderer compares its position with that schedule.
After about 30 ms beyond 5 ms it fades out, jumps while silent and fades in
after 200 ms within the limit. It also mutes after 2 s without a usable clock.
This covers what the software can measure, not fixed delays in sound devices.

## Speaker lifecycle

HOME keeps one record per speaker (`home/speaker-state.mjs`): whether it answers,
and what its adapter says it is doing. Command replies write it, and so does a
poll of each selected speaker's `/status` every 3 s.

| Situation | What HOME does |
|---|---|
| A start, speaker unreachable | Leaves it out and owes it a stop. With none reachable, tries them all |
| Pause, stop or volume, speaker unreachable | Sends it, does not wait for it, reports no new error |
| A stop was missed | Sends it again when the speaker answers, for up to two hours |
| A selected speaker is not reporting the running song | Brings it in, unless it is unreachable or its adapter is already playing this epoch |
| Just selected | Brings it in at once |
| Deselected | Pauses it, so selecting it again is quick. With none left selected, stops it |
| HOME restarts | Stops all speakers and loses the queue. HOME does not tell YouTube it is leaving; the phone stays connected, but a song that was playing continues by itself when the phone is back, within 5 minutes; a paused one waits for Play |

Bringing a speaker in means `prepare`, `volume` and `startAt` with the running
song's start time. HOME waits 8 s after a start before it counts a speaker as
missing, tries at most three times 15 s apart, and starts counting again when a
speaker is back after a failed poll.

A speaker also protects itself: after 15 s of playing without an answer from
HOME, the adapter stops the audio.

## Song store

HOME asks for the current song at its start and for the next one 4 s later
(`POST /cache`). When YouTube refuses a lookup as a bot, the store tries again
about 10 s and 30 s later, while the song is still wanted. It downloads one song
at a time with `yt-dlp`, at most
100 MiB each. It keeps up to 2 GiB and evicts songs not played for longest,
favouring those played often. Evicting keeps the metadata and history.
Sticky songs are evicted only after non-sticky candidates; if only sticky songs
remain they can still be evicted to make room. The dashboard exposes sticky and
delete actions by holding a song. Explicit deletion removes its local audio and
queues deletion from every archive, including archives currently offline; song
metadata and listen history remain. Current, queued and streaming songs cannot
be deleted until they are no longer in use.

HOME tells the speakers to preload the next song only once the store has it, so
YouTube is asked once. If the store does not answer, or lacks the song after
60 s, the speakers preload it from YouTube. A skip before the preload loads the
song from YouTube.

For a stored song the adapter passes the renderer the store URL, which `ffmpeg`
reads directly over HTTP. Otherwise the renderer runs `yt-dlp` into `ffmpeg`. If
a store read fails before any audio, it falls back to YouTube.

HOME sends each finished listen to the store (`POST /plays`), and retries until
it is delivered.

### S3 archive

The store can copy itself to one or more S3 buckets, each with its own size
limit. The one installed is a single Garage node on INTEL (`s3archive/`, 20 GiB).
This is replication by the store, not by Garage: each node is independent.

After a download, and every 5 minutes, the store makes each archive hold the
songs most worth keeping that fit its limit, scored as for local eviction. It
prioritizes sticky songs, but may evict them when the archive fills. It
also uploads a dated copy of the database and keeps the last seven. A song
missing locally is taken from the archive before YouTube is asked. An archive
that does not answer is skipped within a few seconds and caught up later, so the
store works alone. `GET /stats` lists each archive's state.

Another archive is another name in `S3ARCHIVE_NAMES` with its own settings
(`s3archive/store-s3archive.env.example`). Without an endpoint the store talks to
AWS S3; that has not been tried.

## Song loudness

The song store reads YouTube's `loudnessDb` with `yt-dlp` and keeps it per song
(`GET /songs/<id>/loudness`, also in the song's `/metadata`). HOME sends the
opposite value, within 12 dB, as `gainDb` in every speaker's `startAt`, so quiet
songs are raised and loud songs lowered toward YouTube's target. The next song's
value is asked ahead. For a song picked out of the blue the lookup takes about
6 seconds on the store host: it starts at 0 dB and the speakers then move to the
gain at 6 dB per second. The renderer turns a block down rather than clip it, so
a quiet song with high peaks gets less than the full boost.

## Clock protocol

Plain text over UDP. The client sends `NCLK1 <id> <t1>`. The server replies to
the sender with `NCLK1 <id> <t1> <t2> <t3>`, all times in nanoseconds. The
renderer accepts a reply only from the IPv4 address and port it sent to. The
protocol has no authentication; use it on a trusted LAN only.
On a cold start the renderer collects ten accepted exchanges back-to-back,
briefly backing off after failures, then returns to its normal 200 ms cadence.
The initial burst estimates offset only; it waits for at least one second of
selected observations before estimating clock drift, avoiding a noisy slope
from a very short sample span. The usual freshness and uncertainty gates apply.

## Adapter and renderer

The deployed launchers set `NEXUS_PERSISTENT_RENDERER=1`: one renderer keeps the
output device open across songs, loads the next one on a worker while the current
one plays, and sends silence in the gaps. It closes after five minutes without a
playing song; on Linux it holds the ALSA device until then. The adapter still
contains an older path with one renderer per song, used when the variable is
unset. Nothing deployed uses it.

Each line on the pipes is one JSON object. Large times travel as strings.

- To the renderer: `load`, `release`, `start` (clock server time, song position
  and `gainDb`), `hold`, `gain`, `quit`, each with an id.
- From it: `hello` with the protocol version, a `reply` per command, sent once it
  is applied, `deviceReady`, `waitingForDevice`, `trackReady`, `trackError`,
  `telemetry` once a second and when a start first sounds, and `error`. The older
  path reports `state` in place of the track messages. Only telemetry may be
  dropped. Its own threads read and write, so the audio thread never waits for the
  adapter.
- The renderer ends when its input closes, so audio stops if the adapter dies.
  On Windows, `yt-dlp` and `ffmpeg` run in a job object; on Linux, child
  processes use parent-death signals and process groups for cleanup.
- The adapter kills a renderer that does not answer a command, or whose audio
  frames stop advancing for 5 s.
- `stop` does not wait behind a running prepare; it ends it.


## Client layout

| Folder | Contents |
|---|---|
| `client/adapter/` | The adapter, the same on every system. One table holds what differs |
| `client/renderer/include/nexus/` | Everything the renderers share: command line, clock, sync, commands, stream start, telemetry, failure log |
| `client/renderer/windows/`, `client/renderer/linux/` | Per system: the main program, its audio output (`wasapi_output.hpp`, `alsa_output.hpp`), `stream_decoder.hpp` (runs `yt-dlp` and `ffmpeg`) and `pipe_io.hpp` (moves the protocol's bytes). Windows also has `queue_estimate.hpp`, which says when a queued block is heard; ALSA reports that itself |
| `client/windows/`, `client/linux/` | Per system: the launcher and the installer that runs on the speaker. Linux also has `runtime.nix`, which builds the renderer and collects what it runs with |
| `client/client-config.json` | Addresses, client IDs and the pinned `yt-dlp` for each system |

Code that behaves the same on both systems goes in the shared folders.

## Audio window

A speaker holds only part of a song: by default 1 minute behind where it plays,
5 minutes ahead, and 1 minute of the next song. HOME owns the setting, the
dashboard changes it, and each prepare, preload and start carries it. A change
applies from the next song a speaker loads. The memory is about 23 MB per minute.

The decoder stops reading when enough is ahead, so `yt-dlp` and FFmpeg wait on
their pipes. A source that ends with an error is restarted at the frame reached,
at most three times without progress. A position outside what is held loads the
song again from there. Until the whole song is decoded, its length comes from
the song store, or from `yt-dlp` for YouTube.

On 2026-12-16 a store source and a YouTube source each sat idle for 7 minutes
behind a full window on Windows and then played to the end. Longer pauses, the
Linux speakers and audio on real speakers have not been checked.

## Code layout

One row for each source file in `home/` and `client/renderer/include/nexus/`,
then the programs outside those folders.
`pwsh scripts/check.ps1 -Only docs` fails when a file has no row or a row has no
file. It does not check descriptions, so update a row when a file's job changes.

### HOME

| File | Owns |
|---|---|
| `home/server.mjs` | Entry point: configuration, playback state, phone receiver, HTTP server. Imports the modules below |
| `home/home-native-group.mjs` | Group start in two steps (prepare, then one start time), joining and retiming one speaker, group stop |
| `home/speaker-state.mjs` | What HOME knows about each speaker: reachable, and what its adapter is doing |
| `home/speaker-wait.mjs` | Keeps a speaker that did not answer last time from holding up pause, stop and volume |
| `home/store-wait.mjs` | Holds the next-song preload until the song store has the song |
| `home/loudness.mjs` | The gain for each song, from YouTube's loudness value in the song store |
| `home/versions.mjs` | Which build each part runs, from its own report, and which are outdated |
| `scripts/https-cert.sh` | Makes the dashboard's certificate on the host and deletes its CA key |
| `https/` | Caddy, which serves the dashboard over HTTPS on port 443 |
| `scripts/component-version.ps1` | Which paths build each part, and its version: the commit count up to their last change |
| `.github/workflows/build.yml`, `ci/` | Builds and tests every platform from a commit, and keeps the binaries with their hashes |
| `scripts/get-build.ps1` | Fetches and verifies what CI built from a commit, for the deploy scripts |
| `scripts/deploy-speakers.ps1` | Installs one commit on all speakers at once |
| `home/volume.mjs` | Each speaker's volume: the phone's volume times the speaker's factor, 0 to 100 % |
| `home/pick-song.mjs` | Plays a song chosen on the dashboard and keeps the phone's queue going after it |
| `home/clock-time.mjs` | Reads the clock server's time, from which starts are scheduled |
| `home/dispatch-queue.mjs` | Runs playback commands one at a time |
| `home/receiver-restart.mjs` | Starts the YouTube receiver again after it stops, for example after an internet outage |
| `home/shutdown.mjs` | Stops the speakers and ends HOME without telling YouTube it is leaving |
| `home/resume-point.mjs` | Saves the song position at shutdown, so the first Play after a restart resumes |
| `home/audio-window.mjs` | Limits of the speakers' audio window, and what each speaker command says about it |
| `home/receiver-diagnostics.mjs` | Bounded session lifecycle diagnostics for receiver recovery |
| `home/player-state-trace.mjs` | Bounded player-state traces after a track request |
| `home/player-state.mjs` | Selects the position for a queue entry pending playback |
| `home/skip-unplayable.mjs` | Moves past a song no speaker can start, at most twice in a row |
| `home/pause-while-starting.mjs` | Keeps a Pause sent while a song is starting, which the library drops |
| `home/keep-queue.mjs` | Puts the queue back when the phone sends Play or Next after a receiver restart |
| `home/receiver-library-patch.mjs` | Applies checked fixes to the pinned receiver library during HOME image builds |
| `home/receiver-status.mjs` | Tracks pairing and receiver errors separately for HOME's status and healthcheck |
| `home/event-log.mjs` | Recent events for the dashboard, and the monitor that polls speakers and the clock server |
| `home/home-paths.mjs` | Where HOME keeps pairing state and configuration |
| `home/group-reporting.mjs` | Chooses a fresh speaker observation for the group position |
| `home/listening-tracker.mjs` | Tracks group listening time across pauses and seeks |
| `home/play-outbox.mjs` | Persists completed listening events and retries delivery to the store |
| `home/ui/index.html` | Dashboard page |
| `home/ui/app.js` | Dashboard behavior |
| `home/ui/style.css` | Dashboard styles |

Main parts of `home/server.mjs`, by name, to search for:

| Part | Names |
|---|---|
| Pairing storage and speaker configuration | `Store`, `validate`, `selectedClients`, `leaderClient` |
| Per-speaker volume, delay changes, next-song loading | `clientVolume`, `sendVolume`, `scheduleRetime`, `schedulePreload` |
| Commands to speakers and their failures | `apiClient`, `queueDispatch`, `partial`, `groupFailure`, `retryStop` |
| Playback state and start | `playback`, `currentPosition`, `state`, `emit`, `startPlayback`, `restartAt` |
| Phone side (`yt-cast-receiver`) | `HomePlayer`, `HomePlaylistRequestHandler`, `receiver`, `pairing` |
| Automatic next song | `naturalAdvance` |
| HTTP routes, including speaker reports (`/api/observation`), settings (`/api/clients`) and the master controls (`/api/volume`, `/api/playback`) | `server` |
| Bringing a missing speaker into the running song | `keepGroupComplete` |

### Shared renderer headers

| File | Owns |
|---|---|
| `client/renderer/include/nexus/renderer_args.hpp` | The renderer's command line |
| `client/renderer/include/nexus/pipe_protocol.hpp` | Format of the control protocol: parses commands, builds replies |
| `client/renderer/include/nexus/pipe_link.hpp` | Moves protocol lines on separate read and write threads |
| `client/renderer/include/nexus/stream_start.hpp` | From a new decoder to a started song: prebuffer, report ready, wait for `start` |
| `client/renderer/include/nexus/pipe_playback.hpp` | While playing: applies commands, fills output blocks, reports telemetry |
| `client/renderer/include/nexus/persistent_session.hpp` | Track switching and silence for the persistent output |
| `client/renderer/include/nexus/store_source.hpp` | Identifies direct store reads and their YouTube fallback |
| `client/renderer/include/nexus/async_track_loader.hpp` | Persistent-renderer track loading on an owning worker |
| `client/renderer/include/nexus/continuous_song_renderer.hpp` | Decoded audio buffer, whole or a window around the playhead, and the cursor that follows the schedule by resampling, or mutes and jumps |
| `client/renderer/include/nexus/live_clock.hpp` | Talks `NCLK1` to the clock server and says whether the result is usable |
| `client/renderer/include/nexus/sync.hpp` | Clock math: estimates the offset and rate between local and clock server time, and converts to it |
| `client/renderer/include/nexus/failure_log.hpp` | Failure file that survives a restart |
| `client/renderer/include/nexus/utc_stamp.hpp` | UTC time as ISO 8601 with milliseconds and `Z`, the stamp every log line uses |
| `client/renderer/include/nexus/stamped_log.hpp` | The renderer's own log file: an output stream that stamps each line in UTC |
| `client/renderer/include/nexus/playback_timeline.hpp` | Used on Windows: compares consumed frames with the audio stream clock |
| `client/renderer/include/nexus/timeline_confidence.hpp` | Used on Windows: decides whether that comparison can be trusted |
| `client/renderer/include/nexus/queue_scheduler.hpp` | Used on Windows: picks the queue depth, from the padding or the trusted comparison |
| `client/renderer/include/nexus/timestamp_alignment.hpp` | Used on Windows: measures how old each stream clock reading is. The queue scheduler needs this to use the finer estimate |

### Programs outside those folders

| Program | Owns |
|---|---|
| `client/adapter/home-v2-adapter.mjs` | The speaker's HTTP service: HOME's commands, reports to HOME |
| `client/adapter/renderer-process.mjs` | One renderer process and its pipes |
| `client/renderer/windows/`, `client/renderer/linux/` | The renderer's main program and audio output |
| `song-store/server.mjs` | The store's HTTP routes |
| `song-store/cache-manager.mjs`, `song-store/capacity.mjs` | Downloading, and eviction |
| `song-store/s3archive.mjs`, `song-store/s3-bucket.mjs` | Copies to the S3 archives, and the S3 calls |
| `scripts/deploy-s3archive.ps1`, `s3archive/` | The Garage node that holds an archive |
| `song-store/probe.mjs`, `song-store/store.mjs` | Metadata and loudness lookup, and the database |
| `song-store/import.mjs` | Adds a song from a file, run by hand in the container |
| `clock/src/main.cpp` | The clock server |
