#pragma once
#include "nexus/timeline_confidence.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace nexus {
// Bounded experimental queue-depth substitution. The reference timestamp is
// still callback-time (not DAC-time); this is NOT acoustic calibration.
// Fail closed: default is padding. No network operations or allocations here.
struct SchedulerDecision {
 bool calibrated=false;
 double active_queue_frames=0;
 double calibrated_queue_frames=0;
 double difference_frames=0;
 const char* reason="legacy-default";
};
class ExperimentalScheduler {
 bool requested_=false;
 unsigned good_=0;
 unsigned bad_=0;
 bool active_=false;
 uint64_t last_epoch_=0;
 bool epoch_initialized_=false;
 public:
 explicit ExperimentalScheduler(bool opt_in=false):requested_(opt_in){}
 SchedulerDecision update(const TimelineConfidence& gate, double predicted_consumed,
                          uint64_t submitted, uint32_t padding, uint32_t rate,
                          bool home_valid, bool timestamp_ready, double timestamp_age_us,
                          uint64_t calibration_epoch=0, bool independent_stream_clock=true) {
  SchedulerDecision out;out.active_queue_frames=padding;
  if(!requested_)return out;
  if(!epoch_initialized_ || calibration_epoch != last_epoch_) {
   good_=0;active_=false;last_epoch_=calibration_epoch;epoch_initialized_=true;
  }
  bool ok=independent_stream_clock&&home_valid&&timestamp_ready&&gate.ready&&rate>=8000&&rate<=384000&&
      std::isfinite(timestamp_age_us)&&timestamp_age_us>=0&&timestamp_age_us<=250&&
      std::isfinite(predicted_consumed)&&predicted_consumed>=0&&
      predicted_consumed<=static_cast<double>(submitted);
  double queue=ok?static_cast<double>(submitted)-predicted_consumed:0;
  double delta=queue-static_cast<double>(padding);
  // 0.75ms guard for timestamp skew across hardware; independent 1ms confidence gate remains.
  if(ok)ok=std::isfinite(queue)&&queue>=0&&queue<=rate/4.0&&
            std::abs(delta)<=rate*0.00075;
  if(!ok){
   good_=0;++bad_;active_=false;
   if(!independent_stream_clock)out.reason="fallback-synthetic-clock";
   else if(!home_valid)out.reason="fallback-home-clock";
   else if(!timestamp_ready || !std::isfinite(timestamp_age_us) || timestamp_age_us<0 || timestamp_age_us>250)
    out.reason="fallback-timestamp";
   else if(!gate.ready)out.reason="fallback-timeline";
   else out.reason="fallback-bounds";
   return out;
  }
  bad_=0;if(good_<1000)++good_;
  out.calibrated_queue_frames=queue;out.difference_frames=delta;
  if(!active_&&good_>=64)active_=true;
  if(active_){out.calibrated=true;out.active_queue_frames=queue;out.reason="calibrated-experimental";}
  else out.reason="warming-up";
  return out;
 }
 bool active() const {return active_;}
};
}
