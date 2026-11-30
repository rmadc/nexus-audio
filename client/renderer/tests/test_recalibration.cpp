#include "nexus/playback_timeline.hpp"
#include <cmath>
#include <cstdlib>
#include <iostream>
#define CHECK(x) do { if(!(x)){std::cerr << "FAIL " << __LINE__ << ": " << #x << "\n";std::exit(1);} } while(0)
static void observe(nexus::PlaybackTimeline& t,int i,int offset) {
 const uint64_t stream=48000ull+i*480ull;
 t.add(stream+offset+576,576,stream,48000,100000000ull+i*100000ull,48000);
}
int main(){
 nexus::PlaybackTimeline t;
 for(int i=0;i<150;++i) observe(t,i,1049+i%3);
 CHECK(t.stats().ready);
 for(int i=150;i<160;++i) observe(t,i,1430+i%3);
 CHECK(t.stats().recalibrations==0);
 CHECK(t.stats().shift_candidate_samples==10);
 CHECK(std::abs(t.stats().offset_frames-1050)<2);
 // Isolated return to old baseline cancels a prospective shift.
 observe(t,160,1049);
 CHECK(t.stats().shift_candidate_samples==0);
 for(int i=161;i<208;++i) observe(t,i,1430+i%3);
 CHECK(t.stats().recalibrations==0);
 CHECK(t.stats().shift_candidate_samples==47);
 observe(t,208,1430);
 CHECK(t.stats().recalibrations==1);
 CHECK(t.stats().shift_candidate_samples==0);
 CHECK(t.stats().ready);
 CHECK(std::abs(t.stats().offset_frames-1431)<2);
 CHECK(t.stats().window_samples==48);
 for(int i=209;i<240;++i) observe(t,i,1430+i%3);
 CHECK(t.stats().recalibrations==1);
 // Unstable alternating outliers must never trigger recalibration.
 nexus::PlaybackTimeline u;
 for(int i=0;i<150;++i) observe(u,i,1049);
 for(int i=150;i<280;++i) observe(u,i,(i%2)?1430:1750);
 CHECK(u.stats().recalibrations==0);
 CHECK(std::abs(u.stats().offset_frames-1049)<1);
 // A genuine QPC rollback resets both trusted and candidate windows.
 observe(t,10,1430);
 CHECK(t.stats().resets==1);
 CHECK(!t.stats().ready);
 CHECK(t.stats().shift_candidate_samples==0);
 std::cout << "recalibration tests passed\n";
}
