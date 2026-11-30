// Failures are appended to a file that a new start does not overwrite. The
// renderer runs hidden, so its standard error would be lost.
#pragma once
#include <chrono>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <string>

namespace nexus {

// Empty until use_failure_log_beside(); nothing is kept before that.
inline std::string failure_log;

// The failure file lives in the same folder as the renderer's own log.
inline void use_failure_log_beside(const std::string& log) {
  const auto folder = log.find_last_of("\\/");
  failure_log = (folder == std::string::npos ? std::string() : log.substr(0, folder + 1)) + "renderer-errors.log";
}

// One line, stamped with the local time.
inline void keep_failure(const std::string& text) {
  if (failure_log.empty()) return;
  const auto now = std::chrono::system_clock::now();
  const std::time_t seconds = std::chrono::system_clock::to_time_t(now);
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000;
  std::tm local{};
#ifdef _WIN32
  localtime_s(&local, &seconds);
#else
  localtime_r(&seconds, &local);
#endif
  char stamp[40]{};
  std::snprintf(stamp, sizeof(stamp), "%04d-%02d-%02dT%02d:%02d:%02d.%03d", local.tm_year + 1900,
                local.tm_mon + 1, local.tm_mday, local.tm_hour, local.tm_min, local.tm_sec, static_cast<int>(ms));
  std::ofstream file(failure_log, std::ios::app);
  file << stamp << ' ' << text << '\n';
}

}  // namespace nexus
