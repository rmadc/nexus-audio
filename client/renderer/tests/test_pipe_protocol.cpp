#include "nexus/pipe_protocol.hpp"
#include "nexus/store_source.hpp"
#include <cstdlib>
#include <iostream>

static void require(bool ok, const char* what) {
  if (!ok) { std::cerr << "FAIL: " << what << '\n'; std::exit(1); }
}

int main() {
  using Type = nexus::PipeCommand::Type;
  const auto start = nexus::parse_pipe_command(R"({"id":7,"cmd":"start","homeNs":"451000000000000001","positionMs":93500})");
  require(start.type == Type::Start && start.id == 7 && start.home_ns == 451000000000000001LL && start.position_ms == 93500,
          "start keeps a large time exactly");
  require(nexus::parse_pipe_command(R"({"id":1,"cmd":"hold"})").type == Type::Hold, "hold");
  require(nexus::parse_pipe_command(R"({"id":2,"cmd":"quit"})").type == Type::Quit, "quit");
  const auto load = nexus::parse_pipe_command(R"({"id":9,"cmd":"load","trackId":3,"source":"store:http://192.168.1.81:32130/songs/abcdefghijk/audio","positionMs":5})");
  require(load.type==Type::Load && load.track_id==3 && load.position_ms==5 && !load.source.empty(), "load carries a track source");
  require(load.behind_ms==0 && load.ahead_ms==0, "no window unless asked");
  const auto windowed=nexus::parse_pipe_command(R"({"id":9,"cmd":"load","trackId":3,"source":"abcdefghijk","positionMs":0,"behindMs":60000,"aheadMs":300000})");
  require(windowed.type==Type::Load && windowed.behind_ms==60000 && windowed.ahead_ms==300000, "load carries a window");
  require(nexus::parse_pipe_command(R"({"id":9,"cmd":"load","trackId":3,"source":"abcdefghijk","positionMs":0,"aheadMs":-1})").type==Type::Invalid, "bad window refused");
  const auto store=nexus::parse_store_source(load.source);
  require(store.url=="http://192.168.1.81:32130/songs/abcdefghijk/audio" && store.id=="abcdefghijk", "trusted store marker parsed");
  require(nexus::decoder_source(load.source,false)=="abcdefghijk", "failed store read retries YouTube ID");
  require(nexus::decoder_source("abcdefghijk",false)=="abcdefghijk", "YouTube fallback unchanged");
  bool rejected=false;try{nexus::parse_store_source("store:http://host/songs/abcdefghijk/audio?x=1");}catch(const std::invalid_argument&){rejected=true;}
  require(rejected,"store URL rejects extra query");
  require(nexus::parse_pipe_command(R"({"id":8,"cmd":"release","trackId":3})").type==Type::Release, "release");
  require(nexus::parse_pipe_command(R"({"id":8,"cmd":"load","trackId":3,"source":"bad;command","positionMs":0})").type==Type::Invalid, "reject unsafe source");
  require(nexus::parse_pipe_command(R"({"id":8,"cmd":"release","trackId":0})").type==Type::Invalid, "reject zero track id");
  const auto loud = nexus::parse_pipe_command(R"({"id":7,"cmd":"start","homeNs":"42","positionMs":0,"gainDb":-7.5})");
  require(loud.type == Type::Start && loud.gain_db == -7.5, "start takes the song gain");
  require(nexus::parse_pipe_command(R"({"id":7,"cmd":"start","homeNs":"42","positionMs":0,"gainDb":99})").type == Type::Invalid,
          "a wild song gain is refused");
  const auto track_start=nexus::parse_pipe_command(R"({"id":7,"cmd":"start","trackId":3,"homeNs":"42","positionMs":0})");
  require(track_start.type==Type::Start && track_start.track_id==3, "start selects track");
  const auto gain = nexus::parse_pipe_command(R"({"id":3,"cmd":"gain","value":0})");
  require(gain.type == Type::Gain && gain.gain == 0.0, "zero gain mutes");
  for (const char* bad : {"", "{", R"({"cmd":"hold"})", R"({"id":1})", R"({"id":1,"cmd":"play"})",
                          R"({"id":1,"cmd":"gain"})", R"({"id":1,"cmd":"gain","value":1.5})",
                          R"({"id":1,"cmd":"gain","value":"x"})", R"({"id":1,"cmd":"start","homeNs":"0","positionMs":0})",
                          R"({"id":1,"cmd":"start","homeNs":"5"})", R"({"id":1,"cmd":"start","homeNs":"-5","positionMs":0})",
                          R"({"id":1,"cmd":"hold")"}) {
    const auto command = nexus::parse_pipe_command(bad);
    require(command.type == Type::Invalid && !command.error.empty(), "invalid commands are rejected with a reason");
  }
  require(nexus::pipe_escape("a\"b\\c\n") == "a\\\"b\\\\c\\u000a", "escaping");
  require(nexus::pipe_reply(4) == R"({"type":"reply","id":4,"ok":true})", "ok reply");
  require(nexus::pipe_reply(5, "no") == R"({"type":"reply","id":5,"ok":false,"error":"no"})", "error reply");
  std::cout << "PASS: pipe protocol\n";
  return 0;
}
