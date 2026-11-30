# NixOS settings for a Linux speaker

These belong to the `nixos-config` repository, not to this one. This page records
what the Nexus client needs and a module that provides it. On 2026-11-30 the
module passed `nixos-rebuild dry-build` on `raptop` against `nixos-config`
`main` at `7a96cd4`. **It is not applied.**

That `main` is ahead of what `raptop` runs: it also has `modules/common.nix` and
zram swap. A rebuild from it applies those too.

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

The service was tried as a temporary `systemd-run` unit with the same user,
group and priority limit: muted playback ran with real-time priority and no
underrun. The firewall rule, the sleep and lid settings, the Wi-Fi setting and
mixer persistence were only evaluated, not tried.

## Once, by hand

`raptop`'s `Master` mixer control was at 0% and off on 2026-11-30, so it would
play silently. After the module is applied, turn it on once. Start low and raise
it while listening:

```sh
sudo amixer -c 0 sset Master 40% unmute
```

Persistence saves the level at shutdown. `Speaker` and `Headphone` were at 100%
and on, and `Auto-Mute Mode` was enabled.

## Order

1. Apply the module.
2. Install the client: `pwsh scripts/deploy-client-linux.ps1 -ClientId RAPTOP -Target raptop`.
   The first install before step 1 only copies files. After step 1, run it
   again or start the `nexus-adapter` service.
3. Add `raptop` to HOME (see the [roadmap](roadmap.md), ALSA step 6).
