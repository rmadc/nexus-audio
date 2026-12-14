// How a streaming renderer gets from a new decoder to a committed start, the same
// for every output backend: decode enough of the song, report ready only with
// real samples and a usable clock, then wait for the adapter's start.
#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <ostream>
#include <stdexcept>
#include <string>
#include <thread>
#include "nexus/continuous_song_renderer.hpp"
#include "nexus/live_clock.hpp"
#include "nexus/failure_log.hpp"
#include "nexus/pipe_playback.hpp"
#include "nexus/pipe_protocol.hpp"
#include "nexus/renderer_args.hpp"

namespace nexus {

template <class Link, class Decoder>
void report_stream(Link& link, const char* state, const Decoder& decoder) {
  link.send(std::string("{\"type\":\"state\",\"state\":\"") + state + "\",\"samples\":" +
            std::to_string(decoder.received_samples()) + ",\"streamDone\":" +
            (decoder.done() ? "true" : "false") + "}", true);
}

// Waits until the song is decoded one second past the start position (less if the
// song ends first). `link` may be null. `make(false)` builds a decoder that uses
// yt-dlp's default clients, and `note` records why. False: asked to end.
template <class Link, class Decoder, class Make, class Note>
bool prebuffer_stream(std::unique_ptr<Decoder>& decoder, StreamingPcm& pcm, Make make, Note note,
                      Link* link, const std::atomic<bool>& run, int64_t start_position_ms, std::ostream& log) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(120);
  const uint64_t start_samples = static_cast<uint64_t>(start_position_ms) * 48;
  const uint64_t wanted = start_samples + 48000;
  auto next_state = std::chrono::steady_clock::now();
  const auto wait = [&] {
    while (run && decoder->received_samples() < wanted && !decoder->done() &&
           std::chrono::steady_clock::now() < deadline) {
      if (link && std::chrono::steady_clock::now() >= next_state) {
        report_stream(*link, "loading", *decoder);
        next_state += std::chrono::milliseconds(500);
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(25));
    }
  };
  wait();
  if (run && decoder->done() && decoder->received_samples() == 0) {
    // Some songs give nothing through the faster client. yt-dlp's own choice
    // is slower, sometimes by several seconds, but may still play them.
    note("no audio through the visionos client; retrying with yt-dlp's default clients");
    decoder.reset();
    pcm.reset();
    decoder = make(false);
    wait();
  }
  if (!run) return false;
  log << "STREAM_PREBUFFER samples=" << decoder->received_samples() << " ytExit=" << decoder->yt_exit()
      << " ffExit=" << decoder->ff_exit() << "\n";
  log.flush();
  if (decoder->received_samples() < 48000)
    throw std::runtime_error("Stream prebuffer failed: less than 1 second PCM, samples=" +
                             std::to_string(decoder->received_samples()) + " ytExit=" +
                             std::to_string(decoder->yt_exit()) + " ffExit=" + std::to_string(decoder->ff_exit()));
  if (decoder->received_samples() < wanted && !(decoder->done() && decoder->received_samples() > start_samples))
    throw std::runtime_error("Stream prebuffer failed: start position not reached");
  return true;
}

// Reports ready while the clock is usable and waits for the first start. False:
// asked to end. Throws if no start came within `seconds`.
template <class Link, class Decoder>
bool wait_for_start(Link& link, const Decoder& decoder, LiveHomeClock& clock, const std::atomic<bool>& run,
                    int seconds, PipeCommand& start) {
  const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(seconds);
  auto next_state = std::chrono::steady_clock::now();
  while (run && std::chrono::steady_clock::now() < until) {
    const bool clock_ready = usable(clock.snapshot(), steady_ns());
    if (std::chrono::steady_clock::now() >= next_state) {
      report_stream(link, clock_ready ? "ready" : "loading", decoder);
      next_state = std::chrono::steady_clock::now() + std::chrono::milliseconds(clock_ready ? 500 : 100);
    }
    PipeCommand command;
    while (link.take(command)) {
      if (command.type == PipeCommand::Type::Hold) link.send(pipe_reply(command.id));
      else {
        start = command;
        return true;
      }
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  if (!run) return false;
  throw std::runtime_error("Timed out waiting for a start");
}

struct StartedPlayback {
  // Null: the renderer was asked to end before a start.
  std::unique_ptr<PipePlayback> playback;
  // The start command, answered once the output runs.
  uint64_t start_id = 0;
};

// From a new decoder to the playing state of the song at the adapter's start.
template <class Link, class Decoder, class Make>
StartedPlayback start_playback(std::unique_ptr<Decoder>& decoder, StreamingPcm& pcm, Make make, Link& link,
                               LiveHomeClock& clock, const std::atomic<bool>& run, const RendererArgs& args,
                               std::ostream& log) {
  StartedPlayback started;
  if (!prebuffer_stream(decoder, pcm, make, keep_failure, &link, run, args.start_position_ms, log)) return started;
  // Ready means decoded and with a usable clock, so a start can be honoured.
  PipeCommand start;
  if (!wait_for_start(link, *decoder, clock, run, args.seconds, start)) return started;
  log << "START_COMMITTED id=" << start.id << " absoluteHomeNs=" << start.home_ns << "\n";
  log.flush();
  if (!usable(clock.snapshot(), steady_ns())) throw std::runtime_error("HOME clock not ready at START commit");
  // A start that has already passed is fine: the cursor begins where the song
  // should be by now.
  auto song = std::make_unique<ContinuousSongRenderer>(pcm, start.home_ns, args.volume);
  song->set_start_position(static_cast<double>(start.position_ms) * 48.0);
  started.playback = std::make_unique<PipePlayback>(pcm, std::move(song), args.volume, start.home_ns,
                                                    start.position_ms, link.gain());
  started.playback->set_song_gain_db(start.gain_db);
  started.start_id = start.id;
  return started;
}

}  // namespace nexus
