#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <thread>
#include "incident_diagnostics.hpp"

#define CHECK(condition) do { if (!(condition)) { \
  std::cerr << "FAILED line " << __LINE__ << ": " #condition "\n"; std::exit(1); } } while (0)

int main() {
  nexus::AudioIncidentHistory history;
  for(int i=0;i<40;++i){nexus::AudioLoopTiming sample;sample.wait_ms=i;history.push(sample);}
  const auto snapshot=history.snapshot(2,123456,1796286799000);
  CHECK(snapshot.count==32);
  CHECK(snapshot.samples.front().wait_ms==8);
  CHECK(snapshot.samples.back().wait_ms==39);

  const auto unique=std::chrono::steady_clock::now().time_since_epoch().count();
  const auto folder=std::filesystem::temp_directory_path()/("nexus-incident-test-"+std::to_string(unique));
  std::filesystem::create_directory(folder);
  const auto file=folder/"audio-incidents.log";
  {
    nexus::AudioIncidentWriter writer((folder/"renderer.log").string());
    CHECK(!std::filesystem::exists(file));
    bool accepted=false;
    for(int i=0;i<100&&!accepted;++i){accepted=writer.submit(snapshot);if(!accepted)std::this_thread::sleep_for(std::chrono::milliseconds(1));}
    CHECK(accepted);
  }
  CHECK(std::filesystem::exists(file));
  std::ifstream in(file);
  const std::string first((std::istreambuf_iterator<char>(in)),{});
  CHECK(first.find("2026-12-03T08:33:19.000Z mute=2 startHomeNs=123456")!=std::string::npos);
  CHECK(first.find("39.000")!=std::string::npos);
  CHECK(first.find("log_format log_flush telemetry log_cpu")!=std::string::npos);
  in.close();
  {
    nexus::AudioIncidentWriter writer((folder/"next-song.log").string());
    bool accepted=false;
    for(int i=0;i<100&&!accepted;++i){accepted=writer.submit(history.snapshot(1,789,1796286800000));if(!accepted)std::this_thread::sleep_for(std::chrono::milliseconds(1));}
    CHECK(accepted);
  }
  std::ifstream again(file);
  const std::string combined((std::istreambuf_iterator<char>(again)),{});
  CHECK(combined.find("mute=2 startHomeNs=123456")!=std::string::npos);
  CHECK(combined.find("mute=1 startHomeNs=789")!=std::string::npos);
  again.close();
  {
    std::ofstream oversized(file,std::ios::trunc|std::ios::binary);
    oversized << std::string(1024*1024,'x');
  }
  {
    nexus::AudioIncidentWriter writer((folder/"third-song.log").string());
    bool accepted=false;
    for(int i=0;i<100&&!accepted;++i){accepted=writer.submit(snapshot);if(!accepted)std::this_thread::sleep_for(std::chrono::milliseconds(1));}
    CHECK(accepted);
  }
  CHECK(std::filesystem::file_size(file)<1024*1024);
  std::ifstream rotated(file);
  const std::string latest((std::istreambuf_iterator<char>(rotated)),{});
  CHECK(latest.find("mute=2 startHomeNs=123456")!=std::string::npos);
  rotated.close();
  std::filesystem::remove_all(folder);
}
