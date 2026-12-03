# 0001. One repository, three components

Status: accepted, 2026-11-29

## Context
ZIP releases and patch generators left no single source of truth.

## Decision
One Git repository with `home/`, `clock/` and `client/windows/`. Working code is
imported unchanged first. Patch generators and previews are not imported.
Machine settings stay in `nixos-config`.

## Consequences
Shared files are still duplicated between components (`sync-strategies.mjs`
lives in `home/` only; the client has its own start bridge). Shared packages can
be extracted later, behind tests.

**Later clarification (2026-12-03):** This consequence describes the initial
import. The Chromium-era `sync-strategies.mjs` has since been removed; see the
current [architecture](../architecture.md).
