// The renderer's own log file. It is an ordinary std::ostream, so the code that
// writes to it does not change, and it puts a UTC stamp at the start of every
// line. The file is truncated when it opens: it holds one run.
#pragma once
#include <fstream>
#include <ostream>
#include <streambuf>
#include <string>
#include "nexus/utc_stamp.hpp"

namespace nexus {

class StampedLogBuf : public std::streambuf {
 public:
  explicit StampedLogBuf(const std::string& path) : file_(path, std::ios::out | std::ios::trunc) {}
  bool is_open() const { return file_.is_open(); }

 protected:
  int_type overflow(int_type c) override {
    if (traits_type::eq_int_type(c, traits_type::eof())) return traits_type::not_eof(c);
    const char ch = traits_type::to_char_type(c);
    return xsputn(&ch, 1) == 1 ? c : traits_type::eof();
  }
  std::streamsize xsputn(const char* s, std::streamsize n) override {
    std::streamsize done = 0;
    while (done < n) {
      if (at_line_start_) {
        file_ << utc_stamp_now() << ' ';
        at_line_start_ = false;
      }
      const char* end = s + n;
      const char* newline = s + done;
      while (newline < end && *newline != '\n') ++newline;
      const bool has_newline = newline < end;
      const std::streamsize take = static_cast<std::streamsize>(newline - (s + done)) + (has_newline ? 1 : 0);
      file_.write(s + done, take);
      if (has_newline) at_line_start_ = true;
      done += take;
    }
    return file_ ? n : done;
  }
  int sync() override {
    file_.flush();
    return file_ ? 0 : -1;
  }

 private:
  std::ofstream file_;
  bool at_line_start_ = true;
};

class StampedLog : public std::ostream {
 public:
  explicit StampedLog(const std::string& path) : std::ostream(nullptr), buf_(path) {
    rdbuf(&buf_);
    if (!buf_.is_open()) setstate(std::ios::badbit);
  }

 private:
  StampedLogBuf buf_;
};

}  // namespace nexus
