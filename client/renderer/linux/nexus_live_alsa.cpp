// The Linux renderer: plays one song through ALSA, in step with the HOME clock.
// It runs only under the adapter (--pipe). What it does with the song is shared
// with the Windows renderer; this file owns the ALSA stream and says when each
// block will be heard.
#include <alsa/asoundlib.h>
#include <sched.h>
#include <unistd.h>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "nexus/live_clock.hpp"
#include "nexus/pipe_playback.hpp"
#include "nexus/stream_start.hpp"
#include "pipe_link.hpp"
#include "stream_decoder.hpp"

namespace {
std::atomic<bool> run{true};
void on_stop(int) { run = false; }

constexpr unsigned rate = 48000, channels = 2;
// About 10 ms per wake-up and 40 ms queued.
constexpr snd_pcm_uframes_t wanted_period = 480, wanted_buffer = 1920;

// Failures are appended to a file that a new start does not overwrite.
std::string failure_log;
void keep_failure(const std::string& text) {
  if (failure_log.empty()) return;
  const auto now = std::chrono::system_clock::now();
  const std::time_t seconds = std::chrono::system_clock::to_time_t(now);
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000;
  std::tm local{};
  localtime_r(&seconds, &local);
  char stamp[40]{};
  std::snprintf(stamp, sizeof(stamp), "%04d-%02d-%02dT%02d:%02d:%02d.%03d", local.tm_year + 1900,
                local.tm_mon + 1, local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec, static_cast<int>(ms));
  std::ofstream file(failure_log, std::ios::app);
  file << stamp << ' ' << text << '\n';
}

struct AlsaError : std::runtime_error {
  AlsaError(const char* what, int code) : std::runtime_error(std::string(what) + ": " + snd_strerror(code)) {}
};
void check(int code, const char* what) {
  if (code < 0) throw AlsaError(what, code);
}

// An open playback stream of 48 kHz stereo float. ALSA's plug layer converts if
// the device cannot take that.
class Output {
 public:
  explicit Output(const std::string& device) {
    check(snd_pcm_open(&pcm_, device.c_str(), SND_PCM_STREAM_PLAYBACK, 0), "open");
    try {
      configure();
    } catch (...) {
      snd_pcm_close(pcm_);
      throw;
    }
  }
  Output(const Output&) = delete;
  ~Output() {
    snd_pcm_drop(pcm_);
    snd_pcm_close(pcm_);
  }
  snd_pcm_t* pcm() const { return pcm_; }
  snd_pcm_uframes_t period = wanted_period, buffer = wanted_buffer;

 private:
  void configure() {
    snd_pcm_hw_params_t* hw = nullptr;
    snd_pcm_hw_params_alloca(&hw);
    check(snd_pcm_hw_params_any(pcm_, hw), "hardware parameters");
    check(snd_pcm_hw_params_set_access(pcm_, hw, SND_PCM_ACCESS_RW_INTERLEAVED), "interleaved access");
    check(snd_pcm_hw_params_set_format(pcm_, hw, SND_PCM_FORMAT_FLOAT_LE), "float format");
    check(snd_pcm_hw_params_set_channels(pcm_, hw, channels), "stereo");
    check(snd_pcm_hw_params_set_rate(pcm_, hw, rate, 0), "48 kHz");
    check(snd_pcm_hw_params_set_period_size_near(pcm_, hw, &period, nullptr), "period size");
    check(snd_pcm_hw_params_set_buffer_size_near(pcm_, hw, &buffer), "buffer size");
    check(snd_pcm_hw_params(pcm_, hw), "apply hardware parameters");
    check(snd_pcm_hw_params_get_period_size(hw, &period, nullptr), "read period size");
    check(snd_pcm_hw_params_get_buffer_size(hw, &buffer), "read buffer size");
    snd_pcm_sw_params_t* sw = nullptr;
    snd_pcm_sw_params_alloca(&sw);
    check(snd_pcm_sw_params_current(pcm_, sw), "software parameters");
    // The stream starts once the buffer has been filled.
    check(snd_pcm_sw_params_set_start_threshold(pcm_, sw, buffer - period), "start threshold");
    check(snd_pcm_sw_params_set_avail_min(pcm_, sw, period), "wake-up size");
    check(snd_pcm_sw_params(pcm_, sw), "apply software parameters");
  }
  snd_pcm_t* pcm_ = nullptr;
};

struct Args {
  // The first card's hardware, with format conversion but no shared mixer: the
  // "default" device mixes with a buffer too short to play without gaps.
  std::string host, log, stream_track, device = "plughw:0,0";
  int port = 48790, seconds = 30;
  double volume = 0.02;
  bool pipe = false, probe = false;
  int64_t start_position_ms = 0;
};

Args parse(int argc, char** argv) {
  Args a;
  for (int i = 1; i < argc; ++i) {
    const std::string k = argv[i];
    if (k == "--help") {
      std::cerr << "nexus-live-alsa --pipe --host HOME_IP --stream-track YOUTUBE_ID_OR_URL [--port 48790] [--seconds 30]"
                   " [--volume 0.02] [--start-position-ms MS] [--device plughw:0,0] [--log PATH]\n"
                   "nexus-live-alsa --probe [--device plughw:0,0]\n";
      std::exit(0);
    }
    if (k == "--pipe") { a.pipe = true; continue; }
    if (k == "--probe") { a.probe = true; continue; }
    // The adapter passes it for the Windows renderer; ALSA reports its delay itself.
    if (k == "--experimental-scheduler") continue;
    if (i + 1 >= argc) throw std::invalid_argument("Missing value: " + k);
    const std::string v = argv[++i];
    if (k == "--host") a.host = v;
    else if (k == "--port") a.port = std::stoi(v);
    else if (k == "--seconds") a.seconds = std::stoi(v);
    else if (k == "--volume") a.volume = std::stod(v);
    else if (k == "--log") a.log = v;
    else if (k == "--device") a.device = v;
    else if (k == "--stream-track") a.stream_track = v;
    else if (k == "--start-position-ms") a.start_position_ms = std::stoll(v);
    else throw std::invalid_argument("Unknown argument: " + k);
  }
  if (a.probe) return a;
  if (!a.pipe || a.host.empty() || a.stream_track.empty() || a.log.empty() || a.seconds < 1 || a.seconds > 3600 ||
      !(a.volume >= 0 && a.volume <= 1) || a.port < 1 || a.port > 65535 || a.start_position_ms < 0 ||
      a.start_position_ms > 43200000)
    throw std::invalid_argument("Invalid/missing options");
  return a;
}

// Set once the pipe exists, so a fatal error also reaches the adapter.
PipeLink* adapter = nullptr;

int render(const Args& a) {
  adapter = new PipeLink(run);
  char machine[256]{};
  gethostname(machine, sizeof(machine) - 1);
  const auto folder = a.log.find_last_of('/');
  failure_log = (folder == std::string::npos ? std::string() : a.log.substr(0, folder + 1)) + "renderer-errors.log";
  keep_failure("loading track=" + a.stream_track);
  std::ofstream detail(a.log, std::ios::out | std::ios::trunc);
  if (!detail) throw std::runtime_error("Cannot open diagnostic log: " + a.log);
  detail.exceptions(std::ios::badbit);
  detail << "NEXUS LIVE ALSA machine=" << machine << " device=\"" << a.device << "\" host=" << a.host << ":" << a.port << "\n";

  nexus::LiveHomeClock net(a.host, a.port);
  net.start();
  nexus::StreamingPcm pcm;
  const auto make = [&](bool visionos) {
    return std::make_unique<StreamDecoder>(pcm, a.stream_track, visionos, failure_log);
  };
  auto decoder = make(true);
  if (!nexus::prebuffer_stream(decoder, pcm, make, keep_failure, adapter, run, a.start_position_ms, detail)) return 0;
  nexus::PipeCommand start;
  if (!nexus::wait_for_start(*adapter, *decoder, net, run, a.seconds, start)) return 0;
  detail << "START_COMMITTED absoluteHomeNs=" << start.home_ns << "\n";
  if (!nexus::usable(net.snapshot(), nexus::steady_ns())) throw std::runtime_error("HOME clock not ready at START commit");
  auto song = std::make_unique<nexus::ContinuousSongRenderer>(pcm, start.home_ns, a.volume,
                                                              nexus::ContinuousSongRenderer::AbsoluteHomeStart{});
  song->set_start_position(static_cast<double>(start.position_ms) * 48.0);
  nexus::PipePlayback playback(&pcm, std::move(song), a.volume, start.home_ns, start.position_ms, adapter->gain());

  // Real-time priority, for this thread only and not for anything it starts.
  // Without the right to use it, playback runs at normal priority.
  sched_param priority{};
  priority.sched_priority = 10;
  const bool realtime = sched_setscheduler(0, SCHED_FIFO | SCHED_RESET_ON_FORK, &priority) == 0;
  detail << "PRIORITY realtime=" << realtime << "\n";

  // The output stream is opened only now, so a renderer that waits for its start
  // holds no device. When it is lost, a new one is opened and playback rejoins at
  // the right place in the song.
  const auto begin = std::chrono::steady_clock::now();
  const auto in_time = [&] { return run && std::chrono::steady_clock::now() - begin < std::chrono::seconds(a.seconds); };
  uint64_t submitted = 0, underruns = 0;
  bool start_replied = false, opened = false, waiting_logged = false;
  const auto apply = [&](const nexus::PipeCommand& command) {
    playback.apply(command);
    adapter->send(nexus::pipe_reply(command.id));
  };
  const auto reply_to_start = [&] {
    if (!start_replied) adapter->send(nexus::pipe_reply(start.id));
    start_replied = true;
  };
  while (in_time()) {
    try {
      Output output(a.device);
      const auto buffer = output.buffer, period = output.period;
      std::vector<float> block(static_cast<size_t>(buffer) * channels, 0.0f);
      detail << "STREAM rate=" << rate << " periodFrames=" << period << " bufferFrames=" << buffer << "\n";
      detail.flush();
      const auto recover = [&](int code, const char* what) {
        if (code != -EPIPE && code != -ESTRPIPE && code != -EINTR) throw AlsaError(what, code);
        if (code == -EPIPE) ++underruns;
        check(snd_pcm_recover(output.pcm(), code, 1), what);
      };
      opened = true;
      waiting_logged = false;
      reply_to_start();
      int silent_waits = 0;
      auto next_log = std::chrono::steady_clock::now();
      snd_pcm_sframes_t least_delay = 0, most_delay = 0;
      bool measured = false;
      while (in_time()) {
        // A stream that has not started yet only has room to be filled.
        if (snd_pcm_state(output.pcm()) == SND_PCM_STATE_RUNNING) {
          const int ready = snd_pcm_wait(output.pcm(), 250);
          if (ready < 0) { recover(ready, "wait"); continue; }
          if (ready == 0) {
            if (++silent_waits >= 8) throw std::runtime_error("ALSA output stalled for 2 s");
            continue;
          }
        }
        silent_waits = 0;
        // Room and delay from one reading, with the local time beside it.
        snd_pcm_sframes_t room = 0, delay = 0;
        const int read = snd_pcm_avail_delay(output.pcm(), &room, &delay);
        if (read < 0) { recover(read, "delay"); continue; }
        const int64_t now = nexus::steady_ns();
        if (room < static_cast<snd_pcm_sframes_t>(period)) {
          std::this_thread::sleep_for(std::chrono::milliseconds(1));
          continue;
        }
        const size_t fill = std::min(static_cast<size_t>(room), static_cast<size_t>(buffer));
        const auto snap = net.snapshot();
        const bool valid = nexus::usable(snap, now);
        playback.set_gain(adapter->gain());
        nexus::PipeCommand command;
        if (adapter->take(command)) apply(command);
        if (delay < 0) delay = 0;
        // The frames already queued are heard first.
        const double first_local = static_cast<double>(now) + static_cast<double>(delay) * 1e9 / rate;
        const double first_home = valid ? snap.map.to_home_ns(static_cast<int64_t>(first_local)) : 0.0;
        playback.render(block.data(), fill, channels, first_home, valid, now, static_cast<uint64_t>(delay), detail);
        size_t written = 0;
        while (written < fill && run) {
          const auto wrote = snd_pcm_writei(output.pcm(), block.data() + written * channels, fill - written);
          // After an underrun the rest of this block is too late; the cursor
          // finds its place again.
          if (wrote < 0) { recover(static_cast<int>(wrote), "write"); break; }
          written += static_cast<size_t>(wrote);
        }
        submitted += written;
        if (!measured || delay < least_delay) least_delay = delay;
        if (!measured || delay > most_delay) most_delay = delay;
        measured = true;
        if (std::chrono::steady_clock::now() >= next_log) {
          const auto s = playback.stats();
          detail << std::fixed << std::setprecision(3) << "TELEMETRY submitted=" << submitted << " delayFrames=" << delay
                 << " minDelayFrames=" << least_delay << " maxDelayFrames=" << most_delay << " underruns=" << underruns
                 << " clockReady=" << valid << " accepted=" << snap.accepted << " rejected=" << snap.rejected
                 << " estimatedUncertaintyMs=" << (valid ? snap.map.uncertainty_ns / 1e6 : -1)
                 << " songPhaseErrorMs=" << s.phase_error_ms << " songPeakErrorMs=" << s.peak_error_ms
                 << " gateMutes=" << s.gate_mutes << "\n";
          detail.flush();
          measured = false;
          adapter->send(playback.telemetry(submitted, valid, decoder->received_samples(), decoder->done(),
                                        decoder->yt_exit(), decoder->ff_exit()), true);
          next_log = std::chrono::steady_clock::now() + std::chrono::seconds(1);
        }
      }
      break;
    } catch (const std::runtime_error& lost) {
      // A device that never opened is a configuration fault, not a lost one.
      if (!opened) throw;
      if (!waiting_logged) {
        keep_failure(std::string("audio output lost, reopening: ") + lost.what());
        detail << "AUDIO_REOPEN reason=\"" << lost.what() << "\"\n";
        detail.flush();
        waiting_logged = true;
      }
      // Commands still work without a device, and the adapter is told we are alive.
      nexus::PipeCommand command;
      while (adapter->take(command)) apply(command);
      adapter->send("{\"type\":\"waitingForDevice\"}", true);
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
      playback.rejoin();
    }
  }
  net.stop();
  detail << "STOPPED CLEANLY submitted=" << submitted << " underruns=" << underruns << "\n";
  detail.flush();
  if (!detail) throw std::runtime_error("Unable to flush diagnostic log");
  adapter->flush();
  return 0;
}
}  // namespace

int main(int argc, char** argv) {
  try {
    const Args a = parse(argc, argv);
    if (a.probe) {
      Output output(a.device);
      return 0;
    }
    std::signal(SIGINT, on_stop);
    std::signal(SIGTERM, on_stop);
    return render(a);
  } catch (const std::exception& e) {
    keep_failure(std::string("ERROR ") + e.what());
    std::cerr << "ERROR " << e.what() << "\n";
    if (adapter) {
      adapter->send(std::string("{\"type\":\"error\",\"message\":\"") + nexus::pipe_escape(e.what()) + "\"}");
      adapter->flush();
    }
    return 1;
  }
}
