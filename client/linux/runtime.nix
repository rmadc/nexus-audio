# Everything a Linux speaker runs besides the adapter and yt-dlp: the renderer,
# built and tested here from the release's source, with Node, FFmpeg and the
# Python that yt-dlp needs. The packages come from the machine's own nixpkgs.
{ pkgs ? import <nixpkgs> { }, runChecks ? true }:
let
  renderer = pkgs.stdenv.mkDerivation {
    name = "nexus-live-alsa";
    src = ./renderer;
    nativeBuildInputs = [ pkgs.cmake ];
    buildInputs = [ pkgs.alsa-lib ];
    doCheck = runChecks;
    checkPhase = "ctest --output-on-failure";
    installPhase = "install -D -m 755 nexus-live-alsa $out/bin/nexus-live-alsa";
  };
in
pkgs.symlinkJoin {
  name = "nexus-client-runtime";
  paths = [ renderer pkgs.nodejs pkgs.ffmpeg-headless pkgs.python3 ];
}
