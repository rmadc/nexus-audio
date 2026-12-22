# Nexus Audio

Multiroom playback controlled from YouTube Music ReVanced. HOME (Node, `home/`)
orchestrates, the clock server (C++, `clock/`) gives one time reference, and the
Windows client (`client/windows/`) plays and synchronizes audio. HOME sends no
audio.

## Read only what the task needs

| Question | File |
|---|---|
| How the parts fit together, which file owns what | `docs/architecture.md` |
| Scope and next step | `docs/roadmap.md` |
| Bugs and traps | `docs/known-issues.md` |
| What is installed and running | `docs/operations.md` |
| Testing with the phone over ADB | `docs/phone-testing.md` |
| Why it is this way | `docs/adr/`, `docs/history.md` |

`docs/handoffs/` is history. When it disagrees with the other documents, the
other documents win. Do not read it unless the task needs history.

## Commands

- Deployed commits and drift from HEAD: `pwsh scripts/status.ps1` (read-only, run it in PowerShell)
- Checks: `pwsh scripts/check.ps1 [-Only docs,node,renderer,clock]`. A pass does not
  prove that audio, phone pairing or synchronization work.
- Deploy a Linux service: `pwsh scripts/deploy-server.ps1 -Service clock|home -Target <ssh host>`
- Install a speaker client: `pwsh scripts/deploy-speaker-windows.ps1 -ClientId <id> [-Target <ssh host>] [-Rollback]`
- Linux speaker: `pwsh scripts/deploy-speaker-linux.ps1 -ClientId <id> -Target <ssh host> [-Rollback]`

## Rules

- Before proposing or making a change, say what else it affects and where it
  breaks these rules or common practice. Say it without being asked.
- Priority is working basic playback, organized and documented. Keep the
  process small, do not carry legacy code forward, and ask when unsure.
- Native playback comes first. Chromium is optional. Each client has one
  correction loop, and each per-speaker delay is applied exactly once.
- This is development with no users, so Nexus services may restart at any time.
  Do not disturb other containers on the Linux host.
- If a test leaves audio playing, stop it yourself.
- Deploy only committed code, from a script that records the commit and file
  hashes. Never edit an installed copy by hand.
- The repository is public. Never commit pairing state (`.home-state/`),
  `home-config.json`, tokens or logs. Commit with the repository's own Git
  identity.
- `.gitattributes` stores files byte for byte. Keep each file's line endings.
- Before adding or caching state in HOME, check the table "Who owns each fact
  in HOME" in `docs/architecture.md`. Read the owner; do not keep a second copy.


## Token use

- Search first, then read line ranges. `home/server.mjs` has very long lines, so
  truncate them (`cut -c1-300`).
- Trim command output. Do not use subagents unless the user asks.
- Record lasting facts in `docs/`, not only in the chat.
- Tell the user when a good point to compact or start a new session arrives.
