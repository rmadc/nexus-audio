#!/bin/sh
# Builds and tests the renderer for a speaker without Nix, inside a Debian
# container of that speaker's architecture. Packages come from one dated Debian
# snapshot, so a commit builds against the same toolchain later.
# Usage: sh ci/build-debian.sh OUTPUT_DIR
set -eu
out=$1
snapshot=20261216T000000Z
sed -i "s|http://deb.debian.org/\(debian-security\|debian\)|http://snapshot.debian.org/archive/\1/$snapshot|" \
  /etc/apt/sources.list.d/debian.sources
apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update
apt-get -o Acquire::Retries=5 install -y --no-install-recommends g++ cmake make libasound2-dev
# 32-bit ARM needs libatomic.
cmake -S client/renderer -B /tmp/build -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_STANDARD_LIBRARIES=-latomic
cmake --build /tmp/build -j "$(nproc)"
(cd /tmp/build && ctest --output-on-failure)
install -D -m 755 /tmp/build/nexus-live-alsa "$out/nexus-live-alsa"
