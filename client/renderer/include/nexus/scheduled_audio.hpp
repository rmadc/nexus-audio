#pragma once
#include "nexus/sync.hpp"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>
namespace nexus {
// Times are correlated with a device *output* frame, not submission timestamps.
// Device epoch is arbitrary. A fixed acoustic delay must be calibrated separately.
struct OutputCalibration {
    uint64_t device_frame{};
    int64_t local_ns{};
    double device_frames_per_second{48000.0};
    double output_uncertainty_ns{};
    bool valid() const { return device_frames_per_second>1000 && std::isfinite(device_frames_per_second) && std::isfinite(output_uncertainty_ns); }
    double local_time_for_device_frame(double frame) const {
        if (!valid()) throw std::logic_error("Invalid output calibration");
        return static_cast<double>(local_ns)+(frame-static_cast<double>(device_frame))*1e9/device_frames_per_second;
    }
};
struct AudioPlan {
    PlaybackSchedule schedule;
    ClockMapping clock;
    OutputCalibration output;
    double acoustic_correction_ns{}; // signed calibrated residual latency; zero by default
    double desired_media_frame_at_device_frame(double device_frame) const {
        double local=output.local_time_for_device_frame(device_frame);
        double home=clock.to_home_ns(static_cast<int64_t>(std::llround(local)));
        return schedule.position_at_home(home-acoustic_correction_ns);
    }
    double uncertainty_ms() const {return (clock.uncertainty_ns+output.output_uncertainty_ns)/1e6;}
};
// Sample evaluation uses a shared absolute HOME timeline. No seek/late callback
// changes the intended frame for a given hardware output instant.
inline float pulse_sample(double frame, uint32_t sample_rate, double frequency_hz=880.0, double amplitude=0.02) {
    if(frame<0 || !std::isfinite(frame) || sample_rate==0) return 0;
    const double cycle=std::fmod(frame,static_cast<double>(sample_rate));
    const double length=sample_rate*0.04;
    if(cycle>=length) return 0;
    const double envelope=std::sin(3.141592653589793*cycle/length);
    return static_cast<float>(amplitude*envelope*std::sin(6.283185307179586*frequency_hz*frame/sample_rate));
}
} // namespace nexus
