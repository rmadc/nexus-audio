#!/bin/sh
# Installs a release on a speaker without Nix (Raspberry Pi OS or Debian). It
# uses the system's Node, FFmpeg and Python, and builds the renderer with CMake.
# Needs: nodejs ffmpeg python3 cmake g++ libasound2-dev, and the nexus-adapter
# service. Usage: sh apply-client-debian.sh [--rollback] [--skip-tests]
set -eu
release=$(cd "$(dirname "$0")" && pwd)
lab="${HOME:?}/nexus-client"
rollback=
checks=yes
for arg in "$@"; do
  case $arg in
    --rollback) rollback=yes ;;
    --skip-tests) checks= ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
managed='home-v2-adapter.mjs renderer-process.mjs start-nexus-adapter.sh client.json tools/yt-dlp.txt installed.json version.json bin/nexus-live-alsa'
fail() { echo "$1" >&2; exit 1; }

if [ -n "$rollback" ]; then
  backup=$(ls -d "$lab"/nexus-backups/[0-9]*[0-9] 2>/dev/null | sort | tail -n 1)
  [ -n "$backup" ] || fail 'Nothing to roll back'
  sudo -n systemctl stop nexus-adapter.service
  for name in $managed; do
    if [ -e "$backup/$name" ]; then cp -p "$backup/$name" "$lab/$name"; else rm -f "${lab:?}/${name:?}"; fi
  done
  mv "$backup" "$backup-restored"
  echo "Restored the files saved at ${backup##*/}"
else
  (cd "$release" && sha256sum --quiet -c FILES.sha256) || fail 'The release does not match its hashes'
  commit=$(cat "$release/COMMIT")
  field() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).clientId||"")' "$1"; }
  new_id=$(field "$release/client.json")
  if [ -e "$lab/client.json" ]; then
    old_id=$(field "$lab/client.json")
    [ "$old_id" = "$new_id" ] || fail "This machine is client $old_id, but the release is for $new_id"
  fi
  # Build and test first. A failure leaves the installation alone. 32-bit ARM
  # needs libatomic.
  build="${release:?}/build"
  cmake -S "$release/renderer" -B "$build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_STANDARD_LIBRARIES=-latomic >/dev/null
  cmake --build "$build" -j 1
  if [ -n "$checks" ]; then (cd "$build" && ctest --output-on-failure); fi
  [ -x "$build/nexus-live-alsa" ] || fail 'The renderer was not built (is libasound2-dev installed?)'

  mkdir -p "$lab/tools" "$lab/logs" "$lab/bin"
  save="$lab/nexus-backups/$(date +%Y%m%d-%H%M%S%N)"
  mkdir -p "$save/tools" "$save/bin"
  for name in $managed; do
    if [ -e "$lab/$name" ]; then cp -p "$lab/$name" "$save/$name"; fi
  done
  echo "Previous files saved in $save"
  sudo -n systemctl stop nexus-adapter.service
  for name in home-v2-adapter.mjs renderer-process.mjs start-nexus-adapter.sh client.json version.json; do
    cp "$release/$name" "$lab/$name"
    cmp -s "$release/$name" "$lab/$name" || fail "Copy does not match: $name"
  done
  install -m 755 "$build/nexus-live-alsa" "$lab/bin/nexus-live-alsa"
  sum=$(sha256sum "$release/yt-dlp" | cut -d ' ' -f 1)
  folder="yt-dlp-$(printf %s "$sum" | cut -c 1-12)"
  mkdir -p "$lab/tools/$folder"
  install -m 755 "$release/yt-dlp" "$lab/tools/$folder/yt-dlp"
  echo "$folder" > "$lab/tools/yt-dlp.txt"
  node -e '
    const fs=require("fs");const [release,commit,out]=process.argv.slice(1);
    const files={};
    for(const line of fs.readFileSync(release+"/FILES.sha256","utf8").trim().split("\n")){const [hash,name]=line.split("  ");files[name]=hash;}
    fs.writeFileSync(out,JSON.stringify({commit,installedAt:new Date().toISOString(),files},null,1)+"\n");
  ' "$release" "$commit" "$lab/installed.json"
  echo "Installed $commit as $new_id into $lab"
fi

sudo -n systemctl restart nexus-adapter.service
node -e '
  (async()=>{let problem="No reply";
    for(let i=0;i<25;i++){await new Promise(r=>setTimeout(r,1000));
      try{const health=await (await fetch("http://127.0.0.1:32129/preflight",{signal:AbortSignal.timeout(12000)})).json();
        if(health.readyForIntegration){console.log("The new adapter is ready");return;}
        problem="The new adapter is not ready: "+JSON.stringify(health.items);
      }catch(e){problem="The new adapter does not answer: "+e.message;}}
    console.error(problem+". To go back, run again with -Rollback.");process.exit(1);})();
'
