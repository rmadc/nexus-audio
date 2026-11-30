#include "nexus/shared_pulse.hpp"
#include <cmath>
#include <iostream>
#include <cstdlib>
static void require(bool v){ if(!v){std::cerr<<"pulse test failure\n";std::exit(1);} }
int main(){
 using namespace nexus;
 require(pulse_id(-1)==-1 && pulse_id(0)==0 && pulse_id(5'000'000'000LL)==1);
 require(shared_pulse(-1,0.02)==0);
 require(std::abs(shared_pulse(4'000'000LL,0.02))<1e-12);
 require(shared_pulse(8'000'000LL,0.02)==0);
 require(shared_pulse(2'000'000'000LL,0.02)==0);
 for(int i=0;i<10000;i+=37){auto ns=5'000'000'000LL+i*1000; require(std::abs(shared_pulse(ns,0.02)-shared_pulse(ns+5'000'000'000LL,0.02))<1e-12);}
 return 0;
}
