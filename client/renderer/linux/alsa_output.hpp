// The ALSA side of the audio output: one playback stream of 48 kHz stereo float.
// The Windows counterpart is windows/wasapi_output.hpp.
#pragma once
#include <alsa/asoundlib.h>
#include <stdexcept>
#include <string>

constexpr unsigned rate = 48000, channels = 2;
// About 10 ms per wake-up and 40 ms queued.
constexpr snd_pcm_uframes_t wanted_period = 480, wanted_buffer = 1920;

struct AlsaError : std::runtime_error {
  AlsaError(const char* what, int code) : std::runtime_error(std::string(what) + ": " + snd_strerror(code)) {}
};
void check(int code, const char* what) {
  if (code < 0) throw AlsaError(what, code);
}

// An open playback stream of 48 kHz stereo float. ALSA's plug layer converts if
// the device cannot take that.
class AlsaOutput {
 public:
  explicit AlsaOutput(const std::string& device) {
    check(snd_pcm_open(&pcm_, device.c_str(), SND_PCM_STREAM_PLAYBACK, 0), "open");
    try {
      configure();
    } catch (...) {
      snd_pcm_close(pcm_);
      throw;
    }
  }
  AlsaOutput(const AlsaOutput&) = delete;
  ~AlsaOutput() {
    snd_pcm_drop(pcm_);
    snd_pcm_close(pcm_);
  }
  snd_pcm_t* pcm() const { return pcm_; }
  snd_pcm_uframes_t period = wanted_period, buffer = wanted_buffer;

 private:
  void configure() {
    snd_pcm_hw_params_t* hw = nullptr;
    snd_pcm_hw_params_alloca(&hw);
    check(snd_pcm_hw_params_any(pcm_, hw), "hardware parameters");
    check(snd_pcm_hw_params_set_access(pcm_, hw, SND_PCM_ACCESS_RW_INTERLEAVED), "interleaved access");
    check(snd_pcm_hw_params_set_format(pcm_, hw, SND_PCM_FORMAT_FLOAT_LE), "float format");
    check(snd_pcm_hw_params_set_channels(pcm_, hw, channels), "stereo");
    check(snd_pcm_hw_params_set_rate(pcm_, hw, rate, 0), "48 kHz");
    check(snd_pcm_hw_params_set_period_size_near(pcm_, hw, &period, nullptr), "period size");
    check(snd_pcm_hw_params_set_buffer_size_near(pcm_, hw, &buffer), "buffer size");
    check(snd_pcm_hw_params(pcm_, hw), "apply hardware parameters");
    check(snd_pcm_hw_params_get_period_size(hw, &period, nullptr), "read period size");
    check(snd_pcm_hw_params_get_buffer_size(hw, &buffer), "read buffer size");
    snd_pcm_sw_params_t* sw = nullptr;
    snd_pcm_sw_params_alloca(&sw);
    check(snd_pcm_sw_params_current(pcm_, sw), "software parameters");
    // The stream starts once the buffer has been filled.
    check(snd_pcm_sw_params_set_start_threshold(pcm_, sw, buffer - period), "start threshold");
    check(snd_pcm_sw_params_set_avail_min(pcm_, sw, period), "wake-up size");
    check(snd_pcm_sw_params(pcm_, sw), "apply software parameters");
  }
  snd_pcm_t* pcm_ = nullptr;
};
