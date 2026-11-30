#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/playback_timeline.hpp"
#include "nexus/timeline_confidence.hpp"
#include "nexus/experimental_scheduler.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
static void sample(nexus::PlaybackTimeline& t,int i,int offset){
 const uint64_t stream=48000ull+static_cast<uint64_t>(i)*480;
 t.add(stream+offset+576,576,stream,48000,100000000ull+static_cast<uint64_t>(i)*100000ull,48000);
}
int main(){
 nexus::PlaybackTimeline t;
 nexus::ExperimentalScheduler scheduler(true);
 for(int i=0;i<140;i++)sample(t,i,1049);
 auto s=t.stats();NEXUS_CHECK(s.ready&&s.calibration_epoch==0);
 auto confidence=nexus::assess_timeline(s,t.predict_consumed(48000+139*480,48000,48000),48000+139*480+1049+576,576);
 NEXUS_CHECK(confidence.ready);
 for(int i=0;i<64;i++) scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch);
 NEXUS_CHECK(scheduler.active());
 for(int i=140;i<188;i++)sample(t,i,1430);
 s=t.stats();NEXUS_CHECK(s.recalibrations==1&&s.calibration_epoch==1);
 // Epoch change must revoke a previously active scheduler despite otherwise good gate data.
 auto decision=scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch);
 NEXUS_CHECK(!decision.calibrated&&!scheduler.active());
 for(int i=188;i<253;i++) sample(t,i,1430);
 s=t.stats();NEXUS_CHECK(s.ready&&s.recalibrations==1);
 auto prediction=t.predict_consumed(48000ull+252*480,48000,48000);
 confidence=nexus::assess_timeline(s,prediction,48000ull+252*480+1430+576,576);
 NEXUS_CHECK(confidence.ready);
 for(int i=0;i<62;i++)NEXUS_CHECK(!scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch).calibrated);
 NEXUS_CHECK(scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch).calibrated);
 // A coherent but synthetic zero-offset calibration must NOT schedule, even
 // after an entire steady-state warmup, and must not prevent later recovery.
 for(int i=253;i<301;i++)sample(t,i,0);
 s=t.stats();NEXUS_CHECK(s.resets==1&&s.calibration_epoch==2);
 for(int i=0;i<100;i++){
  auto zero=scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch,false);
  NEXUS_CHECK(!zero.calibrated);
 }
 for(int i=301;i<349;i++)sample(t,i,1430);
 s=t.stats();NEXUS_CHECK(s.recalibrations==2&&s.calibration_epoch==3);
 for(int i=0;i<63;i++)NEXUS_CHECK(!scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch,true).calibrated);
 NEXUS_CHECK(scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch,true).calibrated);
 // A genuine clock rollback clears samples; confidence must recover after fresh warmup.
 sample(t,10,1430);
 s=t.stats();NEXUS_CHECK(s.resets==2&&s.calibration_epoch==4&&!s.ready);
 decision=scheduler.update(confidence,9424,10000,576,48000,true,true,8,s.calibration_epoch);
 NEXUS_CHECK(!decision.calibrated);
 for(int i=11;i<145;i++)sample(t,i,1430);
 s=t.stats();NEXUS_CHECK(s.ready&&s.resets==2);
 prediction=t.predict_consumed(48000ull+144*480,48000,48000);
 confidence=nexus::assess_timeline(s,prediction,48000ull+144*480+1430+576,576);
 NEXUS_CHECK(confidence.ready);
 std::cout<<"Calibration epoch, forced fallback and post-reset recovery passed\n";
}
