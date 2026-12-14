// Failures are appended to a file that a new start does not overwrite. The
// renderer runs hidden, so its standard error would be lost.
#pragma once
#include <chrono>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <string>
#include "nexus/utc_stamp.hpp"

namespace nexus {

// Empty until use_failure_log_beside(); nothing is kept before that.
inline std::string failure_log;

// The failure file lives in the same folder as the renderer's own log.
inline void use_failure_log_beside(const std::string& log) {
  const auto folder = log.find_last_of("\\/");
  failure_log = (folder == std::string::npos ? std::string() : log.substr(0, folder + 1)) + "renderer-errors.log";
}

// One line, stamped in UTC.
inline void keep_failure(const std::string& text) {
  if (failure_log.empty()) return;
  std::ofstream file(failure_log, std::ios::app);
  file << utc_stamp_now() << ' ' << text << '\n';
}

}  // namespace nexus
