// What every output backend does the same way: apply the adapter's commands to
// the playing song, fill one output block and report the state. The backend owns
// the audio device and says when each block will be heard.
#pragma once
#include <cmath>
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <iomanip>
#include <memory>
#include <ostream>
#include <sstream>
#include <string>
#include <utility>
#include "nexus/continuous_song_renderer.hpp"
#include "nexus/pipe_protocol.hpp"

namespace nexus {

class PipePlayback {
 public:
  // `song` plays from `stream` and already has its start position.
  PipePlayback(StreamingPcm& stream, std::unique_ptr<ContinuousSongRenderer> song, double volume,
               int64_t home_ns, int64_t position_ms, double gain)
      : stream_(&stream), song_(std::move(song)), volume_(volume), home_ns_(home_ns),
        position_ms_(position_ms), live_gain_(gain) {}

  // The adapter sets the gain. It changes amplitude only, never the cursor.
  void set_gain(double gain) { live_gain_ = gain; }
  void set_balance(double balance) { balance_ = balance; }

  // The song's loudness correction. A new cursor starts with it; a change while
  // the song plays moves there at 6 dB per second.
  void set_song_gain_db(double db) { song_target_ = std::pow(10.0, db / 20.0); }

  // A start or a hold. The caller replies once this returns.
  void apply(const PipeCommand& command) {
    if (command.type == PipeCommand::Type::Hold) {
      fade_out_ = !held_;
      held_ = true;
      return;
    }
    set_song_gain_db(command.gain_db);
    if (!held_ && command.position_ms == position_ms_) {
      // The same start, moved: the speaker's delay changed while it plays.
      song_->retime(command.home_ns);
      home_ns_ = command.home_ns;
    } else {
      // A new cursor over the same decoded song; the stream keeps running.
      home_ns_ = command.home_ns;
      position_ms_ = command.position_ms;
      held_ = false;
      new_cursor();
    }
  }

  // Switch to an independently buffered song without replacing the output
  // device or clock. The owner must keep the new stream alive until replaced.
  // Called on the playback thread at a command boundary.
  void replace_song(StreamingPcm& stream, int64_t home_ns, int64_t position_ms) {
    stream_ = &stream;
    home_ns_ = home_ns;
    position_ms_ = position_ms;
    held_ = false;
    new_cursor();
  }

  // A fresh cursor for the same start, after the output stream was replaced: it
  // lands where the song should be by now, and the gain ramps up from silence.
  void rejoin() {
    new_cursor();
    applied_gain_ = 0;
  }

  // Fills one block. `first_home_ns` is when its first frame will be heard,
  // `wake_ns` is the local time of this call and `queued_frames` is only noted
  // in the trace of a mute. `log` receives that trace.
  void render(float* dst, size_t frames, unsigned channels, double first_home_ns, bool clock_valid,
              int64_t wake_ns, uint64_t queued_frames, std::ostream& log) {
    if (!frames) return;
    if (held_ && !fade_out_) std::fill_n(dst, frames * channels, 0.0f);
    else {
      song_->render(dst, frames, channels, first_home_ns, clock_valid);
      trace(wake_ns, queued_frames, log);
    }
    previous_wake_ns_ = wake_ns;
    if (fade_out_) {
      // Ramp the last block down, so a pause does not click.
      for (size_t i = 0; i < frames; ++i)
        for (unsigned c = 0; c < channels; ++c)
          dst[i * channels + c] *= 1.0f - static_cast<float>(i + 1) / static_cast<float>(frames);
      fade_out_ = false;
    }
    // Linear interpolation prevents clicks when HOME changes volume or mute.
    const double step = (live_gain_ - applied_gain_) / static_cast<double>(frames);
    for (size_t i = 0; i < frames; ++i) {
      const float gain = static_cast<float>(applied_gain_ + step * static_cast<double>(i + 1));
      const double balance = applied_balance_ + (balance_ - applied_balance_) * static_cast<double>(i + 1) / frames;
      for (unsigned c = 0; c < channels; ++c) {
        const double channel_gain = channels < 2 || c > 1 ? 1.0 : c == 0 ? std::min(1.0, (100.0 - balance) / 50.0) : std::min(1.0, balance / 50.0);
        dst[i * channels + c] *= gain * static_cast<float>(channel_gain);
      }
    }
    applied_gain_ = live_gain_;
    applied_balance_ = balance_;
    apply_song_gain(dst, frames, channels);
  }

  ContinuousSongRenderer::Stats stats() const { return song_->stats(); }

  // For the backend's own log.
  bool held() const { return held_; }
  int64_t home_ns() const { return home_ns_; }
  double live_gain() const { return live_gain_; }
  double applied_gain() const { return applied_gain_; }
  uint64_t trace_mute() const { return trace_mute_; }
  const std::string& mute_trace() const { return trace_; }

  // One telemetry line for the adapter. The next one reports a new peak.
  std::string telemetry(uint64_t submitted_frames, bool clock_ready, uint64_t samples, bool stream_done,
                        unsigned long yt_exit, unsigned long ff_exit, uint64_t track_id = 0, int64_t duration_ms = 0) {
    const auto s = song_->stats();
    std::ostringstream m;
    m << std::fixed << std::setprecision(3)
      << "{\"type\":\"telemetry\",\"startHomeNs\":\"" << home_ns_ << "\",\"submittedFrames\":" << submitted_frames
      << ",\"cursorFrames\":" << s.position_frames << ",\"started\":" << ((!held_ && s.started) ? "true" : "false")
      << ",\"held\":" << (held_ ? "true" : "false")
      << ",\"clockReady\":" << (clock_ready ? "true" : "false") << ",\"samples\":" << samples
      << ",\"streamDone\":" << (stream_done ? "true" : "false") << ",\"ytExit\":" << yt_exit << ",\"ffExit\":" << ff_exit
      << ",\"errorMs\":" << s.phase_error_ms << ",\"peakErrorMs\":" << s.peak_error_ms
      << ",\"muted\":" << (s.muted ? "true" : "false")
      << ",\"muteReason\":\"" << s.mute_reason << "\",\"mutes\":" << s.gate_mutes << ",\"liveGain\":" << live_gain_
      << ",\"appliedGain\":" << applied_gain_
      << ",\"trackId\":" << track_id << ",\"durationMs\":" << duration_ms << ",\"bufferStart\":" << stream_->base()
      << ",\"traceMute\":" << trace_mute_ << ",\"trace\":\"" << trace_ << "\"" << "}";
    song_->reset_peak();
    return m.str();
  }

 private:
  void apply_song_gain(float* dst, size_t frames, unsigned channels) {
    const double most = std::pow(10.0, 6.0 * static_cast<double>(frames) / 48000.0 / 20.0);
    const double from = song_gain_ > 0 ? song_gain_ : song_target_;
    const double to = std::clamp(song_target_, from / most, from * most);
    song_gain_ = to;
    float peak = 0;
    for (size_t i = 0; i < frames; ++i) {
      const float gain = static_cast<float>(from + (to - from) * static_cast<double>(i + 1) / static_cast<double>(frames));
      for (unsigned c = 0; c < channels; ++c) {
        dst[i * channels + c] *= gain;
        peak = std::max(peak, std::abs(dst[i * channels + c]));
      }
    }
    // A boosted or already too hot block is turned down as a whole rather than
    // clipped. The level comes back over half a second.
    constexpr double ceiling = 0.98;
    const double wanted = peak > ceiling ? ceiling / peak : 1.0;
    const double next = std::min(wanted, limit_ + static_cast<double>(frames) / 24000.0);
    const double first = std::min(wanted, limit_);
    limit_ = next;
    if (first >= 1 && next >= 1) return;
    for (size_t i = 0; i < frames; ++i) {
      const float gain = static_cast<float>(first + (next - first) * static_cast<double>(i + 1) / static_cast<double>(frames));
      for (unsigned c = 0; c < channels; ++c) dst[i * channels + c] *= gain;
    }
  }

  void new_cursor() {
    song_gain_ = 0;  // jump to the target on the first block
    limit_ = 1;
    song_ = std::make_unique<ContinuousSongRenderer>(*stream_, home_ns_, volume_);
    song_->set_start_position(static_cast<double>(position_ms_) * 48.0);
    fade_out_ = false;
    previous_wake_ns_ = 0;
    // The new start counts its own mutes; drop the previous start's trace.
    recent_.clear();
    capture_.clear();
    trace_ = "none";
    seen_mutes_ = 0;
    trace_mute_ = 0;
    remaining_ = 0;
  }

  // For each new mute: three blocks before it, the one that caused it and eight
  // after, each as error ms / ms since the previous wake-up / queued frames.
  void trace(int64_t wake_ns, uint64_t queued_frames, std::ostream& log) {
    const auto s = song_->stats();
    std::ostringstream sample;
    sample << std::fixed << std::setprecision(2) << s.block_error_ms << '/'
           << (previous_wake_ns_ ? (wake_ns - previous_wake_ns_) / 1e6 : 0.0) << '/' << queued_frames;
    if (s.gate_mutes < seen_mutes_) seen_mutes_ = 0;
    if (s.gate_mutes > seen_mutes_) {
      seen_mutes_ = s.gate_mutes;
      if (!remaining_) {
        capture_.clear();
        for (const auto& x : recent_) capture_ += x + ",";
        capture_mute_ = s.gate_mutes;
        remaining_ = 9;
      }
    }
    if (remaining_) {
      capture_ += sample.str();
      if (--remaining_) capture_ += ",";
      else {
        trace_ = capture_;
        trace_mute_ = capture_mute_;
        log << "GATE mute=" << trace_mute_ << " startHomeNs=" << home_ns_ << " trace=" << trace_ << "\n";
      }
    }
    recent_.push_back(sample.str());
    if (recent_.size() > 3) recent_.pop_front();
  }

  StreamingPcm* stream_;
  std::unique_ptr<ContinuousSongRenderer> song_;
  double volume_;
  double balance_ = 50.0, applied_balance_ = 50.0;
  int64_t home_ns_, position_ms_;
  double live_gain_, applied_gain_ = 1.0;
  bool held_ = false, fade_out_ = false;
  double song_target_ = 1, song_gain_ = 0, limit_ = 1;
  std::deque<std::string> recent_;
  std::string trace_ = "none", capture_;
  uint64_t seen_mutes_ = 0, trace_mute_ = 0, capture_mute_ = 0;
  int remaining_ = 0;
  int64_t previous_wake_ns_ = 0;
};

}  // namespace nexus
