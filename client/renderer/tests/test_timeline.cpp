#include "nexus/playback_timeline.hpp"
#include <iostream>
#include <cstdlib>
#include <cmath>
#define CHECK(c) do{if(!(c)){std::cerr<<"FAIL line "<<__LINE__<<" "<<#c<<"\n";std::exit(1);}}while(0)
int main(){
 using namespace nexus;
 CHECK(std::abs(signed_phase_ms(2.1e9,2e9)-100)<1e-9);
 CHECK(std::abs(signed_phase_ms(1.9e9,2e9)+100)<1e-9);
 PlaybackTimeline t;
 for(int i=0;i<150;i++){
  uint64_t stream=48000+uint64_t(i)*480;
  uint64_t played=stream+1043+(i%3==0?2:0);
  t.add(played+576,576,stream,48000,100000000ULL+uint64_t(i)*100000ULL,48000);
 }
 auto s=t.stats();CHECK(s.ready);CHECK(s.window_samples==128);
 CHECK(std::abs(s.offset_frames-1043)<0.01);
 CHECK(s.jitter_rms_frames<2);
 CHECK(std::abs(t.predict_consumed(200000,48000,48000)-201043)<0.01);
 t.add(48000+150*480+1043+576+250,576,48000+150*480,48000,115000000ULL,48000);
 CHECK(t.stats().outliers==1);CHECK(std::abs(t.stats().offset_frames-1043)<0.01);
 t.add(30,0,10,48000,116000000ULL,48000);
 CHECK(t.stats().resets==1 && !t.stats().ready);
 t.add(1,2,0,48000,117000000ULL,48000);
 CHECK(t.stats().rejected==1);
 std::cout<<"playback timeline tests passed\n";
}
