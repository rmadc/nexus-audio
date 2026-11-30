#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/queue_scheduler.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main(){
 nexus::TimelineConfidence good;good.ready=true;good.reason="diagnostic-only";
 nexus::QueueScheduler scheduler;
 for(int i=0;i<63;i++){
  const auto d=scheduler.update(good,9420,10000,576,48000,true,true,8);
  NEXUS_CHECK(!d.calibrated&&d.active_queue_frames==576);
 }
 auto d=scheduler.update(good,9420,10000,576,48000,true,true,8);
 NEXUS_CHECK(d.calibrated&&std::abs(d.active_queue_frames-580)<1e-9);
 d=scheduler.update(good,9380,10000,576,48000,true,true,8);
 NEXUS_CHECK(!d.calibrated&&d.active_queue_frames==576); // 44 frame mismatch > 36-frame bound
 NEXUS_CHECK(std::string(d.reason)=="fallback-bounds");
 for(int i=0;i<63;i++)NEXUS_CHECK(!scheduler.update(good,9420,10000,576,48000,true,true,8).calibrated);
 NEXUS_CHECK(scheduler.update(good,9420,10000,576,48000,true,true,8).calibrated);
 // A 30-frame skew is tolerated on a noisier endpoint (THINKPAD).
 NEXUS_CHECK(scheduler.update(good,9394,10000,576,48000,true,true,8).calibrated);
 // Exact 0.75ms bound at 48k (36 frames) is admitted; beyond it falls back.
 NEXUS_CHECK(scheduler.update(good,9388,10000,576,48000,true,true,8).calibrated); // 36 frames
 NEXUS_CHECK(!scheduler.update(good,9387.99,10000,576,48000,true,true,8).calibrated);
 // Revocation requires a fresh 64-observation warmup, preventing flapping.
 for(int i=0;i<63;i++)NEXUS_CHECK(!scheduler.update(good,9420,10000,576,48000,true,true,8).calibrated);
 NEXUS_CHECK(scheduler.update(good,9420,10000,576,48000,true,true,8).calibrated);
 // A stream-clock sample more than 250us old invalidates the finer estimate.
 NEXUS_CHECK(!scheduler.update(good,9420,10000,576,48000,true,true,250.01).calibrated);
 for(int i=0;i<64;i++)d=scheduler.update(good,9420,10000,576,48000,true,true,250);
 NEXUS_CHECK(d.calibrated);
 // Synthetic position exactly mirroring the padding-derived position is unsafe.
 d=scheduler.update(good,9420,10000,576,48000,true,true,8,0,false);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-synthetic-clock");
 good.ready=false;
 NEXUS_CHECK(!scheduler.update(good,9420,10000,576,48000,true,true,8).calibrated);
 good.ready=true;
 d=scheduler.update(good,9420,10000,576,48000,false,true,8);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-home-clock");
 d=scheduler.update(good,9420,10000,576,48000,true,false,8);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-timestamp");
 d=scheduler.update(good,9420,10000,576,48000,true,true,1000);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-timestamp");
 std::cout<<"queue scheduler hysteresis, bounds and fallback passed\n";
}
