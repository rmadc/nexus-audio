#pragma once
#include <cstdint>
#include <cmath>
#include <limits>
namespace nexus {
// Deterministic HOME-monotonic 5-second reference, shared across independently started PCs.
// A short 2 kHz raised-cosine burst is safer for speakers than a single-sample impulse.
constexpr int64_t pulse_period_ns = 5'000'000'000LL;
constexpr int64_t pulse_length_ns = 8'000'000LL;
inline int64_t pulse_id(int64_t home_ns) { return home_ns < 0 ? -1 : home_ns / pulse_period_ns; }
inline double shared_pulse(int64_t home_ns, double volume) {
 if(home_ns < 0 || !(volume >= 0.0) || !std::isfinite(volume)) return 0.0;
 const int64_t position = home_ns % pulse_period_ns;
 if(position >= pulse_length_ns) return 0.0;
 constexpr double pi = 3.14159265358979323846;
 const double t = static_cast<double>(position) / static_cast<double>(pulse_length_ns);
 const double envelope = 0.5 - 0.5 * std::cos(2.0 * pi * t);
 return volume * envelope * std::sin(2.0 * pi * 2000.0 * static_cast<double>(position) * 1e-9);
}
}
