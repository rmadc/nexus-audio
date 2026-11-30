#pragma once
#include <vector>
#include <cmath>
#include <cstdint>
#include <limits>
namespace nexus {
constexpr int64_t song_grid_period_ns=5'000'000'000LL;
inline float song_at_home_ns(const std::vector<float>& pcm,double home_ns,int64_t start_id,double volume){
 if(start_id<0||pcm.empty()||!std::isfinite(home_ns)||home_ns<0||volume<0||volume>1)return 0;
 const long double start=static_cast<long double>(start_id)*song_grid_period_ns;
 const long double dt=static_cast<long double>(home_ns)-start;
 if(dt<0)return 0;
 const long double sample_pos=dt*48000.L/1'000'000'000.L;
 if(sample_pos>=pcm.size())return 0;
 const auto i=static_cast<size_t>(sample_pos);
 const long double frac=sample_pos-i;
 const float a=std::isfinite(pcm[i])?pcm[i]:0;
 const float b=(i+1<pcm.size()&&std::isfinite(pcm[i+1]))?pcm[i+1]:a;
 return static_cast<float>((a+(b-a)*frac)*volume);
}
}
