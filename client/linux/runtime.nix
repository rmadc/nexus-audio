# Everything a Linux speaker runs besides the adapter and yt-dlp: the renderer,
# built and tested here from the release's source, with Node, FFmpeg and the
# Python that yt-dlp needs. The nixpkgs revision is pinned here, so a commit
# gives the same runtime wherever it is built.
{ pkgs ? import (fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/f68407657ad294471eb4b2e65d193df26edf729f.tar.gz";
    sha256 = "1956vsp8b0nj2hg9llwk5ad4diz9dw2159camzfydvy2z40wpr8k";
  }) { }
, runChecks ? true }:
let
  renderer = pkgs.stdenv.mkDerivation {
    name = "nexus-live-alsa";
    # Beside this file in a release, one level up in the repository.
    src = if builtins.pathExists ./renderer then ./renderer else ../renderer;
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
