// How many frames are queued ahead of the block being written, which says when
// that block is heard. WASAPI's padding is the safe answer. Once the stream clock
// has agreed with it for long enough, the finer estimate from the clock is used
// instead. ALSA reports its delay itself and needs none of this.
#pragma once
#include <windows.h>
#include <audioclient.h>
#include <cmath>
#include <cstdint>
#include "nexus/playback_timeline.hpp"
#include "nexus/queue_scheduler.hpp"
#include "nexus/timeline_confidence.hpp"
#include "nexus/timestamp_alignment.hpp"
#include "wasapi_output.hpp"

// One per output stream: everything learned is about that stream's clock.
class QueueEstimate {
 public:
  QueueEstimate(IAudioClock* clock, uint32_t rate) : clock_(clock), rate_(rate) {
    if (!QueryPerformanceFrequency(&qpc_frequency_) || qpc_frequency_.QuadPart <= 0)
      throw std::runtime_error("QPC frequency unavailable");
    check(clock_->GetFrequency(&stream_frequency_), "StreamClockFrequency");
  }

  // Reads the stream clock. Call it right after reading the padding and before
  // queueing more audio.
  void observe(uint64_t submitted, uint32_t padding) {
    UINT64 qpc = 0;
    observed_ = SUCCEEDED(clock_->GetPosition(&position_, &qpc));
    if (!observed_) return;
    timeline_.add(submitted, padding, position_, stream_frequency_, qpc, rate_);
    LARGE_INTEGER now{};
    if (!QueryPerformanceCounter(&now)) return;
    const auto now_100ns = static_cast<uint64_t>(
        (static_cast<long double>(now.QuadPart) * 10000000.0L) / qpc_frequency_.QuadPart);
    alignment_.add(position_, stream_frequency_, qpc, now_100ns, submitted, padding, rate_);
  }

  // The estimate for the block about to be written, from the last observation.
  nexus::QueueDecision decide(uint64_t submitted, uint32_t padding, bool home_clock_valid) {
    const auto stats = timeline_.stats();
    const double consumed = (observed_ && stats.ready)
        ? timeline_.predict_consumed(position_, stream_frequency_, rate_) : -1.0;
    const auto confidence = hysteresis_.update(stats, consumed, submitted, padding);
    const auto alignment = alignment_.stats();
    // A stream clock that only repeats the padding says nothing new.
    return scheduler_.update(confidence, consumed, submitted, padding, rate_, home_clock_valid,
                             observed_ && alignment.ready, alignment.sample_age_us, stats.calibration_epoch,
                             std::abs(stats.offset_frames) > 0.5);
  }

  nexus::TimelineStats timeline() const { return timeline_.stats(); }

 private:
  IAudioClock* const clock_;
  const uint32_t rate_;
  LARGE_INTEGER qpc_frequency_{};
  UINT64 stream_frequency_ = 0, position_ = 0;
  bool observed_ = false;
  nexus::PlaybackTimeline timeline_;
  nexus::TimestampAlignment alignment_;
  nexus::TimelineConfidenceHysteresis hysteresis_;
  nexus::QueueScheduler scheduler_;
};
