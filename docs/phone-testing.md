# Testing with the phone

How to drive and observe YouTube Music ReVanced over ADB. Seen on 2026-12-08
with the app and Android release current then. Recheck after an app or Android update.

```powershell
$adb = "$HOME\Code\ADB-platform-tools\adb.exe"
$app = 'app.revanced.android.apps.youtube.music'
```

The phone needs USB debugging. While it casts to HOME, its media controls act
on the cast.

## Control

```powershell
& $adb shell cmd media_session dispatch pause
```

`play`, `pause`, `next` and `previous` were tested. `next` while paused starts
playing. The command also lists `play-pause`, `stop`, `rewind` and
`fast-forward`, which were not tested.

Load a song and its queue on the connected cast (replace both `<id>` with a
video id):

```powershell
& $adb shell "am start -a android.intent.action.VIEW -d 'https://music.youtube.com/watch?v=<id>&list=RDAMVM<id>' $app"
```

What ADB cannot do:

- Tap the screen: `input tap` fails with `INJECT_EVENTS` denied.
- Connect the cast. That can need a tap on the "Connect to ..." banner. After
  one HOME deploy the phone reconnected without it.

## Observe

```powershell
& $adb shell "cat /proc/uptime; dumpsys media_session"
```

In the app's session:

- `state=PlaybackState`: `state` and `position` in milliseconds. While playing,
  the current position is `position` plus the time since `updated`, which counts
  milliseconds of uptime (first line of the output).
- `actions`: allowed controls. Bit 32 is Next.
- `metadata` and `queueTitle`: current title, artist and queue size.
- `volumeType=REMOTE`: `current` out of `max` is the cast volume.

Screenshot, without passing the image through the shell:

```powershell
& $adb shell screencap -p /sdcard/nexus.png
& $adb pull /sdcard/nexus.png $env:TEMP\nexus.png
```

Screenshots can show account details. Never commit them.

The app's own cast messages are in logcat under tags starting `YT.MDX`:

```powershell
& $adb shell "logcat -d --pid=`$(pidof $app) | grep YT.MDX"
```

## The HOME side

Check that a command reached HOME before blaming HOME for ignoring it:

```powershell
ssh octoprint "docker logs --since 2m nexus-audio-home-1 2>&1 | grep -E 'receiver-command|doPlay|dispatch-start'"
```

`GET /api/log` has the events and `GET /api/state` the playback position. The
state also holds the pairing code, so do not print it whole.

## App behavior to expect

- A Pause sent about 0.6 seconds after the app's own Next never left the phone.
  At 1.2 seconds and later it arrived.
- At the last queue entry with autoplay off, Next is disabled.
- The progress bar counts on its own between HOME's updates, which come at most
  every 10 seconds.

Open phone display problems are in [known issues](known-issues.md).

Pause at the end of every test:

```powershell
& $adb shell cmd media_session dispatch pause
```
