#!/bin/sh
# Builds and tests the NixOS speaker runtime and writes it as something a speaker
# can install without compiling: the two store paths that exist nowhere else
# (the renderer and the runtime that joins it), and the list of the others, which
# the speaker fetches from the public Nix cache.
# Usage: sh ci/export-runtime.sh OUTPUT_DIR
set -eu
out=$1
mkdir -p "$out"
runtime=$(nix-build client/linux/runtime.nix --no-out-link)
renderer=$(nix-store --query --references "$runtime" | grep -- '-nexus-live-alsa$')
echo "$runtime" > "$out/runtime.path"
nix-store --query --requisites "$runtime" | grep -v -x -e "$runtime" -e "$renderer" > "$out/runtime.requires"
nix-store --export "$renderer" "$runtime" > "$out/runtime.nar"
