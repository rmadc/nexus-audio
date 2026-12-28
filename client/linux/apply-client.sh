#!/bin/sh
# Runs on a Linux speaker, from a release folder made by
# scripts/deploy-speaker-linux.ps1. Installs the release into the client folder,
# or restores what the last install replaced. The Windows counterpart is
# client/windows/apply-client.ps1.
# Usage: sh apply-client.sh [--rollback] [--lab DIR] [--no-restart]
set -eu
release=$(cd "$(dirname "$0")" && pwd)
lab="$HOME/nexus-client"
rollback=
restart=yes
while [ $# -gt 0 ]; do
  case $1 in
    --rollback) rollback=yes ;;
    --lab) lab=$2; shift ;;
    --no-restart) restart= ;;  # files only; for testing against a scratch folder
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
service=nexus-adapter
managed='home-v2-adapter.mjs renderer-process.mjs start-nexus-adapter.sh client.json tools/yt-dlp.txt installed.json version.json nexus-files.alloy'
fail() { echo "$1" >&2; exit 1; }

# Points the client folder at a runtime, and keeps Nix from collecting it.
use_runtime() {
  nix-store --realise "$1" --add-root "$lab/runtime" >/dev/null
  mkdir -p "$lab/bin"
  ln -sfn ../runtime/bin/nexus-live-alsa "$lab/bin/nexus-live-alsa"
}

if [ -n "$rollback" ]; then
  backup=$(ls -d "$lab"/nexus-backups/[0-9]*[0-9] 2>/dev/null | sort | tail -n 1)
  [ -n "$backup" ] || fail 'Nothing to roll back'
  for name in $managed; do
    if [ -e "$backup/$name" ]; then cp -p "$backup/$name" "$lab/$name"; elif [ "$name" != nexus-files.alloy ]; then rm -f "$lab/$name"; fi
  done
  use_runtime "$(cat "$backup/runtime.path")"
  mv "$backup" "$backup-restored"
  echo "Restored the files saved at ${backup##*/}"
else
  # 1. The whole release must match its recorded hashes before anything changes.
  (cd "$release" && sha256sum --quiet -c FILES.sha256) || fail 'The release does not match its hashes'
  commit=$(cat "$release/COMMIT")
  # 2. CI built and tested the runtime; the deploy script imported it.
  runtime=$(cat "$release/runtime.path")
  case "$runtime" in /nix/store/*-nexus-client-runtime) ;; *) fail 'Invalid runtime path' ;; esac
  nix-store --check-validity "$runtime" || fail 'The runtime is missing'
  node="$runtime/bin/node"
  field() { "$node" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).clientId||"")' "$1"; }
  # A machine keeps its client ID. This catches a wrong -ClientId or -Target.
  new_id=$(field "$release/client.json")
  if [ -e "$lab/client.json" ]; then
    old_id=$(field "$lab/client.json")
    [ "$old_id" = "$new_id" ] || fail "This machine is client $old_id, but the release is for $new_id"
  fi
  # 3. Save what is about to be replaced, then copy.
  mkdir -p "$lab/tools" "$lab/logs"
  # Log files from before the names changed.
  rm -f "$lab"/logs/m28-stream-*.log
  if [ -L "$lab/runtime" ]; then
    save="$lab/nexus-backups/$(date +%Y%m%d-%H%M%S%N)"
    mkdir -p "$save/tools"
    for name in $managed; do
      if [ -e "$lab/$name" ]; then cp -p "$lab/$name" "$save/$name"; fi
    done
    readlink -f "$lab/runtime" > "$save/runtime.path"
    echo "Previous files saved in $save"
  fi
  for name in home-v2-adapter.mjs renderer-process.mjs start-nexus-adapter.sh client.json version.json nexus-files.alloy; do
    cp "$release/$name" "$lab/$name"
    cmp -s "$release/$name" "$lab/$name" || fail "Copy does not match: $name"
  done
  # yt-dlp goes into a folder named by its hash, so a rollback finds the old one.
  sum=$(sha256sum "$release/yt-dlp" | cut -d ' ' -f 1)
  folder="yt-dlp-$(printf %s "$sum" | cut -c 1-12)"
  mkdir -p "$lab/tools/$folder"
  install -m 755 "$release/yt-dlp" "$lab/tools/$folder/yt-dlp"
  echo "$folder" > "$lab/tools/yt-dlp.txt"
  use_runtime "$runtime"
  "$node" -e '
    const fs=require("fs");const [release,commit,runtime,out]=process.argv.slice(1);
    const files={};
    for(const line of fs.readFileSync(release+"/FILES.sha256","utf8").trim().split("\n")){const [hash,name]=line.split("  ");files[name]=hash;}
    fs.writeFileSync(out,JSON.stringify({commit,installedAt:new Date().toISOString(),runtime,files},null,1)+"\n");
  ' "$release" "$commit" "$runtime" "$lab/installed.json"
  echo "Installed $commit as $new_id into $lab"
fi

[ -n "$restart" ] || exit 0
# Alloy reads nexus-files.alloy from this folder, and only when it starts.
if systemctl is-active --quiet alloy.service; then sudo -n systemctl restart alloy.service; fi
# 4. The service comes from the machine's NixOS configuration.
if ! systemctl cat "$service.service" >/dev/null 2>&1; then
  echo "The files are installed, but there is no $service service (see docs/raptop-nixos.md)"
  exit 0
fi
sudo -n systemctl restart "$service.service"
# The new adapter must report ready: renderer, yt-dlp and ffmpeg found, and the
# audio device opens from the service.
"$lab/runtime/bin/node" -e '
  (async()=>{let problem="No reply";
    // The version the files say, which the running adapter must report: an adapter
    // that runs from another folder would answer as ready all the same.
    const wanted=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).commit;
    for(let i=0;i<25;i++){await new Promise(r=>setTimeout(r,1000));
      try{const health=await (await fetch("http://127.0.0.1:32129/preflight",{signal:AbortSignal.timeout(12000)})).json();
        const running=(await (await fetch("http://127.0.0.1:32129/status",{signal:AbortSignal.timeout(3000)})).json()).version?.commit;
        if(running!==wanted){problem=`The running adapter is ${running}, not ${wanted}`;continue;}
        if(health.readyForIntegration){console.log("The new adapter is ready");return;}
        problem="The new adapter is not ready: "+JSON.stringify(health.items);
      }catch(e){problem="The new adapter does not answer: "+e.message;}}
    console.error(problem+". To go back, run again with -Rollback.");process.exit(1);})();
' "$lab/version.json"
