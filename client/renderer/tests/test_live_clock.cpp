#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/live_clock.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
int main(){
 NEXUS_CHECK(nexus::pulse_at_home_ns(200'000'000.0)==0.0);
 NEXUS_CHECK(std::abs(nexus::pulse_at_home_ns(10'000'000.0))<=0.021);
 NEXUS_CHECK(std::abs(nexus::pulse_at_home_ns(1'010'000'000.0)-nexus::pulse_at_home_ns(10'000'000.0))<1e-8);
 nexus::LiveClockSnapshot s;s.ready=true;s.updated_ns=100;s.map.uncertainty_ns=400'000;
 NEXUS_CHECK(nexus::usable(s,1000));
 NEXUS_CHECK(!nexus::usable(s,4'000'000'000LL));
 s.map.uncertainty_ns=11'000'000;NEXUS_CHECK(!nexus::usable(s,1000));
 std::cout<<"Live clock and HOME pulse-grid unit checks OK\n";
}
