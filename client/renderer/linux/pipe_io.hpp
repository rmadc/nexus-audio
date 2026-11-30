// The Linux pipes under the control protocol (see nexus/pipe_link.hpp).
#pragma once
#include <fcntl.h>
#include <unistd.h>
#include <cerrno>
#include <csignal>
#include <cstddef>
#include "nexus/pipe_link.hpp"

class PipeIo {
 public:
  explicit PipeIo(int in = STDIN_FILENO, int out = STDOUT_FILENO) : in_(in), out_(out) {
    // A reply to an adapter that is gone must fail, not kill the process.
    std::signal(SIGPIPE, SIG_IGN);
    // yt-dlp and ffmpeg get their own standard input and output; any other copy
    // of these pipes must close when they start.
    if (in_ > STDERR_FILENO) fcntl(in_, F_SETFD, FD_CLOEXEC);
    if (out_ > STDERR_FILENO) fcntl(out_, F_SETFD, FD_CLOEXEC);
  }
  long read(char* data, size_t size) {
    ssize_t count;
    do count = ::read(in_, data, size); while (count < 0 && errno == EINTR);
    return static_cast<long>(count);
  }
  long write(const char* data, size_t size) {
    ssize_t count;
    do count = ::write(out_, data, size); while (count < 0 && errno == EINTR);
    return static_cast<long>(count);
  }

 private:
  const int in_, out_;
};

using PipeLink = nexus::BasicPipeLink<PipeIo>;
