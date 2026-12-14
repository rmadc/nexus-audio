#include "nexus/continuous_song_renderer.hpp"
#include <algorithm>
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
static void append_mono(nexus::StreamingPcm& stream,const float* input,size_t count){
 std::vector<float> stereo;stereo.reserve(count*2);
 for(size_t i=0;i<count;++i){stereo.push_back(input[i]);stereo.push_back(input[i]);}
 stream.append(stereo.data(),stereo.size());
}
int main() {
 const double start=50e9;
 const int64_t start_id=50000000000;
 float b[480*2]{};
 nexus::StreamingPcm constant;
 {const std::vector<float> samples(48000*180,.4f);append_mono(constant,samples.data(),samples.size());}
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
  nexus::StreamingPcm ramp_stream;append_mono(ramp_stream,ramp.data(),ramp.size());
  nexus::ContinuousSongRenderer mid(ramp_stream,start_id,1.0);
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
 // Clock loss BEFORE first start cannot initiate audio.
 nexus::ContinuousSongRenderer inactive(constant,start_id,1.0);
 inactive.render(b,480,2,0,false);
 require(!inactive.stats().started,"clockless startup must remain idle");
 require(near(b[0],0),"clockless output must be silent");
 // Jitter inside the limit never mutes or jumps: bounded resampling only.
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
 require(r.stats().gate_mutes==0&&!r.stats().muted,"small jitter must not mute");
 // A short clock loss keeps playing; a long one mutes.
 for(int i=0;i<100;++i)r.render(b,480,2,0,false);
 require(near(b[0],.4f,1e-4)&&!r.stats().muted,"short holdover should not mute");
 for(int i=0;i<150;++i)r.render(b,480,2,0,false);
 require(r.stats().muted&&near(b[0],0,1e-6),"long clock loss must mute");
 // A large error mutes, jumps while silent, then unmutes in sync.
 {
  nexus::ContinuousSongRenderer g(constant,start_id,1.0);
  g.render(b,480,2,start,true);
  g.render(b,480,2,start+10e6,true);
  g.render(b,480,2,start+20e6+100e6,true);
  g.render(b,480,2,start+30e6+100e6,true);
  require(!g.stats().muted,"two bad blocks are not enough to mute");
  g.render(b,480,2,start+40e6+100e6,true);
  require(g.stats().muted&&g.stats().gate_mutes==1,"a lasting 100 ms error must mute");
  require(near(g.stats().peak_error_ms,100,0.1),"the peak records the error that muted");
  g.reset_peak();require(g.stats().peak_error_ms==0,"the peak resets");
  require(near(b[2*479],0,1e-6),"output is silent by the end of the fade");
  for(int i=5;i<=45;++i){
   g.render(b,480,2,start+i*10e6+100e6,true);
   if(i<22)require(near(b[2*479],0,1e-6),"stays silent until stable");
  }
  require(!g.stats().muted&&near(b[0],.4f,1e-4),"unmutes once in sync");
  require(near(g.stats().position_frames,(0.46+0.1)*48000,50),"cursor is at the right place");
 }
 // A single wild reading does not mute.
 {
  nexus::ContinuousSongRenderer spike(constant,start_id,1.0);
  for(int i=0;i<60;++i)spike.render(b,480,2,start+i*10e6+(i==20?40e6:0),true);
  require(spike.stats().gate_mutes==0,"one noisy block must not mute");
 }
 // A changed delay moves a playing cursor without a click: mute, jump, fade in.
 {
  nexus::ContinuousSongRenderer moved(constant,start_id,1.0);
  for(int i=0;i<30;++i)moved.render(b,480,2,start+i*10e6,true);
  moved.retime(static_cast<int64_t>(start+100e6));
  float previous=b[2*479],largest_step=0;
  for(int i=30;i<80;++i){
   moved.render(b,480,2,start+i*10e6,true);
   for(int f=0;f<480;++f){largest_step=std::max(largest_step,std::abs(b[2*f]-previous));previous=b[2*f];}
  }
  require(moved.stats().gate_mutes==1&&!moved.stats().muted,"a 100 ms move mutes once and unmutes");
  require(near(moved.stats().position_frames,(0.80-0.1)*48000,50),"the cursor follows the new schedule");
  require(largest_step<0.01f,"no step large enough to click");
 }
 // A late join starts at the right place in the song, without catching up.
 {
  nexus::ContinuousSongRenderer late(constant,start_id,1.0);
  late.render(b,480,2,start+3e9,true);
  require(late.stats().started&&near(late.stats().position_frames,3*48000+480,1.0),"late join position");
  require(late.stats().gate_mutes==0,"late join needs no mute");
 }
 // Independent sample-content test: every sample crosses zero at same spacing,
 // not repeated blocks/large jumps; correction disabled in ideal clock conditions.
 std::vector<float> ramp(48000*4);
 for(size_t i=0;i<ramp.size();++i)ramp[i]=static_cast<float>(i)/static_cast<float>(ramp.size());
 nexus::StreamingPcm ramp_stream;append_mono(ramp_stream,ramp.data(),ramp.size());
 nexus::ContinuousSongRenderer ideal(ramp_stream,start_id,1.0);
 for(int block=0;block<200;++block){
  ideal.render(b,480,2,start+block*10e6,true);
  if(block>1){
   const double frame0=block*480.0;
   require(near(b[0],(frame0/ramp.size()),.00005),"ideal clock PCM position must match source");
   require(near(b[0],b[1],1e-7),"stereo duplication matches");
  }
 }
 // Distinct channels must retain their identity under fractional correction,
 // a mid-song start and a timing jump; both use the same frame cursor.
 {
  std::vector<float> stereo(48000*4*2);
  for(size_t frame=0;frame<stereo.size()/2;++frame){
   stereo[2*frame]=0.2f+static_cast<float>(frame)/1000000.0f;
   stereo[2*frame+1]=-stereo[2*frame];
  }
  nexus::StreamingPcm pcm;pcm.append(stereo.data(),stereo.size());
  require(pcm.size()==48000*4,"stereo sample count is measured in frames");
  nexus::ContinuousSongRenderer stereo_song(pcm,start_id,1.0);
  stereo_song.set_start_position(48000);
  for(int block=0;block<90;++block){
   const double jitter=(block>4&&block<20)?2e6:0;
   stereo_song.render(b,480,2,start+block*10e6+jitter,true);
   for(int f=0;f<480;++f)require(near(b[2*f],-b[2*f+1],1e-6),"stereo channels follow same frame and envelope");
  }
  require(b[0]>.25f && b[1]<-.25f,"left and right remain distinct after correction");
  stereo_song.retime(start_id+100000000);
  for(int block=90;block<140;++block){
   stereo_song.render(b,480,2,start+block*10e6,true);
   for(int f=0;f<480;++f)require(near(b[2*f],-b[2*f+1],1e-6),"stereo channels stay aligned through mute and recovery");
  }
  require(stereo_song.stats().gate_mutes>0 && !stereo_song.stats().muted,"stereo timing jump recovers");
  float mono[480]{};nexus::ContinuousSongRenderer mono_output(pcm,start_id,1.0);
  mono_output.render(mono,480,1,start,true);
  require(near(mono[479],0,1e-6),"mono output mixes left and right");
 }
 // Fault detection must run even when compiled with -DNDEBUG.
 require(ideal.stats().corrections==0,"perfect clock should require zero correction");
 std::cout << "PASS: M23 audio continuity, startup, holdover, slew, recovery and PCM content checks\n";
 return 0;
}
