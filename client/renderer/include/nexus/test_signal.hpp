#pragma once
#include <cmath>
namespace nexus {
// Two distinguishable smooth tone bursts per 2-second HOME epoch.
// A 20ms raised-cosine fade on both edges makes even laptop speakers less click-prone.
inline double soft_chime_at_home_ns(double home_ns, double amplitude=0.02) {
    if (!(home_ns >= 0) || !std::isfinite(home_ns) || !(amplitude >= 0) || !std::isfinite(amplitude)) return 0.0;
    const double t = std::fmod(home_ns * 1e-9, 2.0);
    constexpr double pi=3.14159265358979323846;
    // First note 170ms, second 170ms after a 130ms pause.
    double phase=0, frequency=0;
    if(t >= 0.0 && t < 0.17) { phase=t; frequency=660.0; }
    else if(t >= 0.30 && t < 0.47) { phase=t-0.30; frequency=880.0; }
    else return 0.0;
    const double fade=0.020, length=0.170;
    const double in = phase < fade ? 0.5 - 0.5 * std::cos(pi*phase/fade) : 1.0;
    const double out = phase > length-fade ? 0.5 - 0.5 * std::cos(pi*(length-phase)/fade) : 1.0;
    return amplitude * in * out * std::sin(2.0*pi*frequency*phase);
}
}
