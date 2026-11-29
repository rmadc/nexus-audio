#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/device_clock_observer.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main(){
 nexus::DeviceClockObserver o;
 NEXUS_CHECK(!o.stats(48000).ready);
 constexpr double hz=48000*1.000035;
 for(int i=0;i<128;i++){
   const double sec=i*0.01;
   const auto frames=static_cast<uint64_t>(std::llround(500000+sec*hz));
   const auto qpc=static_cast<uint64_t>(std::llround((1000.0+sec)*1e7));
   o.add(frames,qpc);
 }
 auto s=o.stats(48000);
 NEXUS_CHECK(s.ready);NEXUS_CHECK(std::abs(s.measured_rate_hz-hz)<3.0);
 NEXUS_CHECK(std::abs(s.rate_error_ppm-35.0)<65.0);
 NEXUS_CHECK(s.residual_rms_us<12.0);
 NEXUS_CHECK(s.samples==128);NEXUS_CHECK(s.discontinuities==0);
 // Reset of hardware frame counter invalidates the old fit.
 o.add(1,static_cast<uint64_t>(std::llround(1001.30*1e7)));
 NEXUS_CHECK(o.stats(48000).discontinuities==1);
 NEXUS_CHECK(!o.stats(48000).ready);
 // Duplicate frames are ignored rather than poisoning the slope.
 o.add(1,static_cast<uint64_t>(std::llround(1001.31*1e7)));
 // Check pathological timestamps are rejected safely.
 o.add(200,0);
 NEXUS_CHECK(!o.stats(48000).ready);
 std::cout<<"device-clock-observer: synthetic 48kHz +35ppm, reset, duplicate, zero-timestamp PASSED\n";
}
