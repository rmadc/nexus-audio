#include "nexus/timeline_confidence.hpp"
#include <iostream>
#include <cstdlib>
#include <cmath>
#define CHECK(x) do{if(!(x)){std::cerr<<"FAIL line "<<__LINE__<<": "<<#x<<"\n";return 1;}}while(0)
int main(){
 nexus::TimelineStats s; s.ready=true;s.window_samples=128;s.jitter_rms_frames=8;
 auto good=nexus::assess_timeline(s,100000.0,100576,576);
 CHECK(good.ready); CHECK(std::abs(good.padding_error_frames)<1e-9);
 auto warming=s;warming.window_samples=20;
 CHECK(!nexus::assess_timeline(warming,100000.0,100576,576).ready);
 auto noisy=s;noisy.jitter_rms_frames=30;
 CHECK(!nexus::assess_timeline(noisy,100000.0,100576,576).ready);
 auto reset=s;reset.resets=1;reset.window_samples=0;
 CHECK(!nexus::assess_timeline(reset,100000.0,100576,576).ready);
 CHECK(!nexus::assess_timeline(s,99900.0,100576,576).ready);
 CHECK(!nexus::assess_timeline(s,NAN,100576,576).ready);
 CHECK(!nexus::assess_timeline(s,100800.0,100576,576).ready);
 // Hysteresis: enter <=12, stay while <=16, leave immediately above 16.
 nexus::TimelineConfidenceHysteresis hysteresis;
 auto marginal=s;marginal.jitter_rms_frames=14;
 CHECK(!hysteresis.update(marginal,100000.,100576,576).ready);
 CHECK(hysteresis.update(s,100000.,100576,576).ready);
 CHECK(hysteresis.update(marginal,100000.,100576,576).ready);
 auto noisy16=s;noisy16.jitter_rms_frames=16.1;
 CHECK(!hysteresis.update(noisy16,100000.,100576,576).ready);
 CHECK(!hysteresis.update(marginal,100000.,100576,576).ready);
 CHECK(hysteresis.update(s,100000.,100576,576).ready);
 // Strict queue agreement remains a hard stop even with acceptable jitter.
 CHECK(!hysteresis.update(s,99900.,100576,576).ready);
 CHECK(!hysteresis.update(marginal,100000.,100576,576).ready);
 CHECK(hysteresis.update(s,100000.,100576,576).ready);
 // Epoch switch cannot inherit the previous calibration's confidence.
 auto next_epoch=marginal;next_epoch.calibration_epoch=1;
 CHECK(!hysteresis.update(next_epoch,100000.,100576,576).ready);
 CHECK(hysteresis.update(s,100000.,100576,576).ready);
 CHECK(!hysteresis.update(s,NAN,100576,576).ready);
 CHECK(!hysteresis.update(s,100800.,100576,576).ready);
 std::cout<<"timeline confidence tests passed\n";
}
