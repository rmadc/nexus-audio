# Runs on the Linux host, from scripts/deploy-server.ps1. Keeps the release folder and
# image of the two newest commits in deployments.log for one service, and
# deletes the older ones. It touches no volume and no other image.
# Usage: sh -s <clock|home> <deployed commit> [--dry-run]
set -eu
service=$1
current=$2
dry=${3:-}
case $service in clock|home|https|song-store) ;; *) echo "Unknown service: $service" >&2; exit 1 ;; esac
cd "$HOME/nexus-audio"

# Newest first, each commit once.
keep=$(awk -v s="$service" '$2==s{c[++n]=$3} END{for(i=n;i>0;i--)if(!seen[c[i]]++){print c[i]; if(++k==2)exit}}' deployments.log)
# Delete nothing unless the log agrees about what was just deployed.
test "$(echo "$keep" | head -n 1)" = "$current" || { echo "deployments.log does not end with $current" >&2; exit 1; }

old() {
  echo "$1" | grep -qE '^[0-9a-f]{40}$' && ! echo "$keep" | grep -qx "$1"
}
echo "keeping $service: $(echo $keep)"
for folder in releases/"$service"/*; do
  name=${folder##*/}
  if [ -d "$folder" ] && old "$name"; then
    echo "delete folder $folder"
    [ "$dry" = --dry-run ] || rm -rf -- "$folder"
  fi
done
for tag in $(docker images --format '{{.Tag}}' "nexus-$service"); do
  if old "$tag"; then
    echo "delete image nexus-$service:$tag"
    # Without --force, an image that a container uses stays.
    [ "$dry" = --dry-run ] || docker rmi "nexus-$service:$tag" >/dev/null
  fi
done
