#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <regex>
#include <string>
#include "nexus/failure_log.hpp"
#include "nexus/stamped_log.hpp"
#include "nexus/utc_stamp.hpp"

#define CHECK(condition) do { if (!(condition)) { \
  std::cerr << "FAILED line " << __LINE__ << ": " #condition "\n"; std::exit(1); } } while (0)

int main() {
  CHECK(nexus::utc_stamp(1796307127228) == "2026-12-03T14:12:07.228Z");
  CHECK(nexus::utc_stamp(1000) == "1970-01-01T00:00:01.000Z");

  const auto folder = std::filesystem::temp_directory_path() / "nexus-stamped-log-test";
  std::filesystem::remove_all(folder);
  std::filesystem::create_directory(folder);
  const auto file = folder / "renderer.log";
  {
    nexus::StampedLog log(file.string());
    CHECK(log.good());
    // Parts of one line get one stamp, and every line gets its own.
    log << "TELEMETRY submitted=" << 42 << " ok\n";
    log << "GATE mute=1\n";
    log << "STOPPED";
    log.flush();
    log << " CLEANLY\n";
  }
  std::ifstream in(file);
  const std::string text((std::istreambuf_iterator<char>(in)), {});
  in.close();
  const std::regex line(
      "(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z) TELEMETRY submitted=42 ok\\n"
      "\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z GATE mute=1\\n"
      "\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z STOPPED CLEANLY\\n");
  CHECK(std::regex_match(text, line));

  // A log that cannot open reports it, so the caller can refuse to run.
  nexus::StampedLog missing((folder / "no-such-folder" / "renderer.log").string());
  CHECK(!missing);

  nexus::failure_log = (folder / "renderer-errors.log").string();
  nexus::keep_failure("track failed");
  std::ifstream failures(nexus::failure_log);
  std::string first;
  std::getline(failures, first);
  CHECK(std::regex_match(first, std::regex("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z track failed")));
  failures.close();

  std::filesystem::remove_all(folder);
  std::cout << "PASS stamped log\n";
  return 0;
}
