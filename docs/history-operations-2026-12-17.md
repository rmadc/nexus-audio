# Operations history, moved on 2026-12-17

Dated deployment notes and old checks, moved without change from `operations.md`,
which now describes only what is installed. Facts here may be out of date: the
song store's limit is 2 GiB, not the 1 GiB some entries mention, and the song
store database is now archived (see the archive section of `operations.md`).

- On 2026-11-30 the lab files, old renderer builds, all but the two newest
  backups and, on THINKPAD, all but the two newest folders in
  `~\nexus-audio\client-releases\` were moved, not deleted, into the folder
  `archive-20261130` there; its `MOVED.txt` lists them. Both adapters answered
  `/status` afterwards; no new playback was checked. Successful installs keep the two newest client backups and the current
  plus one previous copied release; rollback and failed installs do not prune. On THINKPAD, `nexus-trigger-receiver.ps1` and a
  request file stay for the old lab task `NexusNativeSyncPlay`. That task, and
  `Nexus MPV Lab ThinkPad`, which runs from another folder, were left as they
  were.
  On 2026-12-03, obsolete deployment backups and copied releases were removed
  from that archive; unrelated archived files were retained.
- The earlier PowerShell agent was removed from the repository after v0.1.0.
  `1725188` is the reference for it: it has the three agent scripts and an
  installer that registers both tasks. Restoring from it is untested.
  Checked on 2026-11-30, ignoring line endings and byte order marks: the agent
  scripts and the launcher on both speakers matched versions in Git. 40 other
  PowerShell contents in the speaker folders, mostly lab tools in the archives,
  are not in Git, including THINKPAD's `nexus-trigger-receiver.ps1`. Do not
  delete the archives expecting Git to restore them. Other file types there
  were not compared.
---

On 2026-12-03, stereo renderer `742dceb` was installed on INTELI7 and THINKPAD.
Both adapters reported ready; passive telemetry showed playback on both, and
the user reported it looked fine. Sixteen Windows renderer tests passed, including
left/right separation through timing corrections. Stereo separation and acoustic
synchronization were not independently measured. See the [deployment notes]
(history-deployments-2026-11-30.md) for earlier releases and test limits.
---

On 2026-12-03, `raptop` received client `5d9331b`, including stereo renderer
`742dceb`. The Nix build passed all 17 Linux renderer tests, including the Linux
decoder process test, and the restarted adapter reported ready. This install has
not been verified by listening, and its rollback has not been run. The Linux
client `9e4580f` was subsequently installed with the shared-store address;
the adapter reported ready and RAPTOP received HTTP 200 for a stored song.
Playback from that source has not yet been verified by ear.

It was added to HOME on 2026-11-30 while music was playing. It joined that song
and followed a later song change. The user accepted the volume with `Master` at
75%; `Master` is the first thing to check if `raptop` is very quiet. Its renderer
logs showed no underrun and no gate mute in 37 telemetry lines. The user judged
it in sync by ear with `RAPTOP` at delay 0, `INTELI7` at 20 ms and `THINKPAD` at 0.
That was a short listen; it was not measured.
---

On 2026-12-03 the faster cold-clock startup was deployed to INTELI7 and THINKPAD
at `9e61816` and RAPTOP at `ff6d8bc`. Installers reported ready and the user
reported playback was good. RAPTOP's test phase was skipped at the user's
request. See the [startup measurements](measurements/2026-12-03-store-direct.md)
for the pre-deployment measurements and their limits.

On 2026-12-03 HOME commit 4234818 was deployed healthy with first-ready
speaker starts. Live logs showed INTELI7 receiving start before RAPTOP finished
preparing, followed by all three joining; the user reported playback was fine.
Late speakers join the shared timeline and can miss the beginning. Clock
calibration still requires ten accepted exchanges.


On 2026-12-03 HOME commit e0c137f was deployed healthy with its group
start lead set to zero for a listening experiment. HOME still waits for all
selected speakers to prepare and uses a shared timeline, so late commands may
skip the beginning; independent speaker start was not implemented. HOME now
uses the configured Docker local log rotation. Playback testing remains pending.


On 2026-12-03 HOME and all three speaker clients were deployed at commit
59f06da with persistent renderers enabled. HOME and all clients reported ready;
a live 404 verified HOME request logging. Nix ran all 19 Linux renderer tests.
Playback, cross-speaker synchronization and the five-minute idle period still
need a real listening check. HOME events were backed up before restarting.
---

On 2026-12-03 HOME and the song store were updated to `55cacb3` for play history.
Both reported healthy and HOME reached the store history endpoint. Automated
tests passed; on a real group playback the stored Bella Ciao track recorded one
play after passing the threshold. A muted-leader correction was then deployed
in HOME `5fc818d`; its group-audibility logic passed automated tests but has not
yet been verified in a real muted-leader playback. The recorded play survived
the HOME restart. The prior HOME release `55cacb3` and store release `b398805`
were retained for rollback. HOME event
logs were saved under `~/nexus-audio/event-log-backups/` before the update.

Earlier on 2026-12-03 HOME `a147739` deployed healthy. `/`, `/app.js` and `/style.css`
returned HTTP 200; `/api/state` reported a pairing code present, no error and
the three configured clients. The user later reported normal playback;
receiver recovery after an actual outage remains untested.
The previous HOME release was `351cdb4`; the later deployment pruned it. The
event log was saved on the host under `~/nexus-audio/event-log-backups/` before the
restart; keep those logs out of the repository.
---

Checked on 2026-11-29: clean build, healthy with a pairing code, no error,
`/data` identical after a container restart, dashboard reachable from INTELI7, and
both adapters answered the container on 32129. About 75 MiB of memory when idle.
The other containers kept their IDs and start times. The phone then paired with
a TV code. The [first cast](measurements/2026-11-29-first-cast-home-container.md)
started on both speakers with bad sync. Later playback was accepted by ear (see
the deployment notes); host reboot recovery was not verified.
---

The lab HOME on INTELI7 was run by hand. Its folders are now in
`Code\multiroom_cleanup`; the command has not been run since the move. Do not use
it together with the container:

```powershell
node "$HOME\Code\multiroom_cleanup\nexus-native-sync-m51\start-isolated-home.mjs" "$HOME\Code\multiroom_cleanup\nexus-home-isolated-m51" --native
```
---

On 2026-12-03, song-store `b398805` was deployed healthy to Octopi and the
same commit installed on INTELI7 and THINKPAD; both adapters reported ready.
The imported test song `Jl2Ef5BMiZg` returned HTTP 200 on both machines. A
silent prepare logged the store as source on each: 2.97 s INTELI7, 3.12 s
THINKPAD. These are single measurements with no comparison. The user later
reported that the track played fine; acoustic synchronization was not measured.
The database and audio are not backed up.

On 2026-12-03 HOME and the store were updated to `9e4580f`. Both reported
healthy; the previous HOME `5fc818d` and store `55cacb3` were retained for
rollback. The pinned yt-dlp reported version 2026.11.23. A manual cache request
for a previously heard track completed and its audio returned HTTP 200. The
1 GiB limit and eviction were exercised with small automated fixtures, not a
full real disk. A live group test then cached the current and queued tracks; all three
speakers sent progress reports and HOME advanced to the next track. Their
preloads used YouTube because they began before the store download finished.
Reference failover and the real 1 GiB limit have not been tested on hardware. HOME's prior event log is in `~/nexus-audio/event-log-backups/`.

