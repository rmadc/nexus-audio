# Architecture

## Overview

```text
 Phone (YouTube Music ReVanced, TV-code pairing)
        |
        v
 +--------------------------- Linux host (Docker) ---+
 |  HOME  (Node)                Clock server (C++)   |
 +----|------------------------------^---------------+
      | HTTP commands (TCP 32129)    | NCLK1 over UDP 48790
      | observations (TCP 32127) ^   |
      v                          |   |
 +------------- each Windows speaker PC ------------+
 |  adapter (Node) <-> renderer over its pipes      |
 |        -> renderer (C++, WASAPI) ----------------+
 |             <- yt-dlp + ffmpeg (audio source)    |
 +--------------------------------------------------+
```

HOME and the clock server run on the Linux host. The speaker PCs run the client
scripts and the renderer from this repository. See [operations](operations.md).

## Who is responsible for what

**HOME** is the only authority for phone pairing, queue, playback state, group
membership, the shared timeline, volume, mute, per-speaker fixed delay and the
dashboard. HOME sends no audio.

**Clock server** answers timestamp requests. It changes no clock.

**Each client** fetches and buffers the audio itself, estimates the clock
server's monotonic time, and corrects its own playback with a local
phase-locked loop (PLL).

## Rules

1. **One correction loop per client.** HOME must not apply rate or seek
   correction to a native client.
2. **Fixed delay is not drift.** The per-speaker delay is a manual setting owned
   by HOME. It is applied exactly once and never fed into the PLL.
3. **Monotonic time is local to the clock server's machine.** Clients learn the
   mapping over `NCLK1`. A host restart invalidates old values.
4. **Unsupported commands fail.** They never report success.
5. **The native client core stays platform independent.** WASAPI is the current
   output. An ALSA output is [planned](roadmap.md). The Linux host is not a
   speaker.
6. **Every speaker is a native client.** HOME refuses one that does not declare
   itself so.

## Playback start today

1. HOME sends `prepare` to every selected client. Each one prebuffers.
2. HOME reads the clock server's time, adds 0.5 s and sends that one value,
   plus each speaker's delay, in `startAt`. No client converts it.
3. The renderer treats it as the moment of the song's first sample. A renderer
   that gets it late starts at the point the song should have reached.
4. A speaker that fails a step is stopped; the others start. HOME then tries to
   bring it into the running song.

**In sync or silent.** Each renderer compares its position with that schedule.
Beyond 5 ms it fades out, jumps while silent and fades in after 200 ms within
the limit. It also mutes after 2 s without a usable clock. This covers what the
software can measure, not fixed delays in sound devices.

## Clock protocol

Plain text over UDP. The client sends `NCLK1 <id> <t1>`. The server replies to
the sender with `NCLK1 <id> <t1> <t2> <t3>`, all times in nanoseconds. The
renderer accepts a reply only from the IPv4 address and port it sent to. The
protocol has no authentication; use it on a trusted LAN only.

## Removed Chromium backend

The first version played through a Chromium player, with HOME correcting
playback rate and position. The user found its sync loose, inconsistent and
sometimes drifting. The cause was not measured. The native client replaced it.
Its code was removed from HOME after v0.1.0; Git has it. Chromium could return
later as an optional backend. The adapter still answers `/clock`, which only that
code used.

## Client layout

| Folder | Contents |
|---|---|
| `client/adapter/` | The adapter, the same on every system. One table holds what differs |
| `client/renderer/include/nexus/` | Everything the renderers share: command line, clock, sync, commands, stream start, telemetry, failure log |
| `client/renderer/windows/`, `client/renderer/linux/` | Per system: the main program, its audio output (`wasapi_output.hpp`, `alsa_output.hpp`), `stream_decoder.hpp` (runs `yt-dlp` and `ffmpeg`) and `pipe_io.hpp` (moves the protocol's bytes). Windows also has `queue_estimate.hpp`, which says when a queued block is heard; ALSA reports that itself |
| `client/windows/`, `client/linux/` | Per system: the launcher and the installer that runs on the speaker. Linux also has `runtime.nix`, which builds the renderer and collects what it runs with |
| `client/client-config.json` | Addresses, client IDs and the pinned `yt-dlp` for each system |

Code that behaves the same on both systems goes in the shared folders.

## Adapter and renderer

The adapter runs one renderer per loaded song and keeps it for pause, resume and
seek. Each line on the pipes is one JSON object. Large times travel as strings.

- To the renderer: `start` (clock server time and song position), `hold`,
  `gain`, `quit`, each with an id.
- From it: `hello` with the protocol version, a `reply` per command, sent once
  it is applied, `state` while loading and ready, `telemetry` once a second and
  `error`. Only telemetry may be dropped. Its own threads read and write, so
  the audio thread never waits for the adapter.
- The renderer ends when its input closes, so audio stops if the adapter dies.
  `yt-dlp` and `ffmpeg` are in a job object that ends with the renderer.
- The adapter kills a renderer that does not answer a command, or whose audio
  frames stop advancing for 5 s. It stops audio itself after 15 s of playing
  without hearing from HOME.
- `stop` does not wait behind a running prepare; it ends it.

