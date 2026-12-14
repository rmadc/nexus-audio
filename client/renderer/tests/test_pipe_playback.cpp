#include <cmath>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <vector>
#include "nexus/pipe_playback.hpp"

#define CHECK(condition) do { if (!(condition)) { \
  std::cerr << "FAILED line " << __LINE__ << ": " #condition "\n"; std::exit(1); } } while (0)

using nexus::ContinuousSongRenderer;
using nexus::PipeCommand;

static constexpr size_t frames = 480;

static void append_mono(nexus::StreamingPcm& stream,const float* input,size_t count){
 std::vector<float> stereo;stereo.reserve(count*2);
 for(size_t i=0;i<count;++i){stereo.push_back(input[i]);stereo.push_back(input[i]);}
 stream.append(stereo.data(),stereo.size());
}
int main() {
  nexus::StreamingPcm pcm;
  const std::vector<float> song(48000 * 4, 0.5f);
  append_mono(pcm,song.data(),song.size());
  const int64_t start = 1000000000;
  auto cursor = std::make_unique<ContinuousSongRenderer>(pcm, start, 1.0);
  nexus::PipePlayback playback(pcm, std::move(cursor), 1.0, start, 0, 1.0);
  std::ostringstream log;
  std::vector<float> block(frames * 2);
  double heard = start + 1e9;
  const auto play = [&] {
    playback.render(block.data(), frames, 2, heard, true, static_cast<int64_t>(heard), 0, log);
    heard += 1e7;
    return block.back();
  };

  // A start that has passed joins one second into the song.
  play();
  CHECK(playback.stats().started);
  CHECK(std::abs(playback.stats().position_frames - (48000 + frames)) < 1);
  CHECK(std::abs(play() - 0.5f) < 1e-4f);

  // The gain ramps over one block and then holds.
  playback.set_gain(0.5);
  play();
  CHECK(block.front() > 0.25f && std::abs(block.back() - 0.25f) < 1e-4f);
  CHECK(std::abs(play() - 0.25f) < 1e-4f);
  playback.set_gain(1.0);
  play();

  // Balance attenuates only the opposite side and centre preserves both.
  playback.set_balance(0); play();
  CHECK(std::abs(block[block.size()-2]-0.5f)<1e-4f && std::abs(block.back())<1e-4f);
  playback.set_balance(100); play();
  CHECK(std::abs(block[block.size()-2])<1e-4f && std::abs(block.back()-0.5f)<1e-4f);
  playback.set_balance(50); play();
  CHECK(std::abs(block[block.size()-2]-0.5f)<1e-4f && std::abs(block.back()-0.5f)<1e-4f);

  // A hold fades the next block out and then stays silent.
  PipeCommand hold;
  hold.type = PipeCommand::Type::Hold;
  playback.apply(hold);
  play();
  CHECK(block.front() > 0.4f && block.back() == 0.0f);
  play();
  CHECK(block.front() == 0.0f && block.back() == 0.0f);
  CHECK(playback.held());
  CHECK(playback.telemetry(1, true, song.size(), true, 0, 0).find("\"started\":false,\"held\":true") != std::string::npos);

  // A new start makes a new cursor where the song should be by now.
  PipeCommand again;
  again.type = PipeCommand::Type::Start;
  again.home_ns = static_cast<int64_t>(heard);
  again.position_ms = 2000;
  playback.apply(again);
  CHECK(!playback.held());
  play();
  CHECK(std::abs(playback.stats().position_frames - (96000 + frames)) < 1);

  // The same start moved by a changed delay keeps the cursor.
  PipeCommand moved = again;
  moved.home_ns += 1000000;
  playback.apply(moved);
  play();
  CHECK(playback.home_ns() == moved.home_ns);
  CHECK(playback.stats().position_frames > 96000 + frames);

  // A replaced output stream lands in step and ramps up from silence.
  playback.rejoin();
  play();
  CHECK(block.front() < 0.01f && block.back() > 0.4f);
  const double expected = 96000 + (heard - 1e7 - moved.home_ns) * 48000 / 1e9 + frames;
  CHECK(std::abs(playback.stats().position_frames - expected) < 2);

  // The song gain raises and lowers the level; a boost past full scale is
  // turned down instead of clipped.
  {
    nexus::StreamingPcm longer;
    const std::vector<float> long_song(48000 * 30, 0.5f);
    append_mono(longer, long_song.data(), long_song.size());
    nexus::PipePlayback level(longer, std::make_unique<ContinuousSongRenderer>(longer, start, 1.0), 1.0, start, 0, 1.0);
    double at = start + 1e9;
    const auto run = [&](int blocks) {
      for (int i = 0; i < blocks; ++i, at += 1e7)
        level.render(block.data(), frames, 2, at, true, static_cast<int64_t>(at), 0, log);
      return block.back();
    };
    CHECK(std::abs(run(2) - 0.5f) < 1e-3f);
    level.set_song_gain_db(-6);
    CHECK(run(1) > 0.49f);  // no step while the song plays
    CHECK(std::abs(run(200) - 0.2506f) < 1e-3f);
    level.set_song_gain_db(24);
    run(600);
    for (const float sample : block) CHECK(std::abs(sample) <= 0.981f);
    CHECK(block.back() > 0.97f);
    level.set_song_gain_db(0);
    CHECK(std::abs(run(600) - 0.5f) < 1e-3f);
  }

  const auto line = playback.telemetry(123, true, song.size(), true, 0, 259);
  CHECK(line.find("{\"type\":\"telemetry\",\"startHomeNs\":\"" + std::to_string(moved.home_ns) + "\",\"submittedFrames\":123,") == 0);
  CHECK(line.find("\"ytExit\":0,\"ffExit\":259") != std::string::npos);
  CHECK(line.find("\"trace\":\"none\"}") != std::string::npos);
  // A different, already-buffered stereo song can take over without replacing
  // the playback object. Both channels keep their identity and shared clock.
  nexus::StreamingPcm next;
  std::vector<float> next_pcm(48000 * 2 * 4);
  for(size_t i=0;i<next_pcm.size()/2;++i){next_pcm[2*i]=0.2f;next_pcm[2*i+1]=-0.4f;}
  next.append(next_pcm.data(),next_pcm.size());
  const int64_t next_start=static_cast<int64_t>(heard+20000000);
  playback.replace_song(next,next_start,0);
  play();CHECK(block.front()==0.0f && block.back()==0.0f);
  play();CHECK(block.front()==0.0f && block.back()==0.0f);
  play();play();
  CHECK(std::abs(block[0]-0.2f)<1e-4f);
  CHECK(std::abs(block[1]+0.4f)<1e-4f);
  CHECK(playback.home_ns()==next_start);
  CHECK(playback.stats().position_frames>=960 && playback.stats().position_frames<962);

  std::cout << "pipe playback tests passed\n";
}
