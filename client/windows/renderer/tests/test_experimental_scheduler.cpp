#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/experimental_scheduler.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main(){
 nexus::TimelineConfidence good;good.ready=true;good.reason="diagnostic-only";
 nexus::ExperimentalScheduler default_mode;
 for(int i=0;i<100;i++) NEXUS_CHECK(!default_mode.update(good,9425,10000,576,48000,true,true,8).calibrated);
 nexus::ExperimentalScheduler experimental(true);
 for(int i=0;i<63;i++){
  const auto d=experimental.update(good,9420,10000,576,48000,true,true,8);
  NEXUS_CHECK(!d.calibrated&&d.active_queue_frames==576);
 }
 auto d=experimental.update(good,9420,10000,576,48000,true,true,8);
 NEXUS_CHECK(d.calibrated&&std::abs(d.active_queue_frames-580)<1e-9);
 d=experimental.update(good,9380,10000,576,48000,true,true,8);
 NEXUS_CHECK(!d.calibrated&&d.active_queue_frames==576); // 44 frame mismatch > 36-frame bound
 NEXUS_CHECK(std::string(d.reason)=="fallback-bounds");
 for(int i=0;i<63;i++)NEXUS_CHECK(!experimental.update(good,9420,10000,576,48000,true,true,8).calibrated);
 NEXUS_CHECK(experimental.update(good,9420,10000,576,48000,true,true,8).calibrated);
 // A 30-frame skew is tolerated on a noisier endpoint (THINKPAD).
 NEXUS_CHECK(experimental.update(good,9394,10000,576,48000,true,true,8).calibrated);
 // Exact 0.75ms bound at 48k (36 frames) is admitted; beyond it falls back.
 NEXUS_CHECK(experimental.update(good,9388,10000,576,48000,true,true,8).calibrated); // 36 frames
 NEXUS_CHECK(!experimental.update(good,9387.99,10000,576,48000,true,true,8).calibrated);
 // Revocation requires a fresh 64-observation warmup, preventing flapping.
 for(int i=0;i<63;i++)NEXUS_CHECK(!experimental.update(good,9420,10000,576,48000,true,true,8).calibrated);
 NEXUS_CHECK(experimental.update(good,9420,10000,576,48000,true,true,8).calibrated);
 // A stream-clock sample more than 250us old invalidates experimental scheduling.
 NEXUS_CHECK(!experimental.update(good,9420,10000,576,48000,true,true,250.01).calibrated);
 for(int i=0;i<64;i++)d=experimental.update(good,9420,10000,576,48000,true,true,250);
 NEXUS_CHECK(d.calibrated);
 // Synthetic position exactly mirroring the padding-derived position is unsafe.
 d=experimental.update(good,9420,10000,576,48000,true,true,8,0,false);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-synthetic-clock");
 good.ready=false;
 NEXUS_CHECK(!experimental.update(good,9420,10000,576,48000,true,true,8).calibrated);
 good.ready=true;
 d=experimental.update(good,9420,10000,576,48000,false,true,8);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-home-clock");
 d=experimental.update(good,9420,10000,576,48000,true,false,8);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-timestamp");
 d=experimental.update(good,9420,10000,576,48000,true,true,1000);
 NEXUS_CHECK(!d.calibrated && std::string(d.reason)=="fallback-timestamp");
 std::cout<<"experimental scheduler mode, hysteresis, bounds and fallback passed\n";
}
