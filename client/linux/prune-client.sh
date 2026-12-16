#!/bin/sh
# Keep two rollback backups and two copied releases after a successful install.
set -eu
lab=$1; releases=$2; client=$3; commit=$4; dry=${5:-}
case "$client" in ''|*[!A-Za-z0-9_-]*) exit 2;; esac
case "$commit" in *[!0-9a-f]*|'') exit 2;; esac
[ "${#commit}" -eq 40 ] || exit 2
# A speaker without Nix has no runtime folder; it uses the system's Node.
node="$lab/runtime/bin/node"; [ -x "$node" ] || node=node
installed=$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).commit' "$lab/installed.json")
id=$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).clientId' "$lab/client.json")
[ "$installed" = "$commit" ] && [ "$id" = "$client" ] || { echo 'Installed client does not match; nothing removed' >&2; exit 1; }
remove() { if [ -n "$dry" ]; then printf 'Would remove %s\n' "$1"; else printf 'Removing %s\n' "$1"; rm -rf -- "$1"; fi; }
if [ -d "$lab/nexus-backups" ]; then
  find "$lab/nexus-backups" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E '^[0-9]{8}-[0-9]{15}$' | sort -r | tail -n +3 |
  while IFS= read -r name; do remove "$lab/nexus-backups/$name"; done
fi
if [ -d "$releases" ]; then
  [ -d "$releases/$commit-$client" ] || { echo 'Current copied release missing; release cleanup skipped' >&2; exit 1; }
  find "$releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -rn | cut -d ' ' -f 2- |
  grep -E "^[0-9a-f]{40}-$client$" | grep -vx "$commit-$client" | tail -n +2 |
  while IFS= read -r name; do remove "$releases/$name"; done
fi
