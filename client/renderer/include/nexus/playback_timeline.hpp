#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <vector>

namespace nexus {
// Signed distance to the nearest periodic HOME-grid boundary. Diagnostic only.
inline double signed_phase_ms(double home_ns, double period_ns) {
 if (!std::isfinite(home_ns) || !std::isfinite(period_ns) || period_ns<=0) return NAN;
 return std::remainder(home_ns,period_ns)/1e6;
}
struct TimelineStats {
 bool ready=false;
 double offset_frames=0, jitter_rms_frames=0;
 unsigned window_samples=0;
 uint64_t outliers=0,resets=0,rejected=0,recalibrations=0,calibration_epoch=0;
 unsigned shift_candidate_samples=0;
};
// Compares observed engine-consumed PCM frames (submitted-padding) with
// IAudioClock stream-frame units. No acoustic/hardware output latency inferred.
// Updates occur only beside GetCurrentPadding, before writing new samples.
class PlaybackTimeline {
 std::deque<double> offsets_;
 std::deque<double> shift_candidates_;
 uint64_t recalibrations_=0;
 uint64_t calibration_epoch_=0;
 static constexpr size_t shift_confirmation=48;
 uint64_t outliers_=0,resets_=0,rejected_=0;
 double last_stream_=-1, last_played_=-1, last_qpc_=-1;
 static constexpr size_t capacity=128;
 static double median(std::vector<double> a){
  if(a.empty())return NAN;
  std::sort(a.begin(),a.end());
  const size_t n=a.size();return n%2?a[n/2]:(a[n/2-1]+a[n/2])*0.5;
 }
public:
 void add(uint64_t submitted,uint32_t padding,uint64_t stream_pos,uint64_t freq,uint64_t qpc100ns,uint32_t rate){
  if(!freq||!qpc100ns||!rate||padding>submitted){++rejected_;return;}
  const double stream=double(stream_pos)*double(rate)/double(freq);
  const double played=double(submitted-padding);
  const double qpc=double(qpc100ns)*1e-7;
  if(!std::isfinite(stream)||!std::isfinite(played)||!std::isfinite(qpc)){++rejected_;return;}
  if(last_qpc_>=0 && (qpc<=last_qpc_ || qpc-last_qpc_>2 || stream<last_stream_ || played<last_played_)){
   offsets_.clear(); shift_candidates_.clear(); ++resets_; ++calibration_epoch_;
  }
  last_stream_=stream;last_played_=played;last_qpc_=qpc;
  const double delta=played-stream;
  if(offsets_.size()>=12){
   std::vector<double> data(offsets_.begin(),offsets_.end());
   double center=median(data);
   std::vector<double> deviations;deviations.reserve(data.size());
   for(double v:data)deviations.push_back(std::abs(v-center));
   double mad=median(deviations);
   // 24 frames = 0.5 ms at 48k. Robust gate also adapts to noisier devices.
   if(std::abs(delta-center)>std::max(24.0,6.0*1.4826*mad)) {
    ++outliers_;
    // A coherent new offset is different from isolated timing spikes. Gather
    // only consecutive observations around one candidate center; never blend
    // these into the trusted model while the experimental scheduler is running.
    if(!shift_candidates_.empty()) {
     std::vector<double> candidates(shift_candidates_.begin(),shift_candidates_.end());
     const double candidate_center=median(candidates);
     if(std::abs(delta-candidate_center)>24.0) shift_candidates_.clear();
    }
    shift_candidates_.push_back(delta);
    if(shift_candidates_.size()>=shift_confirmation) {
     std::vector<double> candidates(shift_candidates_.begin(),shift_candidates_.end());
     const double candidate_center=median(candidates);
     double max_deviation=0;
     for(double x:candidates)max_deviation=std::max(max_deviation,std::abs(x-candidate_center));
     if(max_deviation<=24.0) {
      offsets_=std::move(shift_candidates_);
      shift_candidates_.clear();
      ++recalibrations_; ++calibration_epoch_;
     } else shift_candidates_.clear();
    }
    return;
   }
  }
  shift_candidates_.clear();
  offsets_.push_back(delta);
  if(offsets_.size()>capacity)offsets_.pop_front();
 }
 TimelineStats stats() const {
  TimelineStats s;s.outliers=outliers_;s.resets=resets_;s.rejected=rejected_;s.recalibrations=recalibrations_;s.calibration_epoch=calibration_epoch_;s.shift_candidate_samples=static_cast<unsigned>(shift_candidates_.size());
  s.window_samples=static_cast<unsigned>(offsets_.size());
  if(offsets_.size()<12)return s;
  std::vector<double> data(offsets_.begin(),offsets_.end());
  s.offset_frames=median(data);
  double sum=0;for(auto x:data)sum+=(x-s.offset_frames)*(x-s.offset_frames);
  s.jitter_rms_frames=std::sqrt(sum/data.size());s.ready=true;return s;
 }
 double predict_consumed(uint64_t stream_pos,uint64_t freq,uint32_t rate) const {
  auto s=stats();if(!s.ready||!freq||!rate)return -1;
  return double(stream_pos)*double(rate)/double(freq)+s.offset_frames;
 }
};
}
