// The renderer's control protocol: one JSON object per line. The adapter writes
// commands to standard input and reads replies, states and telemetry from
// standard output. Large integers travel as strings.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>

namespace nexus {

constexpr int pipe_protocol_version = 1;

struct PipeCommand {
  enum class Type { Invalid, Start, Hold, Gain, Quit, Load, Release };
  Type type = Type::Invalid;
  uint64_t id = 0, track_id = 0;
  int64_t home_ns = -1, position_ms = 0;
  // How much of the song to hold around the playhead. Ahead 0: all of it on a
  // load, unchanged on a start.
  int64_t behind_ms = 0, ahead_ms = 0;
  double gain = -1;
  double balance = 50;
  double gain_db = 0;  // the song's loudness correction, on start
  std::string source, error;
};

// Reads one value of a flat object: the text of a string or of a number. The
// commands never contain nested values or escaped quotes.
inline bool pipe_field(const std::string& line, const std::string& key, std::string& value) {
  const std::string name = "\"" + key + "\":";
  size_t at = line.find(name);
  if (at == std::string::npos) return false;
  at += name.size();
  while (at < line.size() && line[at] == ' ') ++at;
  if (at >= line.size()) return false;
  if (line[at] == '"') {
    const size_t end = line.find('"', at + 1);
    if (end == std::string::npos) return false;
    value = line.substr(at + 1, end - at - 1);
    return true;
  }
  size_t end = at;
  while (end < line.size() && line[end] != ',' && line[end] != '}' && line[end] != ' ') ++end;
  value = line.substr(at, end - at);
  return !value.empty();
}

inline bool pipe_integer(const std::string& text, int64_t& out) {
  if (text.empty() || text.size() > 19 || text.find_first_not_of("0123456789") != std::string::npos) return false;
  out = std::strtoll(text.c_str(), nullptr, 10);
  return out >= 0;
}

// An optional length of time, at most 12 hours.
inline bool pipe_span(const std::string& line, const std::string& key, int64_t& out) {
  std::string text;
  if (!pipe_field(line, key, text)) return true;
  return pipe_integer(text, out) && out <= 43200000;
}

inline PipeCommand parse_pipe_command(const std::string& line) {
  PipeCommand command;
  std::string text, name;
  int64_t number = 0;
  if (line.size() < 2 || line.size() > 1024 || line.front() != '{' || line.back() != '}') {
    command.error = "not a complete JSON object";
    return command;
  }
  if (!pipe_field(line, "id", text) || !pipe_integer(text, number)) {
    command.error = "missing id";
    return command;
  }
  command.id = static_cast<uint64_t>(number);
  if (!pipe_field(line, "cmd", name)) {
    command.error = "missing cmd";
    return command;
  }
  if (name == "load" || name == "release") {
    int64_t track = 0;
    if (!pipe_field(line, "trackId", text) || !pipe_integer(text, track) || track <= 0) command.error = "invalid trackId";
    else if (name == "release") {command.track_id = static_cast<uint64_t>(track);command.type = PipeCommand::Type::Release;}
    else {
      int64_t position = 0;
      if (!pipe_field(line, "source", command.source) || command.source.empty() || command.source.size()>512 ||
          command.source.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._:/") != std::string::npos)
        command.error = "invalid source";
      else if (!pipe_field(line, "positionMs", text) || !pipe_integer(text, position) || position > 43200000)
        command.error = "invalid positionMs";
      else if (!pipe_span(line, "behindMs", command.behind_ms) || !pipe_span(line, "aheadMs", command.ahead_ms))
        command.error = "invalid window";
      else {command.track_id = static_cast<uint64_t>(track);command.position_ms = position;command.type = PipeCommand::Type::Load;}
    }
  } else if (name == "hold") command.type = PipeCommand::Type::Hold;
  else if (name == "quit") command.type = PipeCommand::Type::Quit;
  else if (name == "gain") {
    char* end = nullptr;
    if (pipe_field(line, "value", text)) command.gain = std::strtod(text.c_str(), &end);
    if (!end || *end || !std::isfinite(command.gain) || command.gain < 0 || command.gain > 1) command.error = "gain must be 0 to 1";
    else {
      if (pipe_field(line, "balance", text)) {
        command.balance = std::strtod(text.c_str(), &end);
        if (*end || !std::isfinite(command.balance) || command.balance < 0 || command.balance > 100) {
          command.error = "balance must be 0 to 100";
          return command;
        }
      }
      command.type = PipeCommand::Type::Gain;
    }
  } else if (name == "start") {
    int64_t home = 0, position = 0;
    char* end = nullptr;
    if (pipe_field(line, "gainDb", text)) {
      command.gain_db = std::strtod(text.c_str(), &end);
      if (*end || !std::isfinite(command.gain_db) || std::abs(command.gain_db) > 24) {
        command.error = "invalid gainDb";
        return command;
      }
    }
    if (!pipe_field(line, "homeNs", text) || !pipe_integer(text, home) || home <= 0) command.error = "invalid homeNs";
    else if (!pipe_field(line, "positionMs", text) || !pipe_integer(text, position) || position > 43200000) command.error = "invalid positionMs";
    else {
      int64_t track = 0;
      if (pipe_field(line, "trackId", text) && (!pipe_integer(text, track) || track <= 0)) command.error = "invalid trackId";
      else if (!pipe_span(line, "aheadMs", command.ahead_ms)) command.error = "invalid window";
      else {
        command.type = PipeCommand::Type::Start;
        command.home_ns = home;
        command.position_ms = position;
        command.track_id = static_cast<uint64_t>(track);
      }
    }
  } else command.error = "unknown cmd";
  return command;
}

inline std::string pipe_escape(const std::string& text) {
  std::string out;
  out.reserve(text.size());
  for (const char c : text) {
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (static_cast<unsigned char>(c) < 0x20) {
      char code[8];
      std::snprintf(code, sizeof(code), "\\u%04x", static_cast<unsigned>(c));
      out += code;
    } else out += c;
  }
  return out;
}

inline std::string pipe_reply(uint64_t id, const std::string& error = std::string()) {
  return "{\"type\":\"reply\",\"id\":" + std::to_string(id) +
         (error.empty() ? std::string(",\"ok\":true}") : ",\"ok\":false,\"error\":\"" + pipe_escape(error) + "\"}");
}

}  // namespace nexus
