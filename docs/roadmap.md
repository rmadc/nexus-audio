# Roadmap

Basic playback is working on the documented home setup, as judged by ear. The
remaining release checks and limits are in [known issues](known-issues.md).
Detailed earlier plans, ALSA tests and cache research are in the
[historical roadmap](history-roadmap-2026-12-02.md).

## Basic playback and reliability

- Verify a fresh Windows speaker installation and real rollback; the existing
  deploy script expects an installed folder and task.
- Verify a single shared start value and fixed delay with suitable measurement;
  renderer phase error alone is not acoustic sync.
- Test speaker shutdown on HOME loss, automatic next song, phone position on
  song changes, and per-speaker mute on real hardware.
- Complete real-hardware acceptance of the original scope: casting, group start,
  stop, song changes, volume, pause and resume, including starting partway
  through a song. Record what was actually heard and what was measured.
- Verify host reboot recovery and the receiver restart after an internet outage.
- Keep builds and deployments repeatable; the existing scripts record commits
  and hashes. Automated deployment (Argo CD for the containers, Ansible for the
  speakers) is planned in [delivery plan](delivery-plan.md).

## Wanted next

- **Windows log retention:** evaluate established Windows-compatible logging
  libraries or system facilities for the adapter and renderer file logs,
  including decoder stderr and safe rotation while playback is active. Avoid a
  custom logging framework; container logging is configured separately.
- **Song store:** measure preparation and reliability beyond the initial
  INTELI7 and THINKPAD test. One group playback recorded one play; broader real
  checks of pauses, seeks and retry remain. Automated tests cover the 80%
  threshold, pauses, seeks and retry deduplication.
  Test reference failover and measure stored-track preparation on all three
  speakers. Automatic current/next caching passed a live check; the 2 GiB
  eviction policy was tested with small fixtures, not a full real disk. Backups and playlist/likes integration are later work. HOME must not
  send audio. The historical roadmap records prior research.
- **Speaker management:** add, remove and re-address clients in the dashboard,
  validating a new URL against `/capabilities`; then consider discovery. Host
  names or DHCP reservations are alternatives to fixed IPs where supported.
- **Acoustic calibration:** use a laptop microphone to estimate actual speaker
  delay. The delay remains a HOME setting applied once, outside the sync loop;
  measurement depends on listening position.

## Later, if wanted

More sync graphs and calibration, general seeking, or an optional Chromium
backend. Linux ALSA playback was installed and heard on `raptop` on 2026-11-30;
see [operations](operations.md) and the historical roadmap for test limits.
