// The renderer's end of the control protocol (see nexus/pipe_protocol.hpp). One
// thread reads commands and one writes, so the audio thread never waits for the
// adapter. When standard input closes, the adapter is gone and the renderer ends.
//
// Io carries the bytes and is the only part that differs between systems (see
// windows/pipe_io.hpp and linux/pipe_io.hpp):
//   long read(char* data, size_t size);         // 0 or less: input has ended
//   long write(const char* data, size_t size);  // 0 or less: output is broken
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include "nexus/pipe_protocol.hpp"

namespace nexus {

template <class Io>
class BasicPipeLink {
 public:
  // `io_arguments` go to Io's constructor.
  template <class... Arguments>
  explicit BasicPipeLink(std::atomic<bool>& run, Arguments&&... io_arguments)
      : run_(run), io_(std::forward<Arguments>(io_arguments)...) {
    send("{\"type\":\"hello\",\"protocol\":" + std::to_string(pipe_protocol_version) + "}");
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
  bool take(PipeCommand& command) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (transport_.empty()) return false;
    command = transport_.front();
    transport_.pop_front();
    return true;
  }

  double gain() const { return gain_.load(); }
  double balance() const { return balance_.load(); }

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
      size_t offset = 0;
      while (offset < line.size()) {
        const long done = io_.write(line.data() + offset, line.size() - offset);
        if (done <= 0) {
          run_ = false;
          break;
        }
        offset += static_cast<size_t>(done);
      }
      std::lock_guard<std::mutex> lock(mutex_);
      writing_ = false;
    }
  }

  void read_loop() {
    std::string pending;
    char chunk[512];
    for (;;) {
      const long count = io_.read(chunk, sizeof(chunk));
      if (count <= 0) break;
      pending.append(chunk, static_cast<size_t>(count));
      size_t end;
      while ((end = pending.find('\n')) != std::string::npos) {
        std::string line = pending.substr(0, end);
        pending.erase(0, end + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) accept(parse_pipe_command(line));
      }
      if (pending.size() > 4096) pending.clear();
    }
    run_ = false;
  }

  // Gain and quit act at once; start and hold wait for the audio thread.
  void accept(const PipeCommand& command) {
    using Type = PipeCommand::Type;
    if (command.type == Type::Invalid) {
      send(pipe_reply(command.id, command.error));
    } else if (command.type == Type::Gain) {
      gain_.store(command.gain);
      balance_.store(command.balance);
      send(pipe_reply(command.id));
    } else if (command.type == Type::Quit) {
      send(pipe_reply(command.id));
      run_ = false;
    } else {
      std::lock_guard<std::mutex> lock(mutex_);
      transport_.push_back(command);
    }
  }

  std::atomic<bool>& run_;
  Io io_;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<std::string> outgoing_;
  std::deque<PipeCommand> transport_;
  std::atomic<double> gain_{1.0};
  std::atomic<double> balance_{50.0};
  bool writing_ = false;
};

}  // namespace nexus
