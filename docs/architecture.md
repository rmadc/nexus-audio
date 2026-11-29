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
 |  adapter (Node) -> agent (PowerShell)            |
 |        -> renderer (C++, WASAPI) ----------------+
 |             <- yt-dlp + ffmpeg (audio source)    |
 +--------------------------------------------------+
```

HOME and the clock server run on the Linux host. The speaker PCs run the client
scripts from this repository with the lab-built renderer. See [operations](operations.md).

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
   output. ALSA may be added later. The Linux host is not a speaker.
6. **Mixed Chromium and native groups are rejected.**

## Playback start today

1. HOME sends `prepare` to every selected client. Each one prebuffers.
2. While waiting, each renderer publishes the current clock server time in a
   `READY` marker.
3. HOME picks a start time in Windows clock time, adds a measured clock offset
   per client, and sends `startAt`.
4. Each adapter converts that value into clock server nanoseconds
   (`native-start-bridge.mjs`).
5. The renderer treats that value as the moment of the song's first sample.

Steps 3 and 4 give clients **different** start values. This is a defect; see
[known issues](known-issues.md). The intended design is that HOME picks one
value in clock server time and sends the same value to every client.

## Clock protocol

Plain text over UDP. The client sends `NCLK1 <id> <t1>`. The server replies to
the sender with `NCLK1 <id> <t1> <t2> <t3>`, all times in nanoseconds. The
renderer accepts a reply only from the IPv4 address and port it sent to. The
protocol has no authentication; use it on a trusted LAN only.

## Chromium backend

The first version played through a Chromium player, with HOME correcting
playback rate and position. The user found its sync loose, inconsistent and
sometimes drifting. The cause was not measured. The native client replaced it.
Chromium is optional and is not part of this baseline. Some Chromium code
remains inside the imported `home/server.mjs`.
