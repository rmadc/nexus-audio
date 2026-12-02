#include "nexus/sync.hpp"
#include <iostream>
#include <cmath>
#include <cassert>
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
    close(m.to_home_ns(m.anchor_local_ns),double(m.anchor_local_ns)+m.offset_ns,1000);
    if(m.uncertainty_ns<200'000) std::abort();
    if(est.add(Exchange{10,11,12,10})) std::abort();
    std::cout<<"PASS clock linear fit 20 ppm, conversion to HOME time, invalid exchange\n";
}
