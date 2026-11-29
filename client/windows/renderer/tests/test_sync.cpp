#include "nexus/sync.hpp"
#include <iostream>
#include <cmath>
#include <cassert>
#include <array>
using namespace nexus;
static void close(double x,double y,double tol){if(std::abs(x-y)>tol){std::cerr<<"expected "<<y<<" got "<<x<<"\n";std::abort();}}
int main(){
    ClockEstimator est;
    constexpr int64_t anchor=80'000'000'000LL;
    for(int i=0;i<240;++i){
        const int64_t t1=anchor+static_cast<int64_t>(i)*250'000'000;
        const int64_t homeOffset=9'500'000'000LL+static_cast<int64_t>(i)*5'000;
        const int64_t d1=200'000,d2=200'000,server=40'000;
        Exchange x{t1,t1+homeOffset+d1,t1+homeOffset+d1+server,t1+d1+server+d2};
        if(!est.add(x)) std::abort();
    }
    auto m=est.estimate();
    close(m.rate_ppm,20,0.2);
    close(m.offset_ns,9'500'000'000.0+double(m.anchor_local_ns-anchor)/250'000'000.0*5'000,2000);
    for(auto t:std::array<int64_t,3>{anchor,anchor+2'000'000'000LL,anchor+57'000'000'000LL}){
      close(m.from_home_ns(m.to_home_ns(t)),double(t),0.01);
    }
    if(m.uncertainty_ns<200'000) std::abort();
    PlaybackSchedule s{100'000'000'000.0,48000};
    close(s.position_at_home(101'000'000'000.0),48000,0.00001);
    close(s.frame_home_time(48000),101'000'000'000.0,0.00001);
    ClockMapping same{0,0,0,100'000};
    auto e=phase_error(same,s,DeviceAnchor{47'520,101'000'000'000LL,100'000});
    close(e.milliseconds,10.0,1e-8);
    close(e.uncertainty_ms,0.2,1e-8);
    DriftController ctrl;
    close(ctrl.update(10,1),20,1e-8);
    for(int i=0;i<15;++i)ctrl.update(10,1);
    close(ctrl.update(10,1),200,1e-8);
    for(int i=0;i<25;++i)ctrl.update(-10,1);
    close(ctrl.update(-10,1),-200,1e-8);
    if(est.add(Exchange{10,11,12,10})) std::abort();
    std::cout<<"PASS clock linear fit 20 ppm, epoch conversion, 48 kHz frame schedule, phase error, drift limits, invalid exchange\n";
}
