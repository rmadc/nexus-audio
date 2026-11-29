# 0002. HOME and clock in Docker; clock on host networking

Status: accepted, 2026-11-29

## Context
The old HOME and clock ran in a legacy Debian Buster container.

## Decision
HOME and the clock server run as separate Docker containers on the Linux host.
The clock server uses host networking, so no NAT sits between it and the
speakers. Windows clients run natively because they need the user's audio
session.

## Consequences
Host networking is a starting point, not a measured result. Docker's default
bridge network may be compared later by measuring clock round trips from both
speakers. Those figures describe the clock exchange, not the audible offset.
HOME's network mode is not decided here.
