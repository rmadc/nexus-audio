#include "nexus/stream_frame_correlator.hpp"
#include <cstdlib>
#define REQUIRE(x) do { if(!(x)){std::cerr << "FAIL line " << __LINE__ << ": " << #x << "\n";std::exit(1);} } while(false)
#include <cmath>
#include <iostream>
int main(){
 nexus::StreamFrameCorrelator c;
 constexpr unsigned rate=48000;
 // Synthetic WASAPI clock: 100ns QPC, stream units/second = 48000.
 // Engine consumed frame counter offset by a fixed 960 frames.
 for(int i=0;i<200;i++){
  auto pos=static_cast<uint64_t>(48000+i*480); // starts at frame 48000
  c.add(pos+960+576,576,pos,rate,100000000ULL+i*100000ULL,rate);
 }
 auto s=c.stats(rate);
 REQUIRE(s.ready && s.accepted==200 && s.resets==0);
 REQUIRE(std::abs(s.offset_frames-960)<1e-5);
 REQUIRE(s.offset_rms_frames<1e-5 && std::abs(s.offset_drift_frames)<1e-5);
 REQUIRE(std::abs(s.observed_stream_rate_hz-rate)<0.01);
 // Treat a reset as re-acquisition, rather than fabricating a continuous model.
 c.add(100,0,50,rate,130000000ULL,rate);
 REQUIRE(c.stats(rate).resets==1 && !c.stats(rate).ready);
 c.add(1,2,0,rate,130010000ULL,rate); // padding > submitted invalid
 REQUIRE(c.stats(rate).rejected==1);
 // Non-frame clock units correctly converted using GetFrequency.
 nexus::StreamFrameCorrelator d;
 for(int i=0;i<100;i++)d.add(1000+i*480+480,480,100000+i*1000,100000,100000000ULL+i*100000ULL,rate);
 auto q=d.stats(rate);REQUIRE(q.ready);REQUIRE(std::abs(q.observed_stream_rate_hz-rate)<0.01);
 std::cout<<"stream frame correlation synthetic tests passed\n";
}
