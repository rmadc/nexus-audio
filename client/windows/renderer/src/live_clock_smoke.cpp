#include "nexus/live_clock.hpp"
#include <iostream>
#include <thread>
#include <chrono>
int main(int argc,char** argv){
 if(argc!=3){std::cerr<<"Usage: nexus-live-clock-smoke IPv4 PORT\n";return 2;}
 try{
  nexus::LiveHomeClock clock(argv[1],std::stoi(argv[2]),50,100);
  clock.start();
  for(int i=0;i<100;i++){
   std::this_thread::sleep_for(std::chrono::milliseconds(25));
   auto s=clock.snapshot();
   if(nexus::usable(s,nexus::steady_ns())){
    clock.stop();
    std::cout<<"READY accepted="<<s.accepted<<" rejected="<<s.rejected<<" ratePpm="<<s.map.rate_ppm<<" uncertaintyNs="<<s.map.uncertainty_ns<<"\n";
    return 0;
   }
  }
  auto s=clock.snapshot();clock.stop();
  std::cerr<<"NOT_READY accepted="<<s.accepted<<" rejected="<<s.rejected<<"\n";return 1;
 }catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 2;}
}
