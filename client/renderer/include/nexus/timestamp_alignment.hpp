#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <vector>

namespace nexus {
// Aligns an IAudioClock::GetPosition pair (position, QPC in 100ns units)
// with a separately sampled local QPC instant. The queue scheduler uses the
// sample age and readiness; the other figures are not read by the renderer.
// Clock position is expressed in IAudioClock frequency units, NOT PCM frames.
struct TimestampAlignmentStats {
 bool ready=false;
 size_t samples=0;
 double sample_age_us=0; // median: callback QPC minus timestamp attached to clock sample
 double age_rms_us=0;
 double age_peak_us=0;
 double projected_consumed_frames=0;
 double disagreement_frames=0; // projected consumed minus (submitted-padding)
 double disagreement_rms_frames=0;
 uint64_t rejected=0;
 uint64_t resets=0;
};
class TimestampAlignment {
 struct Sample {double age_us; double disagreement;};
 std::deque<Sample> recent_;
 uint64_t rejected_=0,resets_=0;
 uint64_t last_stream_=0,last_qpc_=0;
 bool seen_=false;
 double projected_=0;
 static double median(std::vector<double> v){if(v.empty())return 0;auto mid=v.begin()+v.size()/2;std::nth_element(v.begin(),mid,v.end());double m=*mid;if(v.size()%2==0){auto low=std::max_element(v.begin(),mid);m=(m+*low)*0.5;}return m;}
 public:
 void add(uint64_t stream_pos,uint64_t stream_frequency,uint64_t stream_qpc_100ns,
          uint64_t callback_qpc_100ns,uint64_t submitted,uint32_t padding,uint32_t mix_rate){
  if(!stream_frequency||!stream_qpc_100ns||!callback_qpc_100ns||!mix_rate||padding>submitted ||
     callback_qpc_100ns<stream_qpc_100ns){++rejected_;return;}
  if(seen_&&(stream_pos<last_stream_||stream_qpc_100ns<=last_qpc_)){
   ++resets_;recent_.clear();seen_=false;
  }
  const double age_us=(static_cast<double>(callback_qpc_100ns)-static_cast<double>(stream_qpc_100ns))*0.1;
  // Guard absurd sample ages so a suspended thread cannot contaminate calibration.
  if(age_us>100000.0){++rejected_;return;}
  const double projected=(static_cast<double>(stream_pos)+static_cast<double>(stream_frequency)*age_us/1e6)
                           *static_cast<double>(mix_rate)/static_cast<double>(stream_frequency);
  const double diff=projected-static_cast<double>(submitted-padding);
  if(!std::isfinite(diff)||!std::isfinite(projected)){++rejected_;return;}
  recent_.push_back({age_us,diff});if(recent_.size()>128)recent_.pop_front();
  projected_=projected;last_stream_=stream_pos;last_qpc_=stream_qpc_100ns;seen_=true;
 }
 TimestampAlignmentStats stats() const {
  TimestampAlignmentStats s; s.samples=recent_.size();s.rejected=rejected_;s.resets=resets_;
  if(recent_.empty())return s;
  std::vector<double> ages,diffs;for(auto &p:recent_){ages.push_back(p.age_us);diffs.push_back(p.disagreement);}
  s.sample_age_us=median(ages);s.disagreement_frames=median(diffs);
  double age2=0,diff2=0,peak=0;
  for(auto&p:recent_){double a=p.age_us-s.sample_age_us,d=p.disagreement-s.disagreement_frames;
   age2+=a*a;diff2+=d*d;peak=std::max(peak,std::abs(a));}
  s.age_rms_us=std::sqrt(age2/recent_.size());s.age_peak_us=peak;
  s.disagreement_rms_frames=std::sqrt(diff2/recent_.size());
  s.projected_consumed_frames=projected_;s.ready=recent_.size()>=32;
  return s;
 }
};
}
