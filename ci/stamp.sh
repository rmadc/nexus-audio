#!/bin/sh
# Records which commit built the files of an artifact, and their hashes.
# Usage: sh ci/stamp.sh DIR COMMIT
set -eu
cd "$1"
echo "$2" > COMMIT
find . -type f ! -name SHA256SUMS -printf '%P\n' | sort | xargs -d '\n' sha256sum > SHA256SUMS
cat SHA256SUMS
