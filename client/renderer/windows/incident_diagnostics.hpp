// Bounded audio-loop history. The real-time thread never formats text or waits
// for disk I/O; it hands a fixed-size snapshot to a best-effort writer.
#pragma once
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <mutex>
#include <string>
#include <thread>

namespace nexus {

struct AudioLoopTiming {
  double wait_ms=0, padding_ms=0, estimate_ms=0, clock_ms=0, acquire_ms=0;
  double command_ms=0, render_ms=0, release_ms=0, log_ms=0, device_ms=0;
  double log_format_ms=0, log_flush_ms=0, telemetry_ms=0, log_cpu_ms=-1;
  double total_ms=0, phase_error_ms=0;
  uint32_t queued_frames=0, filled_frames=0;
  bool wait_ok=false, clock_ok=false;
};

class AudioIncidentHistory {
 public:
  static constexpr size_t capacity=32;
  struct Snapshot {
    std::array<AudioLoopTiming,capacity> samples{};
    size_t count=0;
    uint64_t mute=0;
    int64_t home_ns=0, unix_ms=0;
    uint64_t dropped=0;
  };
  void push(const AudioLoopTiming& sample) {
    samples_[next_]=sample;next_=(next_+1)%capacity;
    if(count_<capacity)++count_;
  }
  Snapshot snapshot(uint64_t mute, int64_t home_ns, int64_t unix_ms) const {
    Snapshot out;out.count=count_;out.mute=mute;out.home_ns=home_ns;out.unix_ms=unix_ms;
    const size_t first=(next_+capacity-count_)%capacity;
    for(size_t i=0;i<count_;++i)out.samples[i]=samples_[(first+i)%capacity];
    return out;
  }
 private:
  std::array<AudioLoopTiming,capacity> samples_{};
  size_t next_=0,count_=0;
};

class AudioIncidentWriter {
 public:
  explicit AudioIncidentWriter(const std::string& log) : path_(incident_path(log)) {
    try { worker_=std::thread([this]{run();}); } catch(...) { /* Playback can run without diagnostics. */ }
  }
  AudioIncidentWriter(const AudioIncidentWriter&)=delete;
  AudioIncidentWriter& operator=(const AudioIncidentWriter&)=delete;
  ~AudioIncidentWriter() {
    if(!worker_.joinable())return;
    {std::lock_guard<std::mutex> lock(mutex_);stopping_=true;}
    ready_.notify_one();worker_.join();
  }
  // Never block the audio thread if the writer is occupied or backed up.
  bool submit(AudioIncidentHistory::Snapshot snapshot) {
    if(!worker_.joinable())return false;
    std::unique_lock<std::mutex> lock(mutex_,std::try_to_lock);
    if(!lock||size_==queue_.size()){++dropped_;return false;}
    snapshot.dropped=dropped_.exchange(0);
    queue_[(head_+size_)%queue_.size()]=snapshot;++size_;
    lock.unlock();ready_.notify_one();
    return true;
  }
  bool active() const { return worker_.joinable(); }
  uint64_t failures() const { return failures_.load(); }
  uint64_t pending_drops() const { return dropped_.load(); }
  static std::string incident_path(const std::string& log) {
    const auto folder=log.find_last_of("\\/");
    return (folder==std::string::npos?std::string():log.substr(0,folder+1))+"audio-incidents.log";
  }
 private:
  void run() {
    for(;;){
      AudioIncidentHistory::Snapshot item;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        ready_.wait(lock,[this]{return stopping_||size_!=0;});
        if(!size_&&stopping_)return;
        item=queue_[head_];head_=(head_+1)%queue_.size();--size_;
      }
      write(item);
    }
  }
  void write(const AudioIncidentHistory::Snapshot& item) noexcept {
    try {
      // Bound the file without generating one file per song. This may discard
      // older incidents when the next incident arrives after the limit.
      std::error_code ec;
      const auto bytes=std::filesystem::file_size(path_,ec);
      std::ofstream out(path_,std::ios::out|((!ec&&bytes>=1024*1024)?std::ios::trunc:std::ios::app));
      if(!out){++failures_;return;}
      const std::time_t seconds=static_cast<std::time_t>(item.unix_ms/1000);
      std::tm local{};
#ifdef _WIN32
      localtime_s(&local,&seconds);
#else
      localtime_r(&seconds,&local);
#endif
      out << std::put_time(&local,"%Y-%m-%dT%H:%M:%S") << '.' << std::setfill('0') << std::setw(3)
          << item.unix_ms%1000 << std::setfill(' ') << " mute=" << item.mute << " startHomeNs=" << item.home_ns
          << " dropped=" << item.dropped << " samples=" << item.count << '\n';
      out << "ms: wait padding estimate clock acquire command render release log device total phase_error log_format log_flush telemetry log_cpu; queued filled wait_ok clock_ok\n";
      out << std::fixed << std::setprecision(3);
      for(size_t i=0;i<item.count;++i){const auto& s=item.samples[i];
        out << s.wait_ms << ' ' << s.padding_ms << ' ' << s.estimate_ms << ' ' << s.clock_ms << ' '
            << s.acquire_ms << ' ' << s.command_ms << ' ' << s.render_ms << ' ' << s.release_ms << ' '
            << s.log_ms << ' ' << s.device_ms << ' ' << s.total_ms << ' ' << s.phase_error_ms << ' '
            << s.log_format_ms << ' ' << s.log_flush_ms << ' ' << s.telemetry_ms << ' ' << s.log_cpu_ms << "; " << s.queued_frames << ' '
            << s.filled_frames << ' ' << s.wait_ok << ' ' << s.clock_ok << '\n';
      }
      out.flush();if(!out)++failures_;
    }catch(...){ ++failures_; /* Diagnostics must not terminate playback. */ }
  }
  const std::string path_;
  std::mutex mutex_;
  std::condition_variable ready_;
  std::array<AudioIncidentHistory::Snapshot,4> queue_{};
  size_t head_=0,size_=0;
  bool stopping_=false;
  std::atomic<uint64_t> dropped_{0};
  std::atomic<uint64_t> failures_{0};
  std::thread worker_;
};
} // namespace nexus
