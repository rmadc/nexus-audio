// The Linux side of the control protocol (see nexus/pipe_protocol.hpp), with the
// same interface as windows/pipe_link.hpp. One thread reads commands and one
// writes, so the audio thread never waits for the adapter. When standard input
// closes, the adapter is gone and the renderer ends.
#pragma once
#include <fcntl.h>
#include <unistd.h>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include "nexus/pipe_protocol.hpp"

class PipeLink {
 public:
  explicit PipeLink(std::atomic<bool>& run, int in = STDIN_FILENO, int out = STDOUT_FILENO)
      : run_(run), in_(in), out_(out) {
    // A reply to an adapter that is gone must fail, not kill the process.
    std::signal(SIGPIPE, SIG_IGN);
    // yt-dlp and ffmpeg get their own standard input and output; any other copy
    // of these pipes must close when they start.
    if (in_ > STDERR_FILENO) fcntl(in_, F_SETFD, FD_CLOEXEC);
    if (out_ > STDERR_FILENO) fcntl(out_, F_SETFD, FD_CLOEXEC);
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
      size_t offset = 0;
      while (offset < line.size()) {
        const ssize_t done = ::write(out_, line.data() + offset, line.size() - offset);
        if (done < 0 && errno == EINTR) continue;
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
      const ssize_t count = ::read(in_, chunk, sizeof(chunk));
      if (count < 0 && errno == EINTR) continue;
      if (count <= 0) break;
      pending.append(chunk, static_cast<size_t>(count));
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
  const int in_, out_;
  std::mutex mutex_;
  std::condition_variable wake_;
  std::deque<std::string> outgoing_;
  std::deque<nexus::PipeCommand> transport_;
  std::atomic<double> gain_{1.0};
  bool writing_ = false;
};
