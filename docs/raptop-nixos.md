# NixOS settings for a Linux speaker

These belong to the `nixos-config` repository, not to this one. This page records
what the Nexus client needs and the module that provides it. The module is in
`nixos-config` as `hosts/raptop/nexus-speaker.nix` (pull request 17, merge
`8da1072`) and `raptop` was switched to it on 2026-11-30. That repository is the
source; the copy below may fall behind.

## Module

For example `hosts/raptop/nexus-speaker.nix`, listed in the `imports` of
`hosts/raptop/configuration.nix`:

```nix
# Makes raptop a Nexus Audio speaker. The client's files are installed separately
# by scripts/deploy-client-linux.ps1 in the nexus-audio repository.
{ pkgs, ... }:
{
  systemd.services.nexus-adapter = {
    description = "Nexus Audio speaker adapter";
    wantedBy = [ "multi-user.target" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" "sound.target" ];
    # Nothing to start until the first deploy has installed the client.
    unitConfig.ConditionPathExists = "/home/ra/nexus-client/start-nexus-adapter.sh";
    unitConfig.StartLimitIntervalSec = 0;
    serviceConfig = {
      User = "ra";
      # The sound card, without adding the user to the group everywhere.
      SupplementaryGroups = [ "audio" ];
      # The renderer asks for real-time priority for its audio thread.
      LimitRTPRIO = 20;
      ExecStart = "/bin/sh /home/ra/nexus-client/start-nexus-adapter.sh";
      Restart = "always";
      RestartSec = 2;
    };
  };

  # HOME reaches the adapter here.
  networking.firewall.allowedTCPPorts = [ 32129 ];

  # A speaker must stay awake, also with the lid closed.
  services.logind.settings.Login = {
    HandleLidSwitch = "ignore";
    HandleLidSwitchExternalPower = "ignore";
    HandleLidSwitchDocked = "ignore";
    IdleAction = "ignore";
  };
  systemd.targets.sleep.enable = false;
  systemd.targets.suspend.enable = false;
  systemd.targets.hibernate.enable = false;
  systemd.targets.hybrid-sleep.enable = false;

  # Wi-Fi power saving is a likely cause of the delay spikes seen on raptop.
  networking.networkmanager.wifi.powersave = false;

  # Keeps the mixer levels across reboots. alsa-utils is for setting them.
  hardware.alsa.enablePersistence = true;
  environment.systemPackages = [ pkgs.alsa-utils ];
}
```

Checked right after the switch: `alsa-store` and zram swap were active, TCP
32129 was open, the four sleep targets were masked and `wlo1` power saving was
off. `nexus-adapter` was skipped because the client is not installed. Before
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
2. Install the client: `pwsh scripts/deploy-client-linux.ps1 -ClientId RAPTOP -Target raptop`.
   The first install before step 1 only copies files. After step 1, run it
   again or start the `nexus-adapter` service.
3. Add `raptop` to HOME (see the [roadmap](roadmap.md), ALSA step 6).
