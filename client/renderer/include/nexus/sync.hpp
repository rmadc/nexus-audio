#pragma once
#include <cstdint>
#include <deque>
#include <stdexcept>
#include <algorithm>
#include <cmath>
#include <vector>

namespace nexus {
// All timestamps are in nanoseconds of each machine's *monotonic* epoch.
// home_ns = local_ns + offset_ns + (local_ns-anchor_ns)*rate_ppm*1e-6
struct ClockMapping {
    int64_t anchor_local_ns{};
    double offset_ns{};
    double rate_ppm{};
    double uncertainty_ns{};
    double to_home_ns(int64_t local_ns) const {
        return static_cast<double>(local_ns) + offset_ns +
            (static_cast<double>(local_ns-anchor_local_ns))*rate_ppm*1e-6;
    }
    double from_home_ns(double home_ns) const {
        const double slope=1.0+rate_ppm*1e-6;
        return (home_ns-offset_ns+static_cast<double>(anchor_local_ns)*rate_ppm*1e-6)/slope;
    }
};
struct Exchange {
    int64_t t1_local_ns{}, t2_home_ns{}, t3_home_ns{}, t4_local_ns{};
    double rtt_ns() const {return double((t4_local_ns-t1_local_ns)-(t3_home_ns-t2_home_ns));}
    double local_mid_ns() const {return double(t1_local_ns)/2+double(t4_local_ns)/2;}
    double home_mid_ns() const {return double(t2_home_ns)/2+double(t3_home_ns)/2;}
    double offset_ns() const {return home_mid_ns()-local_mid_ns();}
};
struct ClockObservation {int64_t local_mid_ns; double offset_ns; double rtt_ns;};
class ClockEstimator {
    std::deque<ClockObservation> obs_;
    int64_t window_ns_;
public:
    explicit ClockEstimator(int64_t window_ns=60'000'000'000LL):window_ns_(window_ns){}
    bool add(const Exchange& x){
        if(x.t1_local_ns>x.t4_local_ns || x.t2_home_ns>x.t3_home_ns) return false;
        double r=x.rtt_ns();
        if(!std::isfinite(r)||r<0||r>250'000'000) return false;
        auto mid= x.t1_local_ns/2 + x.t4_local_ns/2 + ((x.t1_local_ns&1)&&(x.t4_local_ns&1));
        if(!obs_.empty() && mid<=obs_.back().local_mid_ns) return false;
        obs_.push_back({mid,x.offset_ns(),r});
        while(obs_.size()>2 && mid-obs_.front().local_mid_ns>window_ns_) obs_.pop_front();
        return true;
    }
    size_t size() const {return obs_.size();}
    ClockMapping estimate() const {
        if(obs_.empty()) throw std::runtime_error("No valid clock observations");
        // Robust selection: lowest RTT quartile, at least 3 observations.
        std::vector<ClockObservation> v(obs_.begin(),obs_.end());
        std::sort(v.begin(),v.end(),[](auto&a,auto&b){return a.rtt_ns<b.rtt_ns;});
        size_t cutoff=std::min(v.size(),std::max<size_t>(3,(v.size()+3)/4));
        v.resize(cutoff);
        std::sort(v.begin(),v.end(),[](auto&a,auto&b){return a.local_mid_ns<b.local_mid_ns;});
        int64_t anchor=v[v.size()/2].local_mid_ns;
        // Weighted linear regression centered on anchor: offsets vs monotonic time.
        long double sw=0,sx=0,sy=0,sxx=0,sxy=0;
        for(const auto& p:v){
            long double w=1.0L/(1.0L+static_cast<long double>(p.rtt_ns)/1'000'000.0L);
            long double x=static_cast<long double>(p.local_mid_ns-anchor)/1e9L;
            long double y=p.offset_ns;
            sw+=w;sx+=w*x;sy+=w*y;sxx+=w*x*x;sxy+=w*x*y;
        }
        long double denom=sw*sxx-sx*sx;
        double slope= denom>1e-10L && v.size()>=3 ? static_cast<double>((sw*sxy-sx*sy)/denom):0;
        // slope is ns/s; 1000 ns/s is 1 ppm
        double ppm=std::clamp(slope/1000.0,-500.0,500.0);
        double intercept=static_cast<double>((sy-static_cast<long double>(ppm*1000.0)*sx)/sw);
        std::vector<double> residual;
        for(auto&p:v){double x=double(p.local_mid_ns-anchor)/1e9;residual.push_back(std::abs(p.offset_ns-(intercept+ppm*1000*x)));}
        std::sort(residual.begin(),residual.end());
        const double median_residual=residual[residual.size()/2];
        // Clock uncertainty is NOT an accuracy guarantee; min RTT /2 is only a warning floor.
        double warning_floor=v.front().rtt_ns/2;
        return {anchor,intercept,ppm,std::max(median_residual,warning_floor)};
    }
};
struct PlaybackSchedule {
    double home_start_ns{};
    uint32_t sample_rate{48000};
    double position_at_home(double home_ns) const {
        return (home_ns-home_start_ns)*static_cast<double>(sample_rate)/1e9;
    }
    double frame_home_time(uint64_t frame) const {
        return home_start_ns+static_cast<double>(frame)*1e9/static_cast<double>(sample_rate);
    }
};
// A device backend must provide the actual played frame index AND the local
// timestamp correlating with that position (NOT merely a submitted-buffer count).
struct DeviceAnchor {uint64_t played_frame{};int64_t local_ns{};double uncertainty_ns{};};
struct PhaseError {double frames{};double milliseconds{};double uncertainty_ms{};};
inline PhaseError phase_error(const ClockMapping& clock,const PlaybackSchedule& schedule,const DeviceAnchor& device) {
    double home=clock.to_home_ns(device.local_ns);
    double expected=schedule.position_at_home(home);
    double error=expected-static_cast<double>(device.played_frame);
    double ms=error*1000.0/schedule.sample_rate;
    return {error,ms,(clock.uncertainty_ns+device.uncertainty_ns)/1e6};
}
// Bounded proportional drift regulator. Applied outside render callback, with
// rate-limited update; not a guarantee of acoustic synchronization.
class DriftController {
    double correction_ppm_=0;
public:
    double update(double error_ms, double interval_seconds) {
        if(!(interval_seconds>0) || !std::isfinite(error_ms)) throw std::invalid_argument("Invalid control sample");
        const double desired=std::clamp(error_ms*30.0,-200.0,200.0);
        const double step=std::min(50.0,20.0*interval_seconds);
        correction_ppm_+=std::clamp(desired-correction_ppm_,-step,step);
        return correction_ppm_;
    }
    void reset(){correction_ppm_=0;}
};
}
