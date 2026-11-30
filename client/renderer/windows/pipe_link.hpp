// The Windows side of the control protocol (see nexus/pipe_protocol.hpp). One
// thread reads commands and one writes, so the audio thread never waits for the
// adapter. When standard input closes, the adapter is gone and the renderer ends.
#pragma once
#include <windows.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include "nexus/pipe_protocol.hpp"

class PipeLink {
 public:
  explicit PipeLink(std::atomic<bool>& run) : run_(run) {
    in_ = GetStdHandle(STD_INPUT_HANDLE);
    out_ = GetStdHandle(STD_OUTPUT_HANDLE);
    // yt-dlp and ffmpeg must not inherit the command or reply pipe.
    SetHandleInformation(in_, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(out_, HANDLE_FLAG_INHERIT, 0);
    send("{\"type\":\"hello\",\"protocol\":" + std::to_string(nexus::pipe_protocol_version) + "}");
    // Both threads can be blocked in a pipe call at exit, so the object is
    // never destroyed and they are not joined.
    std::thread([this] { read_loop(); }).detach();
    std::thread([this] { write_loop(); }).detach();
  }

  // Only telemetry may be dropped, when the adapter reads too slowly.
  void send(const std::string& line, bool droppable = false) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (droppable && outgoing_.size() >= 64) return;
    outgoing_.push_back(line + "\n");
    wake_.notify_one();
  }

  // The next start or hold; the caller replies once it has applied it.
  bool take(nexus::PipeCommand& command) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (transport_.empty()) return false;
    command = transport_.front();
    transport_.pop_front();
    return true;
  }

  double gain() const { return gain_.load(); }

  // Gives the writer a moment to send what is queued before the process ends.
  void flush() {
    for (int i = 0; i < 100; ++i) {
      {
        std::lock_guard<std::mutex> lock(mutex_);
        if (outgoing_.empty() && !writing_) return;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
  }

 private:
  void write_loop() {
    for (;;) {
      std::string line;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait(lock, [this] { return !outgoing_.empty(); });
        line = std::move(outgoing_.front());
        outgoing_.pop_front();
        writing_ = true;
      }
      DWORD done = 0, offset = 0;
      while (offset < line.size()) {
        if (!WriteFile(out_, line.data() + offset, static_cast<DWORD>(line.size() - offset), &done, nullptr) || !done) {
          run_ = false;
          break;
        }
        offset += done;
      }
      std::lock_guard<std::mutex> lock(mutex_);
      writing_ = false;
    }
  }

  void read_loop() {
    std::string pending;
    char chunk[512];
    DWORD count = 0;
    while (ReadFile(in_, chunk, sizeof(chunk), &count, nullptr) && count) {
      pending.append(chunk, count);
      size_t end;
      while ((end = pending.find('\n')) != std::string::npos) {
        std::string line = pending.substr(0, end);
        pending.erase(0, end + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) accept(nexus::parse_pipe_command(line));
      }
      if (pending.size() > 4096) pending.clear();
    }
    run_ = false;
  }

  void accept(const nexus::PipeCommand& command) {
    using Type = nexus::PipeCommand::Type;
    if (command.type == Type::Invalid) {
      send(nexus::pipe_reply(command.id, command.error));
    } else if (command.type == Type::Gain) {
      gain_.store(command.gain);
      send(nexus::pipe_reply(command.id));
    } else if (command.type == Type::Quit) {
      send(nexus::pipe_reply(command.id));
      run_ = false;
    } else {
      std::lock_guard<std::mutex> lock(mutex_);
      transport_.push_back(command);
    }
  }

  std::atomic<bool>& run_;
  HANDLE in_ = nullptr, out_ = nullptr;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<std::string> outgoing_;
  std::deque<nexus::PipeCommand> transport_;
  std::atomic<double> gain_{1.0};
  bool writing_ = false;
};
