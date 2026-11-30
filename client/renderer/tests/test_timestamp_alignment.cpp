#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/timestamp_alignment.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main(){
 nexus::TimestampAlignment a;
 const uint64_t qpc=100000000000ULL;
 for(int i=1;i<=100;i++){
  // 10ms position step, 125us clock-sample age; fixed 1043-frame counter offset.
  uint64_t pos=static_cast<uint64_t>(i)*480;
  uint64_t timestamp=qpc+static_cast<uint64_t>(i)*100000;
  uint64_t callback=timestamp+1250;
  uint64_t consumed=pos+6+1043;
  a.add(pos,48000,timestamp,callback,consumed+576,576,48000);
 }
 auto s=a.stats();NEXUS_CHECK(s.ready);NEXUS_CHECK(s.samples==100);
 NEXUS_CHECK(std::abs(s.sample_age_us-125.0)<0.001);
 NEXUS_CHECK(std::abs(s.disagreement_frames+1043.0)<0.001);
 NEXUS_CHECK(s.age_rms_us<0.001);NEXUS_CHECK(s.disagreement_rms_frames<0.001);
 a.add(100,48000,qpc+10100000,qpc+10101250,50000,576,48000);
 NEXUS_CHECK(a.stats().resets==1);
 a.add(1,0,1,2,100,0,48000);NEXUS_CHECK(a.stats().rejected==1);
 std::cout<<"timestamp alignment synthetic: PASS; age=125us; offset=-1043 frames; reset counted\n";
}
