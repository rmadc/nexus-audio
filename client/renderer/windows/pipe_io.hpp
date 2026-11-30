// The Windows pipes under the control protocol (see nexus/pipe_link.hpp).
#pragma once
#include <windows.h>
#include <cstddef>
#include "nexus/pipe_link.hpp"

class PipeIo {
 public:
  PipeIo() : in_(GetStdHandle(STD_INPUT_HANDLE)), out_(GetStdHandle(STD_OUTPUT_HANDLE)) {
    // yt-dlp and ffmpeg must not inherit the command or reply pipe.
    SetHandleInformation(in_, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(out_, HANDLE_FLAG_INHERIT, 0);
  }
  long read(char* data, size_t size) {
    DWORD count = 0;
    return ReadFile(in_, data, static_cast<DWORD>(size), &count, nullptr) ? static_cast<long>(count) : -1;
  }
  long write(const char* data, size_t size) {
    DWORD count = 0;
    return WriteFile(out_, data, static_cast<DWORD>(size), &count, nullptr) ? static_cast<long>(count) : -1;
  }

 private:
  const HANDLE in_, out_;
};

using PipeLink = nexus::BasicPipeLink<PipeIo>;
