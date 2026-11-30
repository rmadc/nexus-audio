# Handoff: ALSA client, after step 5

Written 2026-11-30. History only: when it disagrees with the other documents in
`docs/`, they win. Verify the state with Git before relying on it.

## State

- Branch `linux-client`, **never pushed**. It contains `main` (through pull
  request 5) and no pull request is open. The commit that adds this file is its
  tip. `.vscode/` is untracked and stays out.
- Both Windows speakers run `988432b`. A headphone test passed on it (user);
  remote desktop and battery were tried only on an earlier version.
- HOME was deployed from `main` by another session on 2026-11-30. See
  [operations](../operations.md). Its old worktree, `nexus-audio-cleanup`, was
  no longer listed by Git.
- The client layout was cleaned up: see "Client layout" in
  [architecture](../architecture.md).
- ALSA steps 1 to 5 are written ([roadmap](../roadmap.md)). Nothing is installed
  on `raptop`: there is no `~/nexus-client`. Scratch builds are in
  `~/nexus-audio-dev`.

## Next

1. NixOS settings: [raptop-nixos](../raptop-nixos.md). They are **not applied**
   and `nixos-config` was not edited. Show the user the change first. Its local
   `main` is ahead of what `raptop` runs (`modules/common.nix`, zram), so a
   rebuild applies those too.
2. `raptop`'s `Master` mixer control was muted at 0%. Turn it on, starting low.
3. First run of `scripts/deploy-client-linux.ps1`. Only its parts have been
   tested, from uncommitted files into a scratch folder.
4. Step 6: add `raptop` to HOME in the dashboard, then the user listens. No
   sound has been heard from `raptop` yet, and sync against the Windows speakers
   is unmeasured. HOME has not been tried with this adapter.

## Open

- Known issue 6f: HOME ignores a restarted adapter's reports until the next
  song, so a speaker may not rejoin (`home/server.mjs`, observation sequence
  check). A small fix, not started.
- Why the THINKPAD adapter task once ended is unknown (known issue 6d).
- The user wants cleanup kept high priority and both client sides laid out
  properly. Old names such as `m28-stream` and `home-v2-adapter` remain.

## Testing notes

- `raptop`: `ssh raptop`. Build with `nix-shell -p cmake gcc gnumake pkg-config
  alsa-lib`. Without the service, opening the sound card needs
  `sudo -n -g audio`.
- Run SSH and `tar` deploy steps from PowerShell. From Git Bash, use
  `/c/Windows/System32/OpenSSH/ssh.exe`; its `tar` breaks the Windows release.
- `pkill -f` over SSH can match its own shell. Write the pattern as
  `'testlab/[h]ome-v2-adapter'`.
- A muted real-device test can join a past start: take `startHomeNs` and
  `videoId` from a speaker's `/status`, send gain 0 first, and keep the real
  HOME out of a test adapter. The scripts used for this were temporary and are
  not in the repository.
- A deploy to a speaker stops its playback.
