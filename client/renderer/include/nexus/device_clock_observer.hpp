#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <limits>

namespace nexus {
// Diagnostics only. WASAPI IAudioClock2::GetDevicePosition gives a hardware
// frame position and a corresponding QPC timestamp in 100-ns units. This does
// NOT establish which submitted PCM frame is currently audible.
struct DeviceClockStats {
 bool ready=false;
 uint64_t samples=0, discontinuities=0;
 double measured_rate_hz=0.0;
 double rate_error_ppm=0.0;
 double residual_rms_us=0.0;
 double residual_peak_us=0.0;
 double observed_span_s=0.0;
};
class DeviceClockObserver {
 struct Sample {double frames; double seconds;};
 std::deque<Sample> samples_;
 uint64_t total_=0, discontinuities_=0;
 static constexpr size_t max_samples=128;
 static constexpr double min_span_s=0.25;
public:
 void add(uint64_t frame, uint64_t qpc100ns){
  if(!qpc100ns)return;
  const Sample x{static_cast<double>(frame), static_cast<double>(qpc100ns)*1e-7};
  if(!samples_.empty()){
   const Sample& last=samples_.back();
   // Device resets/clock discontinuities require reacquiring a new model.
   if(x.seconds<=last.seconds || x.frames<last.frames ||
      (x.seconds-last.seconds)>2.0){++discontinuities_;samples_.clear();}
   else if(x.frames==last.frames)return;
  }
  samples_.push_back(x);++total_;
  while(samples_.size()>max_samples)samples_.pop_front();
 }
 DeviceClockStats stats(double nominal_hz)const {
  DeviceClockStats out{};out.samples=total_;out.discontinuities=discontinuities_;
  if(samples_.size()<8||!std::isfinite(nominal_hz)||nominal_hz<=0)return out;
  // Rebase to avoid cancellation with long uptime QPC values.
  const double f0=samples_.front().frames,t0=samples_.front().seconds;
  double xx=0,xy=0,yy=0, mx=0,my=0;
  const double n=static_cast<double>(samples_.size());
  for(auto& s:samples_){mx+=(s.seconds-t0)/n;my+=(s.frames-f0)/n;}
  for(auto& s:samples_){double x=(s.seconds-t0)-mx,y=(s.frames-f0)-my;xx+=x*x;xy+=x*y;yy+=y*y;}
  out.observed_span_s=samples_.back().seconds-t0;
  if(xx<1e-10||out.observed_span_s<min_span_s)return out;
  const double slope=xy/xx;
  if(!std::isfinite(slope)||slope<=0)return out;
  double squares=0,peak=0;
  for(auto& s:samples_){double x=(s.seconds-t0)-mx,y=(s.frames-f0)-my;
   double residual_us=(y-slope*x)/slope*1e6;
   squares+=residual_us*residual_us;peak=std::max(peak,std::abs(residual_us));}
  out.ready=true;out.measured_rate_hz=slope;
  out.rate_error_ppm=(slope/nominal_hz-1.0)*1e6;
  out.residual_rms_us=std::sqrt(squares/n);out.residual_peak_us=peak;
  return out;
 }
};
} // namespace nexus
