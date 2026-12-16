#include "nexus/continuous_song_renderer.hpp"
#include <cmath>
#include <iostream>
#include <cstdlib>
#include <vector>
#include <thread>
#include <atomic>
static void require(bool v,const char* why){if(!v){std::cerr<<why<<'\n';std::exit(1);}}
static void append_mono(nexus::StreamingPcm& stream,const float* input,size_t count){
 std::vector<float> stereo;stereo.reserve(count*2);
 for(size_t i=0;i<count;++i){stereo.push_back(input[i]);stereo.push_back(input[i]);}
 stream.append(stereo.data(),stereo.size());
}
int main(){
 nexus::StreamingPcm stream;
 require(stream.size()==0,"initial empty");
 {nexus::StreamingPcm partial;float value=0.25f;partial.append(&value,1);require(partial.size()==0,"partial stereo frame is not ready");partial.append(&value,1);require(partial.size()==1,"two samples make one frame");}
 std::vector<float> a(48000,0.5f);
 append_mono(stream,a.data(),a.size());
 require(stream.size()==48000,"first chunk");
 nexus::ContinuousSongRenderer r(stream,500000000000,1.0);
 std::vector<float> out(960);
 const double start=100.0*5e9;
 r.render(out.data(),480,2,start,true);
 require(r.stats().started,"renderer started");
 require(out[950]>.45f && out[950]<.51f,"first buffered audio played");
 std::atomic<bool> begun{false};
 std::thread writer([&]{begun=true;for(int i=0;i<20;++i)append_mono(stream,a.data(),a.size());stream.finish();});
 for(int i=0;i<200;++i){r.render(out.data(),480,2,start+(i+1)*1e7,true);
   for(float x:out)require(std::isfinite(x),"finite output");}
 writer.join();
 require(stream.finished(),"stream finished");
 require(stream.size()==21*48000,"all chunks appended");
 std::cout<<"Streaming renderer checks passed\n";
 // A window: the decoder waits when enough is ahead, and old audio is dropped.
 {
  nexus::StreamingPcm window;window.set_window(48000,3*48000);
  require(window.begin()==0,"window starts at the beginning");
  std::vector<float> second(48000,0.25f);
  int written=0;while(window.wants_more()&&written<60){append_mono(window,second.data(),second.size());++written;}
  require(written==3,"stops when the window is full");
  window.set_playhead(2*48000+100);
  while(window.wants_more()&&written<60){append_mono(window,second.data(),second.size());++written;}
  require(written==6&&window.base()==48000&&window.size()==6*48000,"moves with the playhead");
  // A seek far ahead: decoding goes on and only the latest audio is kept.
  window.set_playhead(20*48000);
  while(window.wants_more()&&written<60){append_mono(window,second.data(),second.size());++written;}
  require(written==23&&window.base()==19*48000,"catches up after a jump ahead");
 }
 // A window opened late in a song starts its source behind the start.
 {
  nexus::StreamingPcm late;late.set_window(60*48000,300*48000);late.set_playhead(600*48000);
  require(late.begin()==540*48000&&late.base()==540*48000&&late.size()==540*48000,"source starts behind the start");
  std::vector<float> minute(70*48000,0.5f);append_mono(late,minute.data(),minute.size());
  nexus::ContinuousSongRenderer r(late,500000000000,1.0);r.set_start_position(600.0*48000);
  float out[960]{};r.render(out,480,2,500000000000.0+20000000.0,true);r.render(out,480,2,500000000000.0+30000000.0,true);
  require(out[950]>.45f&&out[950]<.51f,"plays across blocks at its position");
  late.reset();require(late.size()==0&&late.begin()>=540*48000,"reset keeps the window");
 }
 // Without a window the whole song is kept.
 {nexus::StreamingPcm whole;whole.set_playhead(600*48000);require(whole.begin()==0&&whole.wants_more(),"no window");}
}
