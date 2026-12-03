# Provenance of the baseline

`import-manifest.sha256` lists every imported file as
`SHA256  repository path  <=  source`. Files were copied byte for byte and
compared by hash. Sources are relative to the lab PC's code folder, except
`octopi-buster:`, which is the old guest container on `octopi`.

| Repository folder | Source |
|---|---|
| `home/` (code, UI, packages) | `nexus-home-isolated-m51`, the HOME that was running on 2026-11-29 |
| `home/tests/` | `nexus-native-sync-m51` |
| `client/windows/agent/` (scripts), now `client/adapter/` and `client/windows/` | `nexus-wasapi-lab` on INTEL, as installed |
| `client/windows/agent/tests/`, now `client/adapter/tests/` | `nexus-native-sync-m51` |
| `client/windows/renderer/`, now `client/renderer/` | `nexus-native-sync-m51` |
| `clock/` (source, CMake) | `octopi-buster:nexus-clock-lab` |

The installed renderer binary on both PCs (SHA256 prefix `81C912C3BA1246B5`)
matches the build output of the M43 source folder. Its C++ files and CMake file
match M51. A binary built from this repository was not compared with it.

On THINKPAD, `start-nexus-adapter.ps1` (its own client ID), both installer
scripts, `native-http-session.mjs` and `run-native-session.mjs` differ from
INTEL. The INTEL versions of the first three were imported. The last two are
lab test tools and were not imported.

Not imported: ZIP releases, patch generators and previews, lab test scripts,
binaries, logs, runtime state, local configuration and backup copies.

Changed after import (see the Git history):

- Removed the test that exercised a patch generator from
  `home/tests/m51-isolated-native.test.mjs`.
- Removed the old Chromium player download from `home/server.mjs`,
  `home/ui/index.html` and `home/ui/style.css`.

The manifest describes the files as imported, not their current state.
