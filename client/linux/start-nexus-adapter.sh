#!/bin/sh
# Starts the adapter from the client folder this script is in. The systemd
# service runs it; it logs to standard output, which the journal keeps. The
# Windows counterpart is client/windows/start-nexus-adapter.ps1.
set -eu
# Only shell built-ins until PATH is set: a service may start with almost none.
case $0 in */*) lab=$(cd "${0%/*}" && pwd) ;; *) lab=$(pwd) ;; esac
PATH="$lab/runtime/bin:$PATH"
export PATH
# client.json is written by scripts/deploy-speaker-linux.ps1.
field() {
  node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];if(!v)process.exit(1);console.log(v)' "$lab/client.json" "$1" ||
    { echo "client.json lacks $1" >&2; exit 1; }
}
home_url=$(field homeUrl)
client_id=$(field clientId)
export NEXUS_CLIENT_DIR="$lab"
export NEXUS_PERSISTENT_RENDERER=1
export NEXUS_HOME_OBSERVATION_URL="$home_url/api/observation"
export NEXUS_OBSERVATION_CLIENT_ID="$client_id"
exec node "$lab/home-v2-adapter.mjs"
