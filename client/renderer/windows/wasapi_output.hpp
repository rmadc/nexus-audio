// The WASAPI side of the audio output: one shared-mode stream of 48 kHz float on
// the current default device, and what it takes to tell that it was lost. The
// Linux counterpart is linux/alsa_output.hpp.
#pragma once
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <avrt.h>
#include <ksmedia.h>
#include <functiondiscoverykeys_devpkey.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <cstdio>
#include <stdexcept>
#include <string>

using Microsoft::WRL::ComPtr;

struct AudioError : std::runtime_error {
  HRESULT hr;
  AudioError(HRESULT code, const char* what) : std::runtime_error(what), hr(code) {}
};

inline void check(HRESULT hr, const char* what) {
  if (SUCCEEDED(hr)) return;
  char text[128];
  sprintf_s(text, "%s HRESULT=0x%08lX", what, static_cast<unsigned long>(hr));
  throw AudioError(hr, text);
}

// Errors that a new output stream on the current default device can get past:
// the device went away, changed format, or the audio service is restarting.
inline bool device_lost(HRESULT hr) {
  return hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_RESOURCES_INVALIDATED ||
         hr == AUDCLNT_E_SERVICE_NOT_RUNNING || hr == AUDCLNT_E_ENDPOINT_CREATE_FAILED ||
         hr == AUDCLNT_E_DEVICE_IN_USE || hr == HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
}

struct ComInit {
  ComInit() { check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "COM init"); }
  ~ComInit() { CoUninitialize(); }
};

struct MixFormat {
  WAVEFORMATEX* p = nullptr;
  ~MixFormat() { if (p) CoTaskMemFree(p); }
};

// The scheduled task starts its processes below normal priority, and the
// renderer inherits that. This raises it and lets MMCSS schedule the calling
// audio thread. Programs started earlier keep their priority.
struct AudioPriority {
  const DWORD inherited = GetPriorityClass(GetCurrentProcess());
  const bool raised = SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS) != 0;
  DWORD task = 0;
  const HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
  const DWORD mmcss_error = mmcss ? 0 : GetLastError();
  ~AudioPriority() { if (mmcss) AvRevertMmThreadCharacteristics(mmcss); }
};

class Devices {
 public:
  Devices() {
    check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&list_)), "Enumerator");
  }
  ComPtr<IMMDevice> default_output() const {
    ComPtr<IMMDevice> device;
    check(list_->GetDefaultAudioEndpoint(eRender, eConsole, &device), "Default endpoint");
    return device;
  }
  // Empty if there is no default output now.
  std::wstring default_id() const {
    ComPtr<IMMDevice> device;
    if (FAILED(list_->GetDefaultAudioEndpoint(eRender, eConsole, &device))) return {};
    return id_of(device.Get());
  }
  static std::wstring id_of(IMMDevice* device) {
    LPWSTR raw = nullptr;
    if (FAILED(device->GetId(&raw)) || !raw) return {};
    std::wstring id = raw;
    CoTaskMemFree(raw);
    return id;
  }
  static std::string name_of(IMMDevice* device) {
    ComPtr<IPropertyStore> store;
    if (FAILED(device->OpenPropertyStore(STGM_READ, &store))) return "unavailable";
    PROPVARIANT value;
    PropVariantInit(&value);
    if (FAILED(store->GetValue(PKEY_Device_FriendlyName, &value))) return "unavailable";
    std::string name = "unavailable";
    if (value.vt == VT_LPWSTR && value.pwszVal) {
      const int size = WideCharToMultiByte(CP_UTF8, 0, value.pwszVal, -1, nullptr, 0, nullptr, nullptr);
      if (size > 0) {
        std::string text(static_cast<size_t>(size), '\0');
        WideCharToMultiByte(CP_UTF8, 0, value.pwszVal, -1, text.data(), size, nullptr, nullptr);
        text.pop_back();
        name = text;
      }
    }
    PropVariantClear(&value);
    return name;
  }

 private:
  ComPtr<IMMDeviceEnumerator> list_;
};

// Opens the default output as playback would, without playing.
inline void probe_default_output(const Devices& devices) {
  const auto device = devices.default_output();
  ComPtr<IAudioClient> client;
  check(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                         reinterpret_cast<void**>(client.GetAddressOf())), "Activate");
  MixFormat mix;
  check(client->GetMixFormat(&mix.p), "GetMixFormat");
  check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 0, 0, mix.p, nullptr), "Initialize");
}

class WasapiOutput {
 public:
  // The song's rate. For a device with another rate, Windows converts.
  static constexpr UINT32 rate = 48000;

  explicit WasapiOutput(const Devices& devices) {
    const auto device = devices.default_output();
    name = Devices::name_of(device.Get());
    id = Devices::id_of(device.Get());
    check(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                           reinterpret_cast<void**>(client_.GetAddressOf())), "Activate");
    MixFormat format;
    check(client_->GetMixFormat(&format.p), "GetMixFormat");
    auto* f = format.p;
    bool float32 = f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT && f->wBitsPerSample == 32;
    if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE && f->cbSize >= 22)
      float32 = reinterpret_cast<WAVEFORMATEXTENSIBLE*>(f)->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT &&
                f->wBitsPerSample == 32;
    if (!float32 || !f->nChannels || f->nBlockAlign != f->nChannels * 4)
      throw std::runtime_error("Only float32 Windows shared mix format currently supported");
    DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
    if (f->nSamplesPerSec != rate) {
      f->nSamplesPerSec = rate;
      f->nAvgBytesPerSec = rate * f->nBlockAlign;
      flags |= AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    }
    channels = f->nChannels;
    check(client_->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, f, nullptr), "Initialize");
    check(client_->GetBufferSize(&buffer), "GetBufferSize");
    event_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!event_) throw std::runtime_error("CreateEvent");
    try {
      check(client_->SetEventHandle(event_), "SetEventHandle");
      check(client_->GetService(IID_PPV_ARGS(&render_)), "RenderClient");
      check(client_->GetService(IID_PPV_ARGS(&clock_)), "AudioClock");
      // The first buffer is silent: nothing in it is on HOME time yet.
      lock(buffer);
      unlock(buffer, true);
    } catch (...) {
      CloseHandle(event_);
      throw;
    }
  }
  WasapiOutput(const WasapiOutput&) = delete;
  ~WasapiOutput() {
    if (started_) client_->Stop();
    CloseHandle(event_);
  }

  void start() {
    check(client_->Start(), "Start");
    started_ = true;
  }
  void stop() {
    if (!started_) return;
    check(client_->Stop(), "Stop");
    started_ = false;
  }
  // True when the device asks for audio, false after 250 ms without.
  bool wait() {
    const DWORD result = WaitForSingleObject(event_, 250);
    if (result == WAIT_FAILED) throw std::runtime_error("WASAPI event wait failed");
    return result != WAIT_TIMEOUT;
  }
  // Frames queued and not yet taken by the audio engine.
  UINT32 padding() {
    UINT32 frames = 0;
    check(client_->GetCurrentPadding(&frames), "Padding");
    if (frames > buffer) throw std::runtime_error("Invalid padding");
    return frames;
  }
  float* lock(UINT32 frames) {
    BYTE* data = nullptr;
    check(render_->GetBuffer(frames, &data), "GetBuffer");
    return reinterpret_cast<float*>(data);
  }
  void unlock(UINT32 frames, bool silent) {
    check(render_->ReleaseBuffer(frames, silent ? AUDCLNT_BUFFERFLAGS_SILENT : 0), "ReleaseBuffer");
  }
  IAudioClock* clock() const { return clock_.Get(); }

  std::string name;
  std::wstring id;
  UINT32 channels = 0, buffer = 0;

 private:
  ComPtr<IAudioClient> client_;
  ComPtr<IAudioRenderClient> render_;
  ComPtr<IAudioClock> clock_;
  HANDLE event_ = nullptr;
  bool started_ = false;
};
