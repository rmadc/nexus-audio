#include "nexus/song_grid.hpp"
#include <iostream>
#include <cstdlib>
#include <cmath>
void check(bool b){if(!b){std::cerr<<"song grid test failed\n";std::exit(1);}}
int main(){std::vector<float> p={0,0.25f,0.5f,0.75f};const int64_t id=42;const double t=double(id)*nexus::song_grid_period_ns;
check(nexus::song_at_home_ns(p,t-1,id,1)==0);
check(nexus::song_at_home_ns(p,t,id,1)==0);
check(std::abs(nexus::song_at_home_ns(p,t+1e9/48000.,id,1)-.25)<.0001);
check(std::abs(nexus::song_at_home_ns(p,t+1.5e9/48000.,id,1)-.375)<.001);
check(nexus::song_at_home_ns(p,t+4e9/48000.,id,1)==0);
check(nexus::song_at_home_ns(p,t,id+1,1)==0);
check(nexus::song_at_home_ns(p,std::nan(""),id,1)==0);
return 0;}
