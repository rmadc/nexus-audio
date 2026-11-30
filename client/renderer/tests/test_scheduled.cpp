#include "nexus/scheduled_audio.hpp"
#include <cmath>
#include <iostream>
#include <stdexcept>
static void require(bool c,const char* m){if(!c)throw std::runtime_error(m);}
int main(){
 try {
  const double ns=1e9;
  nexus::ClockMapping clock{5'000'000'000LL,2e9,20,100'000};
  nexus::PlaybackSchedule sched{9e9,48000};
  nexus::OutputCalibration dev{100000,6'000'000'000LL,48000,100'000};
  nexus::AudioPlan plan{sched,clock,dev,0};
  // At local 6s, HOME=8.00002s: one second before start, output silence.
  require(plan.desired_media_frame_at_device_frame(100000)<0,"early output must be silent");
  // At local 7s, HOME~9.00004s, so near frame two (20 ppm model).
  require(std::abs(plan.desired_media_frame_at_device_frame(148000)-1.92)<0.05,"future HOME start mapping");
  // Scheduled frame progression is continuous even if callback chunks vary.
  auto a=plan.desired_media_frame_at_device_frame(148300);
  auto b=plan.desired_media_frame_at_device_frame(148500);
  require(std::abs((b-a)-200.004)<0.1,"frame-to-frame drift mapping");
  // +2ms acoustic correction postpones output by 96 frames.
  plan.acoustic_correction_ns=2e6;
  require(std::abs((plan.desired_media_frame_at_device_frame(148500)-b)+96)<0.05,"calibration sign");
  require(nexus::pulse_sample(-1,48000)==0,"prestart silence");
  require(nexus::pulse_sample(4000,48000)==0,"off pulse silence");
  require(plan.uncertainty_ms()==0.2,"uncertainty propagation");
  // 10,000 device frames sampled in irregular callback-sized chunks. With a
  // 20 ppm HOME-to-local clock ratio, output mapping remains independent of
  // chunk boundaries and cannot accumulate callback scheduling jitter.
  double max_error=0;
  uint64_t at=148000;
  const uint32_t chunks[]={7,64,127,5,480,17,256,1024};
  size_t step=0;
  while(at<158000){
   double actual=plan.desired_media_frame_at_device_frame(static_cast<double>(at));
   double local=7e9+(double(at)-148000)*1e9/48000.0;
   double expected=((local+2e9+(local-5e9)*20e-6)-9e9-2e6)*48000.0/1e9;
   max_error=std::max(max_error,std::abs(actual-expected));
   at+=chunks[(step++)%8];
  }
  require(max_error<0.0002,"irregular-callback timing invariance");
  bool threw=false;try{nexus::OutputCalibration bad{0,0,0,0};bad.local_time_for_device_frame(1);}catch(...){threw=true;}
  require(threw,"reject invalid calibration");
  std::cout<<"PASS scheduled-output: prestart, future-frame, drift, acoustic-bias, irregular callback sizes, waveform, uncertainty, invalid calibration\n";
  return 0;
 }catch(const std::exception& e){std::cerr<<"FAIL "<<e.what()<<"\n";return 1;}
}
