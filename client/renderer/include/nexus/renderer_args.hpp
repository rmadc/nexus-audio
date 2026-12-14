// The command line every renderer takes. It runs only under the adapter
// (--pipe), or checks its audio output (--probe).
#pragma once
#include <cstdint>
#include <stdexcept>
#include <string>

namespace nexus {

struct RendererArgs {
  std::string host, log, stream_track, device;
  int port = 48790, seconds = 30;
  double volume = 0.02;
  bool pipe = false, probe = false, help = false, persistent = false;
  int64_t start_position_ms = 0;
};

inline const char* const renderer_usage =
    "--pipe --host HOME_IP (--stream-track YOUTUBE_ID_OR_URL | --persistent) --log PATH [--port 48790] [--seconds 30]"
    " [--volume 0.02] [--start-position-ms MS]";

// `device` is the renderer's default output name. Empty: it has no --device
// option and always uses the system's default output.
inline RendererArgs parse_renderer_args(int argc, char** argv, const std::string& device = std::string()) {
  RendererArgs a;
  a.device = device;
  for (int i = 1; i < argc; ++i) {
    const std::string k = argv[i];
    if (k == "--help") { a.help = true; return a; }
    if (k == "--pipe") { a.pipe = true; continue; }
    if (k == "--probe") { a.probe = true; continue; }
    if (k == "--persistent") { a.persistent = true; continue; }
    if (i + 1 >= argc) throw std::invalid_argument("Missing value: " + k);
    const std::string v = argv[++i];
    if (k == "--host") a.host = v;
    else if (k == "--port") a.port = std::stoi(v);
    else if (k == "--seconds") a.seconds = std::stoi(v);
    else if (k == "--volume") a.volume = std::stod(v);
    else if (k == "--log") a.log = v;
    else if (k == "--stream-track") a.stream_track = v;
    else if (k == "--start-position-ms") a.start_position_ms = std::stoll(v);
    else if (k == "--device" && !device.empty()) a.device = v;
    else throw std::invalid_argument("Unknown argument: " + k);
  }
  if (a.probe) return a;
  if (!a.pipe || a.host.empty() || (!a.persistent && a.stream_track.empty()) || a.log.empty() || a.seconds < 1 || a.seconds > 3600 ||
      !(a.volume >= 0 && a.volume <= 1) || a.port < 1 || a.port > 65535 || a.start_position_ms < 0 ||
      a.start_position_ms > 43200000)
    throw std::invalid_argument("Invalid/missing options");
  return a;
}

}  // namespace nexus
