# NixOS settings for a Linux speaker

These belong to the `homelab-nixos` repository, not to this one. This page records
what the Nexus client needs and the module that provides it. The module is in
`homelab-nixos` as `hosts/raptop/nexus-speaker.nix` (pull request 17, merge
`8da1072`) and `raptop` was switched to it on 2026-11-30. That repository is the
source; this summary may fall behind.

## Module

The owning file is `hosts/raptop/nexus-speaker.nix` in the `homelab-nixos`
repository. It defines the adapter service, audio group and priority, TCP
32129, sleep and Wi-Fi power settings, ALSA persistence and `alsa-utils`.
The client files are installed separately by `scripts/deploy-speaker-linux.ps1`
in this repository. Read the module before changing the host.

Checked right after the switch: `alsa-store` and zram swap were active, TCP
32129 was open, the four sleep targets were masked and `wlo1` power saving was
off. `nexus-adapter` was skipped because the client was not yet installed. Before
that, the service was tried as a temporary `systemd-run` unit with the same user,
group and priority limit: muted playback ran with real-time priority and no
underrun.

The switch did not restart `systemd-logind`, which still reported
`HandleLidSwitch` as `suspend`. `sudo systemctl reload systemd-logind` made all four
`ignore` settings live. Closing the lid has not been tried.

The adapter's `POST /command` has no authentication: any device that reaches TCP
32129 can control the speaker.

## Once, by hand

`raptop`'s `Master` mixer control was at 0% and off before the switch. After it,
`Master` read 69% and on, with no `amixer` command run. Set a low level before
the first playback and raise it while listening. This was done at 30%
(-45.75 dB) on 2026-11-30. That was far too quiet to hear well; the user
accepted 75% (-16.5 dB):

```sh
sudo amixer -c 0 sset Master 75% unmute
```

Without `sudo` or the `audio` group, `amixer` cannot open the card. Persistence
saves the level at shutdown. Before the switch, `Speaker` and `Headphone` were at
100% and on, and `Auto-Mute Mode` was enabled.

## Order

All three steps were done for `raptop` on 2026-11-30.

1. Apply the module.
2. Install the client: `pwsh scripts/deploy-speaker-linux.ps1 -ClientId RAPTOP -Target raptop`.
   The first install before step 1 only copies files. After step 1, run it
   again or start the `nexus-adapter` service.
3. Add `raptop` to HOME (see the [historical roadmap](history-roadmap-2026-12-02.md), ALSA step 6).

The runtime is built by CI, not on the speaker: see [builds](operations.md#builds).
The deploy script has the speaker fetch the public packages from the Nix cache
and imports the two paths CI built with `sudo`, which therefore needs no
password.
