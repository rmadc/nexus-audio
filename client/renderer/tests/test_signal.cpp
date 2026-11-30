#include "nexus/test_signal.hpp"
#include <cmath>
#include <iostream>
#include <stdexcept>
static void must(bool ok, const char* msg){if(!ok)throw std::runtime_error(msg);}
int main(){try{
 const double ns=1e9;
 must(nexus::soft_chime_at_home_ns(-1)==0,"negative time silent");
 must(nexus::soft_chime_at_home_ns(0)==0,"first sample silent");
 must(nexus::soft_chime_at_home_ns(0.17*ns)==0,"first note ends silent");
 must(nexus::soft_chime_at_home_ns(0.20*ns)==0,"between notes silent");
 must(nexus::soft_chime_at_home_ns(0.30*ns)==0,"second note starts silent");
 must(nexus::soft_chime_at_home_ns(0.47*ns)==0,"second note ends silent");
 must(nexus::soft_chime_at_home_ns(0.6*ns)==0,"after notes silent");
 must(nexus::soft_chime_at_home_ns(2.0*ns)==0,"next cycle begins silent");
 must(std::abs(nexus::soft_chime_at_home_ns(.071*ns)-nexus::soft_chime_at_home_ns(2.071*ns))<1e-8,"two-second periodicity");
 double peak=0; double maxjump=0; double previous=0;
 for(int i=0;i<192000;i++){
   double s=nexus::soft_chime_at_home_ns(static_cast<double>(i)*ns/48000,0.02);
   must(std::isfinite(s)&&std::abs(s)<=0.020000001,"finite bounded samples");
   peak=std::max(peak,std::abs(s));maxjump=std::max(maxjump,std::abs(s-previous));previous=s;
 }
 must(peak>0.015,"chime audibility");
 // Stronger continuity condition than an abrupt 20ms rectangular tone.
 must(maxjump<0.0025,"no large sample discontinuities at 48kHz");
 std::cout<<"PASS soft chime: 2 notes/2s fade=20ms peak="<<peak<<" maxDelta="<<maxjump<<"\n";
 return 0;
 }catch(const std::exception&e){std::cerr<<"FAIL "<<e.what()<<"\n";return 1;}}
