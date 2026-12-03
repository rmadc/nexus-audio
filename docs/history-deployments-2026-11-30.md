# Historical deployment notes

Recorded on 2026-11-29 and 2026-11-30; not a current installed-state report.
Numbered issue references are in the [historical issue log](history-known-issues-2026-12-02.md).

HOME `4a454bd`, without the browser code, was deployed on 2026-11-30. The
previous release on the host is `cb2ccef`. HOME was healthy and both adapters
were idle afterwards. The user then reported that all works.
Later that day HOME `5075afa`, which allows a start with one speaker, was
deployed; `4a454bd` is now the previous release. The user then reported that
all works.

Installed on 2026-11-30: both speakers at `988432b` (branch `linux-client`);
both installs reported ready. INTEL then played in sync. THINKPAD stayed idle
during that song (known issue 6f) and joined after the next song command. A
headphone test then worked (user). Remote desktop, standby and battery were
not tried on this version.

Installed on 2026-11-30: both speakers at `bc3b817`; both adapters reported
ready. No playback or device change was tried afterwards. The first try, at
`61400ac`, failed after copying the files and left both adapters stopped.

Installed on 2026-11-29: both speakers at `23987f9` and HOME at `61ecb4b`, with the renderer (silent
prepares only, no cast; see known issues 4 and 4a). Run the deploy script from
PowerShell: from Git Bash its `tar` step fails. Earlier at `17e183b`, a muted
test on each then played, paused and restarted at 100, 30 and 200 s without a
relaunch: pause took about 0.45 s, a reusing prepare about 0.33 s and `startAt`
about 0.5 s; INTEL's phase error stayed within 1.1 ms over 26 telemetry lines.
A first prepare took about 5 s. HOME was not part of this test, and nothing was
heard. Install and
rollback were tested earlier on a copy of INTEL's client folder; no rollback was
run on a speaker, and rollback of the renderer is untested. Observations from both speakers
reach the new HOME during playback, but its sync monitor cannot use them (known
issue 3b).

