#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/shadow_scheduler.hpp"
#include <cassert>
#include <cmath>
#include <limits>
int main(){
 nexus::TimelineConfidence gate;
 auto cold=nexus::compare_shadow(gate,9424,10000,576,48000);
 NEXUS_CHECK(!cold.valid);
 gate.ready=true;gate.reason="diagnostic-only";
 auto matched=nexus::compare_shadow(gate,9424,10000,576,48000);
 NEXUS_CHECK(matched.valid&&matched.disagreement_frames==0);
 auto ahead=nexus::compare_shadow(gate,9412,10000,576,48000);
 NEXUS_CHECK(ahead.valid&&std::abs(ahead.disagreement_ms-0.25)<1e-9);
 auto invalid=nexus::compare_shadow(gate,std::numeric_limits<double>::quiet_NaN(),10000,576,48000);
 NEXUS_CHECK(!invalid.valid);
 auto wrong=nexus::compare_shadow(gate,9424,10000,576,0);
 NEXUS_CHECK(!wrong.valid);
 auto below=nexus::compare_shadow(gate,10001,10000,576,48000);
 NEXUS_CHECK(!below.valid);
 auto above=nexus::compare_shadow(gate,0,100000,576,48000);
 NEXUS_CHECK(!above.valid);
}
