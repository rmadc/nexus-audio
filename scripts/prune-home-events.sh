#!/bin/sh
# Keep the two newest saved event logs; the directory contains only these exports.
set -eu
dir="$HOME/nexus-audio/event-log-backups"
dry=${1:-}
[ -d "$dir" ] || exit 0
find "$dir" -mindepth 1 -maxdepth 1 -type f -name '*.json' -printf '%T@ %f\n' | sort -rn | cut -d ' ' -f 2- | tail -n +3 |
while IFS= read -r name; do
  if [ -n "$dry" ]; then printf 'Would remove %s\n' "$dir/$name"; else printf 'Removing %s\n' "$dir/$name"; rm -f -- "$dir/$name"; fi
done
