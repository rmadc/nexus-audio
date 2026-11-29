#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <limits>

namespace nexus {
// Shared-mode stream-position consistency diagnostic. Frame zero is arbitrary:
// submitted - padding measures the render engine's consumed frames, not sound
// emitted at the loudspeaker. IAudioClock is an independent audio-stream clock.
// Offset agreement is diagnostic, never a verified physical latency.
struct StreamFrameStats {
 bool ready=false;
 uint64_t accepted=0, resets=0, rejected=0;
 double observed_stream_rate_hz=0;
 double stream_rate_delta_ppm=0;
 double offset_frames=0;
 double offset_rms_frames=0;
 double offset_peak_frames=0;
 double offset_drift_frames=0;
 double span_s=0;
};
class StreamFrameCorrelator {
 struct Sample {double s, played, qpc_s;};
 std::deque<Sample> history_;
 uint64_t accepted_=0,resets_=0,rejected_=0;
 static constexpr std::size_t max_samples=256;
 static constexpr double max_gap=2.0;
public:
 void add(uint64_t submitted, uint32_t padding, uint64_t stream_position,
          uint64_t stream_frequency, uint64_t qpc100ns, uint32_t mix_rate) {
  if(!stream_frequency||!qpc100ns||!mix_rate||padding>submitted) {++rejected_;return;}
  // WASAPI IAudioClock frequency specifies units/sec; convert to seconds first.
  const double stream_seconds=static_cast<double>(stream_position)/static_cast<double>(stream_frequency);
  const double s=stream_seconds*static_cast<double>(mix_rate);
  const double played=static_cast<double>(submitted-padding);
  const double qpc_s=static_cast<double>(qpc100ns)*1e-7;
  if(!std::isfinite(s)||!std::isfinite(played)||!std::isfinite(qpc_s)) {++rejected_;return;}
  if(!history_.empty()) {
   auto& last=history_.back();
   if(qpc_s<=last.qpc_s || s<last.s || played<last.played || qpc_s-last.qpc_s>max_gap) {
    ++resets_;history_.clear();
   } else if(s==last.s || played==last.played) {++rejected_;return;}
  }
  history_.push_back({s,played,qpc_s});++accepted_;
  if(history_.size()>max_samples)history_.pop_front();
 }
 StreamFrameStats stats(uint32_t mix_rate) const {
  StreamFrameStats v{};v.accepted=accepted_;v.resets=resets_;v.rejected=rejected_;
  if(history_.size()<12||!mix_rate)return v;
  const auto& first=history_.front();const auto& last=history_.back();
  v.span_s=last.qpc_s-first.qpc_s;
  if(v.span_s<0.2)return v;
  // Rebase clock/position differences before regression to preserve precision.
  const double n=static_cast<double>(history_.size());
  double mx=0,my=0;
  for(const auto& x:history_){mx+=(x.qpc_s-first.qpc_s)/n;my+=(x.s-first.s)/n;}
  double xx=0,xy=0;
  for(const auto& x:history_){auto dx=(x.qpc_s-first.qpc_s)-mx;xx+=dx*dx;xy+=dx*((x.s-first.s)-my);}
  if(xx<=1e-12)return v;
  v.observed_stream_rate_hz=xy/xx;
  if(!std::isfinite(v.observed_stream_rate_hz)||v.observed_stream_rate_hz<=0)return v;
  v.stream_rate_delta_ppm=(v.observed_stream_rate_hz/mix_rate-1)*1e6;
  // A stable nonzero intercept is expected: the clock may have an arbitrary
  // origin and the engine may hold additional queued/processed frames.
  const double origin_offset=first.played-first.s;
  double total=0,sq=0,peak=0;
  for(const auto& x:history_){double d=(x.played-first.played)-(x.s-first.s);
   total+=d/n;
  }
  for(const auto& x:history_){double d=(x.played-first.played)-(x.s-first.s)-total;
   sq+=d*d/n;peak=std::max(peak,std::abs(d));}
  v.offset_frames=origin_offset+total;
  v.offset_rms_frames=std::sqrt(sq);
  v.offset_peak_frames=peak;
  v.offset_drift_frames=(last.played-first.played)-(last.s-first.s);
  v.ready=true;return v;
 }
};
}
