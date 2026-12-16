// The Linux renderer: plays one song through ALSA, in step with the HOME clock.
// It runs only under the adapter (--pipe). What it does with the song is shared
// with the Windows renderer; this file owns the ALSA stream and says when each
// block will be heard.
#include "alsa_output.hpp"
#include <sched.h>
#include <unistd.h>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "nexus/stamped_log.hpp"
#include "nexus/failure_log.hpp"
#include "nexus/live_clock.hpp"
#include "nexus/pipe_playback.hpp"
#include "nexus/persistent_session.hpp"
#include "nexus/renderer_args.hpp"
#include "nexus/stream_start.hpp"
#include "nexus/store_source.hpp"
#include "pipe_io.hpp"
#include "stream_decoder.hpp"

namespace {
std::atomic<bool> run{true};
void on_stop(int) { run = false; }

// Set once the pipe exists, so a fatal error also reaches the adapter.
PipeLink* adapter = nullptr;

// Experimental persistent path: one ALSA device and one clock for many tracks.
int render_persistent(const nexus::RendererArgs& a) {
  adapter=new PipeLink(run);
  char machine[256]{};gethostname(machine,sizeof(machine)-1);
  nexus::use_failure_log_beside(a.log);
  nexus::StampedLog detail(a.log);
  if(!detail)throw std::runtime_error("Cannot open diagnostic log: "+a.log);
  detail.exceptions(std::ios::badbit);
  detail << "NEXUS PERSISTENT ALSA machine=" << machine << " device=\"" << a.device << "\"\n";
  nexus::LiveHomeClock net(a.host,a.port);net.start();
  using Session=nexus::PersistentSession<StreamDecoder,PipeLink>;
  Session session([&](nexus::StreamingPcm& pcm,const std::string& source,bool visionos){
    return std::make_unique<StreamDecoder>(pcm,nexus::decoder_source(source,visionos),visionos,nexus::failure_log);
  },*adapter);
  // The decoder owner thread was created before this audio-only priority change.
  sched_param priority{};priority.sched_priority=10;
  const bool realtime=sched_setscheduler(0,SCHED_FIFO|SCHED_RESET_ON_FORK,&priority)==0;
  detail << "PRIORITY realtime=" << realtime << "\n";
  uint64_t submitted=0,underruns=0;bool opened=false,waiting_logged=false;
  const auto commands=[&](bool valid){nexus::PipeCommand command;
    while(adapter->take(command))session.apply(command,valid);session.pump(valid);};
  while(run){
    try{
      AlsaOutput output(a.device);const auto buffer=output.buffer,period=output.period;
      std::vector<float> block(static_cast<size_t>(buffer)*channels,0.0f);
      detail << "STREAM rate=" << rate << " periodFrames=" << period << " bufferFrames=" << buffer << "\n";detail.flush();
      const auto recover=[&](int code,const char* what){
        if(code!=-EPIPE && code!=-ESTRPIPE && code!=-EINTR)throw AlsaError(what,code);
        if(code==-EPIPE)++underruns;
        check(snd_pcm_recover(output.pcm(),code,1),what);
      };
      opened=true;waiting_logged=false;adapter->send("{\"type\":\"deviceReady\"}");
      int silent_waits=0;auto next_log=std::chrono::steady_clock::now();
      while(run){
        if(snd_pcm_state(output.pcm())==SND_PCM_STATE_RUNNING){
          const int ready=snd_pcm_wait(output.pcm(),250);
          if(ready<0){recover(ready,"wait");continue;}
          if(ready==0){if(++silent_waits>=8)throw std::runtime_error("ALSA output stalled for 2 s");
            commands(nexus::usable(net.snapshot(),nexus::steady_ns()));continue;}
        }
        silent_waits=0;snd_pcm_sframes_t room=0,delay=0;
        const int read=snd_pcm_avail_delay(output.pcm(),&room,&delay);
        if(read<0){recover(read,"delay");continue;}
        const int64_t now=nexus::steady_ns();const auto snap=net.snapshot();
        const bool valid=nexus::usable(snap,now);commands(valid);session.set_gain(adapter->gain());session.set_balance(adapter->balance());
        if(room<static_cast<snd_pcm_sframes_t>(period)){std::this_thread::sleep_for(std::chrono::milliseconds(1));continue;}
        const size_t fill=std::min(static_cast<size_t>(room),static_cast<size_t>(buffer));
        if(delay<0)delay=0;
        const double local=static_cast<double>(now)+static_cast<double>(delay)*1e9/rate;
        const double home=valid?snap.map.to_home_ns(static_cast<int64_t>(local)):0.0;
        session.render(block.data(),fill,channels,home,valid,now,static_cast<uint64_t>(delay),detail);
        size_t written=0;
        while(written<fill && run){
          const auto wrote=snd_pcm_writei(output.pcm(),block.data()+written*channels,fill-written);
          if(wrote<0){recover(static_cast<int>(wrote),"write");break;}
          written+=static_cast<size_t>(wrote);
        }
        submitted+=written;
        if(std::chrono::steady_clock::now()>=next_log){
          if(auto* playback=session.playback()){
            auto* track=session.current_track();
            if(track){const auto stats=playback->stats();
              detail << std::fixed << std::setprecision(3) << "TELEMETRY submitted=" << submitted << " delayFrames=" << delay
                     << " underruns=" << underruns << " clockReady=" << valid << " songPhaseErrorMs=" << stats.phase_error_ms
                     << " songPeakErrorMs=" << stats.peak_error_ms << " gateMutes=" << stats.gate_mutes << "\n";detail.flush();
              adapter->send(playback->telemetry(submitted,valid,track->decoder->received_samples(),track->decoder->done(),
                track->decoder->yt_exit(),track->decoder->ff_exit(),session.current_id(),track->decoder->duration_ms()),true);
            }
          }
          next_log=std::chrono::steady_clock::now()+std::chrono::seconds(1);
        }
      }
      break;
    }catch(const std::runtime_error& lost){
      if(!opened)throw;
      if(!waiting_logged){nexus::keep_failure(std::string("audio output lost, reopening: ")+lost.what());
        detail << "AUDIO_REOPEN reason=\"" << lost.what() << "\"\n";detail.flush();waiting_logged=true;}
      commands(nexus::usable(net.snapshot(),nexus::steady_ns()));adapter->send("{\"type\":\"waitingForDevice\"}",true);
      std::this_thread::sleep_for(std::chrono::milliseconds(250));session.rejoin();
    }
  }
  net.stop();detail << "STOPPED CLEANLY submitted=" << submitted << " underruns=" << underruns << "\n";detail.flush();adapter->flush();return 0;
}

int render(const nexus::RendererArgs& a) {
  adapter = new PipeLink(run);
  char machine[256]{};
  gethostname(machine, sizeof(machine) - 1);
  nexus::use_failure_log_beside(a.log);
  nexus::keep_failure("loading track=" + a.stream_track);
  nexus::StampedLog detail(a.log);
  if (!detail) throw std::runtime_error("Cannot open diagnostic log: " + a.log);
  detail.exceptions(std::ios::badbit);
  detail << "NEXUS LIVE ALSA machine=" << machine << " device=\"" << a.device << "\" host=" << a.host << ":" << a.port << "\n";

  nexus::LiveHomeClock net(a.host, a.port);
  net.start();
  nexus::StreamingPcm pcm;
  const auto make = [&](bool visionos) {
    return std::make_unique<StreamDecoder>(pcm, nexus::decoder_source(a.stream_track,visionos), visionos, nexus::failure_log);
  };
  auto decoder = make(true);
  auto started = nexus::start_playback(decoder, pcm, make, *adapter, net, run, a, detail);
  if (!started.playback) return 0;
  auto& playback = *started.playback;

  // Real-time priority, for this thread only and not for anything it starts.
  // Without the right to use it, playback runs at normal priority.
  sched_param priority{};
  priority.sched_priority = 10;
  const bool realtime = sched_setscheduler(0, SCHED_FIFO | SCHED_RESET_ON_FORK, &priority) == 0;
  detail << "PRIORITY realtime=" << realtime << "\n";

  // The output stream is opened only now, so a renderer that waits for its start
  // holds no device. When it is lost, a new one is opened and playback rejoins at
  // the right place in the song.
  const auto begin = std::chrono::steady_clock::now();
  const auto in_time = [&] { return run && std::chrono::steady_clock::now() - begin < std::chrono::seconds(a.seconds); };
  uint64_t submitted = 0, underruns = 0;
  bool start_replied = false, opened = false, waiting_logged = false;
  const auto apply = [&](const nexus::PipeCommand& command) {
    playback.apply(command);
    adapter->send(nexus::pipe_reply(command.id));
  };
  const auto reply_to_start = [&] {
    if (!start_replied) adapter->send(nexus::pipe_reply(started.start_id));
    start_replied = true;
  };
  while (in_time()) {
    try {
      AlsaOutput output(a.device);
      const auto buffer = output.buffer, period = output.period;
      std::vector<float> block(static_cast<size_t>(buffer) * channels, 0.0f);
      detail << "STREAM rate=" << rate << " periodFrames=" << period << " bufferFrames=" << buffer << "\n";
      detail.flush();
      const auto recover = [&](int code, const char* what) {
        if (code != -EPIPE && code != -ESTRPIPE && code != -EINTR) throw AlsaError(what, code);
        if (code == -EPIPE) ++underruns;
        check(snd_pcm_recover(output.pcm(), code, 1), what);
      };
      opened = true;
      waiting_logged = false;
      reply_to_start();
      int silent_waits = 0;
      auto next_log = std::chrono::steady_clock::now();
      snd_pcm_sframes_t least_delay = 0, most_delay = 0;
      bool measured = false;
      while (in_time()) {
        // A stream that has not started yet only has room to be filled.
        if (snd_pcm_state(output.pcm()) == SND_PCM_STATE_RUNNING) {
          const int ready = snd_pcm_wait(output.pcm(), 250);
          if (ready < 0) { recover(ready, "wait"); continue; }
          if (ready == 0) {
            if (++silent_waits >= 8) throw std::runtime_error("ALSA output stalled for 2 s");
            continue;
          }
        }
        silent_waits = 0;
        // Room and delay from one reading, with the local time beside it.
        snd_pcm_sframes_t room = 0, delay = 0;
        const int read = snd_pcm_avail_delay(output.pcm(), &room, &delay);
        if (read < 0) { recover(read, "delay"); continue; }
        const int64_t now = nexus::steady_ns();
        if (room < static_cast<snd_pcm_sframes_t>(period)) {
          std::this_thread::sleep_for(std::chrono::milliseconds(1));
          continue;
        }
        const size_t fill = std::min(static_cast<size_t>(room), static_cast<size_t>(buffer));
        const auto snap = net.snapshot();
        const bool valid = nexus::usable(snap, now);
        playback.set_gain(adapter->gain());playback.set_balance(adapter->balance());
        nexus::PipeCommand command;
        if (adapter->take(command)) apply(command);
        if (delay < 0) delay = 0;
        // The frames already queued are heard first.
        const double first_local = static_cast<double>(now) + static_cast<double>(delay) * 1e9 / rate;
        const double first_home = valid ? snap.map.to_home_ns(static_cast<int64_t>(first_local)) : 0.0;
        playback.render(block.data(), fill, channels, first_home, valid, now, static_cast<uint64_t>(delay), detail);
        size_t written = 0;
        while (written < fill && run) {
          const auto wrote = snd_pcm_writei(output.pcm(), block.data() + written * channels, fill - written);
          // After an underrun the rest of this block is too late; the cursor
          // finds its place again.
          if (wrote < 0) { recover(static_cast<int>(wrote), "write"); break; }
          written += static_cast<size_t>(wrote);
        }
        submitted += written;
        if (!measured || delay < least_delay) least_delay = delay;
        if (!measured || delay > most_delay) most_delay = delay;
        measured = true;
        if (std::chrono::steady_clock::now() >= next_log) {
          const auto s = playback.stats();
          detail << std::fixed << std::setprecision(3) << "TELEMETRY submitted=" << submitted << " delayFrames=" << delay
                 << " minDelayFrames=" << least_delay << " maxDelayFrames=" << most_delay << " underruns=" << underruns
                 << " clockReady=" << valid << " accepted=" << snap.accepted << " rejected=" << snap.rejected
                 << " estimatedUncertaintyMs=" << (valid ? snap.map.uncertainty_ns / 1e6 : -1)
                 << " songPhaseErrorMs=" << s.phase_error_ms << " songPeakErrorMs=" << s.peak_error_ms
                 << " gateMutes=" << s.gate_mutes << "\n";
          detail.flush();
          measured = false;
          adapter->send(playback.telemetry(submitted, valid, decoder->received_samples(), decoder->done(),
                                        decoder->yt_exit(), decoder->ff_exit()), true);
          next_log = std::chrono::steady_clock::now() + std::chrono::seconds(1);
        }
      }
      break;
    } catch (const std::runtime_error& lost) {
      // A device that never opened is a configuration fault, not a lost one.
      if (!opened) throw;
      if (!waiting_logged) {
        nexus::keep_failure(std::string("audio output lost, reopening: ") + lost.what());
        detail << "AUDIO_REOPEN reason=\"" << lost.what() << "\"\n";
        detail.flush();
        waiting_logged = true;
      }
      // Commands still work without a device, and the adapter is told we are alive.
      nexus::PipeCommand command;
      while (adapter->take(command)) apply(command);
      adapter->send("{\"type\":\"waitingForDevice\"}", true);
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
      playback.rejoin();
    }
  }
  net.stop();
  detail << "STOPPED CLEANLY submitted=" << submitted << " underruns=" << underruns << "\n";
  detail.flush();
  if (!detail) throw std::runtime_error("Unable to flush diagnostic log");
  adapter->flush();
  return 0;
}
}  // namespace

int main(int argc, char** argv) {
  try {
    // The first card's hardware, with format conversion but no shared mixer: the
    // "default" device mixes with a buffer too short to play without gaps.
    const auto a = nexus::parse_renderer_args(argc, argv, "plughw:0,0");
    if (a.help) {
      std::cerr << "nexus-live-alsa " << nexus::renderer_usage << " [--device plughw:0,0]\n"
                   "nexus-live-alsa --probe [--device plughw:0,0]\n";
      return 0;
    }
    if (a.probe) {
      AlsaOutput output(a.device);
      return 0;
    }
    std::signal(SIGINT, on_stop);
    std::signal(SIGTERM, on_stop);
    return a.persistent ? render_persistent(a) : render(a);
  } catch (const std::exception& e) {
    nexus::keep_failure(std::string("ERROR ") + e.what());
    std::cerr << "ERROR " << e.what() << "\n";
    if (adapter) {
      adapter->send(std::string("{\"type\":\"error\",\"message\":\"") + nexus::pipe_escape(e.what()) + "\"}");
      adapter->flush();
    }
    return 1;
  }
}
