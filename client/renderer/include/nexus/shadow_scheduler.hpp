#pragma once
#include "nexus/timeline_confidence.hpp"
#include <cmath>
#include <cstdint>

namespace nexus {
// Compares two queue estimates at one render callback. Neither is a calibrated
// DAC or acoustic timestamp. Never changes scheduled samples.
struct ShadowResult {
 bool valid=false;
 double legacy_queue_frames=0;
 double shadow_queue_frames=0;
 double disagreement_frames=0;
 double disagreement_ms=0;
 const char* reason="warming-up";
};
inline ShadowResult compare_shadow(const TimelineConfidence& gate,
 double estimated_consumed_frames, uint64_t submitted, uint32_t observed_padding,
 uint32_t sample_rate) {
 ShadowResult r;
 r.legacy_queue_frames=observed_padding;
 if(!sample_rate || !gate.ready) { r.reason=sample_rate?gate.reason:"invalid-rate"; return r; }
 if(!std::isfinite(estimated_consumed_frames) || estimated_consumed_frames<0 ||
    estimated_consumed_frames > double(submitted)+double(sample_rate)) {
  r.reason="invalid-consumed";return r;
 }
 r.shadow_queue_frames=double(submitted)-estimated_consumed_frames;
 if(!std::isfinite(r.shadow_queue_frames) || r.shadow_queue_frames < 0 ||
    r.shadow_queue_frames > double(sample_rate)) {r.reason="invalid-shadow-queue";return r;}
 r.disagreement_frames=r.shadow_queue_frames-r.legacy_queue_frames;
 r.disagreement_ms=r.disagreement_frames*1000.0/double(sample_rate);
 r.valid=true;r.reason="shadow-only";return r;
}
}
