#include "nexus/continuous_song_renderer.hpp"
#include <cmath>
#include <iostream>
#include <cstdlib>
#include <vector>
#include <thread>
#include <atomic>
static void require(bool v,const char* why){if(!v){std::cerr<<why<<'\n';std::exit(1);}}
int main(){
 nexus::StreamingPcm stream;
 require(stream.size()==0,"initial empty");
 std::vector<float> a(48000,0.5f);
 stream.append(a.data(),a.size());
 require(stream.size()==48000,"first chunk");
 nexus::ContinuousSongRenderer r(stream,500000000000,1.0);
 std::vector<float> out(960);
 const double start=100.0*5e9;
 r.render(out.data(),480,2,start,true);
 require(r.stats().started,"renderer started");
 require(out[950]>.45f && out[950]<.51f,"first buffered audio played");
 std::atomic<bool> begun{false};
 std::thread writer([&]{begun=true;for(int i=0;i<20;++i)stream.append(a.data(),a.size());stream.finish();});
 for(int i=0;i<200;++i){r.render(out.data(),480,2,start+(i+1)*1e7,true);
   for(float x:out)require(std::isfinite(x),"finite output");}
 writer.join();
 require(stream.finished(),"stream finished");
 require(stream.size()==21*48000,"all chunks appended");
 std::cout<<"Streaming renderer checks passed\n";
}
