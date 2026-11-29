#include "nexus/continuous_song_renderer.hpp"
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

// Deliberately always active under NDEBUG / optimized Release builds.
static void require(bool ok, const char* what) {
 if (!ok) { std::cerr << "FAIL: " << what << '\n'; std::exit(1); }
}
static bool near(double a,double b,double tolerance=1e-5) {return std::abs(a-b)<=tolerance;}
int main() {
 const double start=50e9;
 const int64_t start_id=10;
 float b[480*2]{};
 std::vector<float> constant(48000*180,.4f);
 // Startup halfway through a 10 ms callback: exact silence, then fade-in.
 nexus::ContinuousSongRenderer crossing(constant,start_id,1.0);
 crossing.render(b,480,2,start-5e6,true);
 for(int i=0;i<240;++i){require(b[2*i]==0.0f,"pre-start frame must be silent"); require(b[2*i+1]==0.0f,"both channels silent");}
 require(b[2*240]==0.0f,"first song sample starts faded");
 require(b[2*300]>0 && b[2*300]<.4f,"post-start samples fade in");
 require(crossing.stats().started,"crossing must start");
 // A start partway through is silent until the HOME start time, then plays from
 // the requested sample.
 {
  std::vector<float> ramp(48000*3);
  for(size_t i=0;i<ramp.size();++i)ramp[i]=static_cast<float>(i)/static_cast<float>(ramp.size());
  nexus::ContinuousSongRenderer mid(ramp,start_id,1.0);
  mid.set_start_position(48000);
  mid.render(b,480,2,start-20e6,true);
  require(!mid.stats().started&&b[2*479]==0.0f,"mid-song start must wait for the HOME time");
  mid.render(b,480,2,start-5e6,true);
  require(mid.stats().started,"mid-song start must begin in the crossing block");
  for(int i=0;i<240;++i)require(b[2*i]==0.0f,"audio before the start position must be silent");
  require(b[2*240]==0.0f&&b[2*300]>0,"mid-song start fades in");
  mid.render(b,480,2,start+5e6,true);
  require(near(mid.stats().position_frames,48000+720,1.0),"cursor must be at the requested position");
  require(near(b[2*479],ramp[48000+719],1e-4),"samples must come from the requested position");
 }
 {
  const auto play=nexus::parse_transport("NS 123456 93500 ;");
  require(play.valid&&!play.hold&&play.home_ns==123456&&play.position_ms==93500,"play command");
  require(nexus::parse_transport("HOLD ;").valid&&nexus::parse_transport("HOLD ;").hold,"hold command");
  for(const char* bad:{"","NS 123456 93500","NS 123456","NS -1 0 ;","NS 1 -5 ;","HOLD","HOLD ; x","123 ;"})
   require(!nexus::parse_transport(bad).valid,"incomplete or invalid commands are rejected");
 }
 // Clock loss BEFORE first start cannot initiate audio.
 nexus::ContinuousSongRenderer inactive(constant,start_id,1.0);
 inactive.render(b,480,2,0,false);
 require(!inactive.stats().started,"clockless startup must remain idle");
 require(near(b[0],0),"clockless output must be silent");
 // Timestamp jumps must not teleport the playback cursor.
 nexus::ContinuousSongRenderer r(constant,start_id,1.0);
 r.render(b,480,2,start,true);
 double prev=r.stats().position_frames;
 for(int i=1;i<=200;++i){
  double clock_jitter=(i%2?2e6:-2e6);
  r.render(b,480,2,start+i*10e6+clock_jitter,true);
  const auto s=r.stats();
  const double delta=s.position_frames-prev;
  require(delta>=470.39 && delta<=489.61,"cursor must advance with bounded resampling only");
  require(std::abs(s.correction_ppm)<=20000.01,"speed limit must hold");
  for(float sample:b){require(std::isfinite(sample),"audio samples finite"); require(sample>=0 && sample<=.401,"gain must remain bounded");}
  prev=s.position_frames;
 }
 // During network clock loss audio must remain continuous, and stats report holdover.
 for(int i=0;i<10;++i){
  r.render(b,480,2,0,false);
  require(near(b[0],.4f,1e-4),"holdover should not mute song");
  require(r.stats().position_frames>prev,"holdover must advance cursor");
  prev=r.stats().position_frames;
 }
 require(r.stats().holdover_blocks==10,"holdover must be counted");
 // Large clock error: bounded slewing, no hard seek, distinct recovery telemetry.
 for(int i=0;i<150;++i){
  r.render(b,480,2,start+(i+400)*10e6,true);
  const auto s=r.stats();
  const double delta=s.position_frames-prev;
  require(delta>=470.39 && delta<=489.61,"large-error recovery cannot hard seek");
  require(std::abs(s.correction_ppm)<=20000.01,"large-error correction cap");
  prev=s.position_frames;
 }
 require(r.stats().large_error_blocks>0,"large-error diagnostics");
 require(r.stats().recovery_blocks>0,"recovery diagnostics");
 require(r.stats().resets==0,"no hard resets allowed");
 // Constant HOME time causes backwards target error, never reverse audio.
 for(int i=0;i<50;++i){
  r.render(b,480,2,start,true);
  require(r.stats().position_frames>prev,"cursor cannot reverse on stale HOME timestamp");
  prev=r.stats().position_frames;
 }
 // Independent sample-content test: every sample crosses zero at same spacing,
 // not repeated blocks/large jumps; correction disabled in ideal clock conditions.
 std::vector<float> ramp(48000*4);
 for(size_t i=0;i<ramp.size();++i)ramp[i]=static_cast<float>(i)/static_cast<float>(ramp.size());
 nexus::ContinuousSongRenderer ideal(ramp,start_id,1.0);
 for(int block=0;block<200;++block){
  ideal.render(b,480,2,start+block*10e6,true);
  if(block>1){
   const double frame0=block*480.0;
   require(near(b[0],(frame0/ramp.size()),.00005),"ideal clock PCM position must match source");
   require(near(b[0],b[1],1e-7),"stereo duplication matches");
  }
 }
 // Fault detection must run even when compiled with -DNDEBUG.
 require(ideal.stats().corrections==0,"perfect clock should require zero correction");
 std::cout << "PASS: M23 audio continuity, startup, holdover, slew, recovery and PCM content checks\n";
 return 0;
}
