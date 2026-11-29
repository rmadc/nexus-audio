# 0003. Native clients own continuous synchronization

Status: accepted (records an earlier decision), 2026-11-29

## Context
With the Chromium player, HOME corrected playback rate and position from client
reports. The user found sync loose, inconsistent and sometimes drifting. The
cause was not measured.

## Decision
Native clients keep time with a local PLL against the shared clock. HOME decides
what plays and when it starts. Chromium is optional and, if it returns, keeps
HOME-side correction. The two methods never act on the same client.

## Consequences
HOME must tell client families apart. Defects in start values are invisible to
a client's own PLL.
