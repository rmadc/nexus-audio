# 0004. Jenkins for checks, manual deployment at first

Status: accepted, 2026-11-29

## Decision
Checks live in `scripts/check.ps1`, so they run the same way by hand and in CI.
CI will use the existing Jenkins controller with a native Windows agent for the
renderer. Jenkins is added after basic playback works. Deployment starts as a
manual script. The repository is public.

## Consequences
CI setup does not delay the baseline. A native agent runs repository code
directly on a PC, so it needs an unprivileged account and must not build pull
requests from forks. Compiler license terms apply to build agents.
