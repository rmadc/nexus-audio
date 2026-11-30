#pragma once
#include "nexus/playback_timeline.hpp"
#include <cmath>
#include <cstdint>

namespace nexus {
// Observability gate only. A confident stream-to-queue correspondence is not
// evidence of acoustic latency or synchronized loudspeakers.
struct TimelineConfidence {
 bool ready=false;
 double uncertainty_frames=0;
 double predicted_padding_frames=0;
 double padding_error_frames=0;
 const char* reason="warming-up";
};
inline TimelineConfidence assess_timeline(const TimelineStats& s,
 double predicted_consumed_at_sample, uint64_t submitted, uint32_t observed_padding,
 double max_rms_frames=12.0) {
 TimelineConfidence result;
 if(!s.ready || s.window_samples<64) return result;
 // Historical resets must not permanently poison confidence after a fully
 // warmed, independently validated new calibration window.
 // A reset increments the calibration epoch, which the scheduler observes.
 if(!std::isfinite(s.jitter_rms_frames)||s.jitter_rms_frames>max_rms_frames) {
  result.reason="jitter-high";return result;
 }
 if(!std::isfinite(predicted_consumed_at_sample)||predicted_consumed_at_sample<0) {
  result.reason="invalid-prediction";return result;
 }
 // Correlation is measured after GetCurrentPadding and GetPosition sequentially.
 // The two observations are not simultaneous; their difference includes timing skew.
 result.uncertainty_frames=s.jitter_rms_frames;
 result.predicted_padding_frames=double(submitted)-predicted_consumed_at_sample;
 result.padding_error_frames=result.predicted_padding_frames-double(observed_padding);
 if(result.predicted_padding_frames < -48 || result.predicted_padding_frames > 48000) {
  result.reason="queue-out-of-range";return result;
 }
 if(std::abs(result.padding_error_frames)>48.0) { // 1 ms at 48k
  result.reason="queue-disagrees";return result;
 }
 result.ready=true;result.reason="diagnostic-only";return result;
}
// Stateful jitter hysteresis: admission requires <=12 frames RMS, but a
// previously accepted epoch may continue until >16 frames RMS. All other
// independent safety conditions (queue agreement, finite prediction, limits,
// timestamp, HOME clock, and synthetic-clock rejection) remain unchanged.
class TimelineConfidenceHysteresis {
 bool admitted_=false;
 bool epoch_seen_=false;
 uint64_t epoch_=0;
 public:
 TimelineConfidence update(const TimelineStats& stats, double predicted_consumed,
                           uint64_t submitted, uint32_t padding) {
  if (!epoch_seen_ || epoch_ != stats.calibration_epoch) {
   admitted_=false; epoch_=stats.calibration_epoch; epoch_seen_=true;
  }
  auto result=assess_timeline(stats,predicted_consumed,submitted,padding,
                              admitted_?16.0:12.0);
  admitted_=result.ready;
  return result;
 }
 bool admitted() const {return admitted_;}
};

}
