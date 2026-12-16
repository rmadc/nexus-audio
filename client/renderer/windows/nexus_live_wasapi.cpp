// The Windows renderer: plays one song through WASAPI, in step with the HOME
// clock. It runs only under the adapter (--pipe). What it does with the song is
// shared with the Linux renderer; this file runs the WASAPI stream and says when
// each block will be heard.
#include "wasapi_output.hpp"
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include "nexus/stamped_log.hpp"
#include "nexus/failure_log.hpp"
#include "nexus/live_clock.hpp"
#include "nexus/pipe_playback.hpp"
#include "nexus/persistent_session.hpp"
#include "nexus/renderer_args.hpp"
#include "nexus/stream_start.hpp"
#include "nexus/store_source.hpp"
#include "pipe_io.hpp"
#include "incident_diagnostics.hpp"
#include "queue_estimate.hpp"
#include "stream_decoder.hpp"

namespace {
std::atomic<bool> run{true};
void on_stop(int) { run = false; }

std::string hostname() {
  char name[MAX_COMPUTERNAME_LENGTH + 1]{};
  DWORD size = sizeof(name);
  return GetComputerNameA(name, &size) ? std::string(name, size) : "UNKNOWN";
}

// CPU time is coarse and excludes waits and preemption. -1 means unavailable.
double thread_cpu_ms() {
  FILETIME created{}, exited{}, kernel{}, user{};
  if (!GetThreadTimes(GetCurrentThread(), &created, &exited, &kernel, &user)) return -1;
  const auto ticks=[](const FILETIME& t) { return (static_cast<uint64_t>(t.dwHighDateTime)<<32) | t.dwLowDateTime; };
  return static_cast<double>(ticks(kernel)+ticks(user))/10000.0;
}

// Set once the pipe exists, so a fatal error also reaches the adapter.
PipeLink* adapter = nullptr;

// Experimental persistent path: one device and clock for multiple tracks.
// Track decoding and process cleanup are owned by the loader worker.
int render_persistent(const nexus::RendererArgs& a) {
  adapter = new PipeLink(run);
  ComInit com;
  nexus::use_failure_log_beside(a.log);
  nexus::StampedLog detail(a.log);
  if(!detail)throw std::runtime_error("Cannot open diagnostic log: "+a.log);
  detail.exceptions(std::ios::badbit);
  detail << "NEXUS PERSISTENT WASAPI machine=" << hostname() << "\n";
  nexus::LiveHomeClock net(a.host,a.port);net.start();
  using Session=nexus::PersistentSession<StreamDecoder,PipeLink>;
  Session session([&](nexus::StreamingPcm& pcm,const std::string& source,bool visionos){
    return std::make_unique<StreamDecoder>(pcm,nexus::decoder_source(source,visionos),visionos,nexus::failure_log);
  },*adapter);
  const AudioPriority priority;
  nexus::AudioIncidentWriter incidents(a.log);nexus::AudioIncidentHistory history;
  const Devices devices;bool waiting_logged=false;uint64_t submitted_before=0,timeouts=0,seen_mutes=0;
  const auto elapsed_ms=[](const auto& from,const auto& to){return std::chrono::duration<double,std::milli>(to-from).count();};
  detail << "PRIORITY inheritedClass=" << priority.inherited << " raised=" << priority.raised
         << " mmcss=" << (priority.mmcss!=nullptr) << " mmcssError=" << priority.mmcss_error << "\n";
  detail << "INCIDENT_WRITER active=" << incidents.active() << "\n";
  const auto commands=[&](bool valid){
    nexus::PipeCommand command;
    while(adapter->take(command))session.apply(command,valid);
    session.pump(valid);
  };
  while(run){
    uint64_t submitted=0;
    try{
      WasapiOutput output(devices);QueueEstimate estimate(output.clock(),output.rate);
      submitted=output.buffer;
      detail << "STREAM device=\"" << output.name << "\" rate=" << output.rate << " channels=" << output.channels
             << " bufferFrames=" << output.buffer << "\n";detail.flush();
      output.start();waiting_logged=false;adapter->send("{\"type\":\"deviceReady\"}");
      int silent_waits=0;auto next_log=std::chrono::steady_clock::now();bool default_changed=false;
      while(run && !default_changed){
        nexus::AudioLoopTiming timing;const auto loop_start=std::chrono::steady_clock::now();
        timing.wait_ok=output.wait();auto mark=std::chrono::steady_clock::now();timing.wait_ms=elapsed_ms(loop_start,mark);
        if(!timing.wait_ok){timing.total_ms=timing.wait_ms;history.push(timing);++timeouts;
          if(++silent_waits>=8)throw AudioError(AUDCLNT_E_DEVICE_INVALIDATED,"WASAPI callback stalled >=2 s");
          commands(nexus::usable(net.snapshot(),nexus::steady_ns()));continue;}
        silent_waits=0;const UINT32 padding=output.padding(),fill=output.buffer-padding;
        auto next=std::chrono::steady_clock::now();timing.padding_ms=elapsed_ms(mark,next);mark=next;
        timing.queued_frames=padding;timing.filled_frames=fill;
        estimate.observe(submitted,padding);const int64_t now=nexus::steady_ns();
        next=std::chrono::steady_clock::now();timing.estimate_ms=elapsed_ms(mark,next);mark=next;
        const auto snap=net.snapshot();const bool valid=nexus::usable(snap,now);
        const auto queue=estimate.decide(submitted,padding,valid);
        next=std::chrono::steady_clock::now();timing.clock_ms=elapsed_ms(mark,next);mark=next;timing.clock_ok=valid;
        commands(valid);session.set_gain(adapter->gain());session.set_balance(adapter->balance());
        next=std::chrono::steady_clock::now();timing.command_ms=elapsed_ms(mark,next);mark=next;
        if(fill){
          float* const block=output.lock(fill);
          next=std::chrono::steady_clock::now();timing.acquire_ms=elapsed_ms(mark,next);mark=next;
          const double local=static_cast<double>(now)+queue.active_queue_frames*1e9/output.rate;
          const double home=valid?snap.map.to_home_ns(static_cast<int64_t>(local)):0.0;
          session.render(block,fill,output.channels,home,valid,now,padding,detail);
          next=std::chrono::steady_clock::now();timing.render_ms=elapsed_ms(mark,next);mark=next;
          const auto* playback=session.playback();
          output.unlock(fill,!playback||!(valid||playback->stats().started));
          next=std::chrono::steady_clock::now();timing.release_ms=elapsed_ms(mark,next);mark=next;submitted+=fill;
        }
        if(std::chrono::steady_clock::now()>=next_log){
          const double cpu_start=thread_cpu_ms();
          if(auto* playback=session.playback()){
            auto* track=session.current_track();
            if(track){
              const auto stats=playback->stats();const auto timeline=estimate.timeline();
              detail << std::fixed << std::setprecision(3) << "TELEMETRY submitted=" << submitted << " padding=" << padding
                     << " queueFrames=" << queue.active_queue_frames << " queueSource=" << queue.reason
                     << " timelineJitterRmsFrames=" << timeline.jitter_rms_frames << " timelineOutliers=" << timeline.outliers
                     << " timelineRecalibrations=" << timeline.recalibrations << " eventTimeouts=" << timeouts
                     << " clockReady=" << valid << " accepted=" << snap.accepted << " rejected=" << snap.rejected
                     << " clockLastStatus=" << nexus::clock_reply_status_name(snap.last_status)
                     << " clockMaxFailureStreak=" << snap.longest_failure_streak
                     << " estimatedUncertaintyMs=" << (valid?snap.map.uncertainty_ns/1e6:-1)
                     << " songPhaseErrorMs=" << stats.phase_error_ms << " songPeakErrorMs=" << stats.peak_error_ms
                     << " gateMutes=" << stats.gate_mutes << " incidentWriteFailures=" << incidents.failures()
                     << " incidentDroppedPending=" << incidents.pending_drops() << "\n";
              next=std::chrono::steady_clock::now();timing.log_format_ms=elapsed_ms(mark,next);mark=next;
              detail.flush();next=std::chrono::steady_clock::now();timing.log_flush_ms=elapsed_ms(mark,next);mark=next;
              adapter->send(playback->telemetry(submitted_before+submitted,valid,track->decoder->received_samples(),
                track->decoder->done(),track->decoder->yt_exit(),track->decoder->ff_exit(),session.current_id(),track->decoder->duration_ms()),true);
              next=std::chrono::steady_clock::now();timing.telemetry_ms=elapsed_ms(mark,next);mark=next;
            }
          }
          const double cpu_end=thread_cpu_ms();if(cpu_start>=0 && cpu_end>=cpu_start)timing.log_cpu_ms=cpu_end-cpu_start;
          timing.log_ms=timing.log_format_ms+timing.log_flush_ms+timing.telemetry_ms;
          const auto current=devices.default_id();default_changed=!current.empty()&&current!=output.id;
          next=std::chrono::steady_clock::now();timing.device_ms=elapsed_ms(mark,next);mark=next;
          next_log=std::chrono::steady_clock::now()+std::chrono::seconds(1);
        }
        const auto loop_end=std::chrono::steady_clock::now();timing.total_ms=elapsed_ms(loop_start,loop_end);
        if(auto* playback=session.playback()){
          timing.phase_error_ms=playback->stats().block_error_ms;history.push(timing);
          const auto count=playback->stats().gate_mutes;
          if(count<seen_mutes)seen_mutes=0;
          if(count>seen_mutes){seen_mutes=count;const auto unix_ms=std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();incidents.submit(history.snapshot(count,playback->home_ns(),unix_ms));}
        }
      }
      if(!default_changed){output.stop();submitted_before+=submitted;break;}
      detail << "AUDIO_REOPEN reason=default-device-changed\n";detail.flush();
    }catch(const AudioError& lost){
      if(!device_lost(lost.hr))throw;
      if(!waiting_logged){nexus::keep_failure(std::string("audio output lost, reopening: ")+lost.what());
        detail << "AUDIO_REOPEN reason=\"" << lost.what() << "\"\n";detail.flush();waiting_logged=true;}
      commands(nexus::usable(net.snapshot(),nexus::steady_ns()));adapter->send("{\"type\":\"waitingForDevice\"}",true);
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }
    submitted_before+=submitted;session.rejoin();
  }
  net.stop();detail << "STOPPED CLEANLY submitted=" << submitted_before << " eventTimeouts=" << timeouts << "\n";detail.flush();adapter->flush();return 0;
}

int render(const nexus::RendererArgs& a) {
  adapter = new PipeLink(run);
  const auto machine = hostname();
  ComInit com;
  nexus::use_failure_log_beside(a.log);
  nexus::keep_failure("loading track=" + a.stream_track);
  nexus::StampedLog detail(a.log);
  if (!detail) throw std::runtime_error("Cannot open diagnostic log: " + a.log);
  detail.exceptions(std::ios::badbit);
  detail << "NEXUS LIVE WASAPI machine=" << machine << " host=" << a.host << ":" << a.port << "\n";

  // Network work is on a separate thread; the render loop only copies a snapshot.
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

  // The writer is a separate thread; only this audio thread joins MMCSS.
  nexus::AudioIncidentWriter incidents(a.log);
  nexus::AudioIncidentHistory history;
  uint64_t seen_mutes=0;
  const auto elapsed_ms=[](const auto& from,const auto& to){
    return std::chrono::duration<double,std::milli>(to-from).count();
  };
  const AudioPriority priority;
  detail << "PRIORITY inheritedClass=" << priority.inherited << " raised=" << priority.raised
         << " mmcss=" << (priority.mmcss != nullptr) << " mmcssError=" << priority.mmcss_error << "\n";
  detail << "INCIDENT_WRITER active=" << incidents.active() << "\n";

  // The output stream is opened only now, so a renderer that waits for its start
  // holds no device. When it is lost or the default changes, a new one is opened
  // and playback rejoins at the right place in the song.
  const Devices devices;
  const auto begin = std::chrono::steady_clock::now();
  const auto in_time = [&] { return run && std::chrono::steady_clock::now() - begin < std::chrono::seconds(a.seconds); };
  uint64_t submitted_before = 0, timeouts = 0;
  bool start_replied = false, waiting_logged = false;
  const auto apply = [&](const nexus::PipeCommand& command) {
    playback.apply(command);
    adapter->send(nexus::pipe_reply(command.id));
  };
  const auto reply_to_start = [&] {
    if (!start_replied) adapter->send(nexus::pipe_reply(started.start_id));
    start_replied = true;
  };
  while (in_time()) {
    uint64_t submitted = 0;
    try {
      WasapiOutput output(devices);
      QueueEstimate estimate(output.clock(), output.rate);
      submitted = output.buffer;
      detail << "STREAM device=\"" << output.name << "\" rate=" << output.rate << " channels=" << output.channels
             << " bufferFrames=" << output.buffer << "\n";
      detail.flush();
      output.start();
      waiting_logged = false;
      reply_to_start();
      int silent_waits = 0;
      auto next_log = std::chrono::steady_clock::now();
      bool default_changed = false;
      while (in_time() && !default_changed) {
        nexus::AudioLoopTiming timing;
        const auto loop_start=std::chrono::steady_clock::now();
        timing.wait_ok=output.wait();
        auto mark=std::chrono::steady_clock::now();
        timing.wait_ms=elapsed_ms(loop_start,mark);
        if (!timing.wait_ok) {
          timing.total_ms=timing.wait_ms;history.push(timing);
          ++timeouts;
          if (++silent_waits >= 8)
            throw AudioError(AUDCLNT_E_DEVICE_INVALIDATED, "WASAPI callback stalled >=2 s");
          continue;
        }
        silent_waits = 0;
        const UINT32 padding = output.padding();
        const UINT32 fill = output.buffer - padding;
        auto next=std::chrono::steady_clock::now();timing.padding_ms=elapsed_ms(mark,next);mark=next;
        timing.queued_frames=padding;timing.filled_frames=fill;
        const uint64_t submitted_at_padding = submitted;
        estimate.observe(submitted_at_padding, padding);
        const int64_t now = nexus::steady_ns();
        next=std::chrono::steady_clock::now();timing.estimate_ms=elapsed_ms(mark,next);mark=next;
        const auto snap = net.snapshot();
        const bool valid = nexus::usable(snap, now);
        const auto queue = estimate.decide(submitted_at_padding, padding, valid);
        next=std::chrono::steady_clock::now();timing.clock_ms=elapsed_ms(mark,next);mark=next;timing.clock_ok=valid;
        if (fill) {
          float* const block = output.lock(fill);
          next=std::chrono::steady_clock::now();timing.acquire_ms=elapsed_ms(mark,next);mark=next;
          playback.set_gain(adapter->gain());playback.set_balance(adapter->balance());
          nexus::PipeCommand command;
          if (adapter->take(command)) apply(command);
          // The frames already queued are heard first.
          const double first_local = static_cast<double>(now) + queue.active_queue_frames * 1e9 / output.rate;
          const double first_home = valid ? snap.map.to_home_ns(static_cast<int64_t>(first_local)) : 0.0;
          next=std::chrono::steady_clock::now();timing.command_ms=elapsed_ms(mark,next);mark=next;
          playback.render(block, fill, output.channels, first_home, valid, now, padding, detail);
          next=std::chrono::steady_clock::now();timing.render_ms=elapsed_ms(mark,next);mark=next;
          output.unlock(fill, !(valid || playback.stats().started));
          next=std::chrono::steady_clock::now();timing.release_ms=elapsed_ms(mark,next);mark=next;
          submitted += fill;
        }
        if (std::chrono::steady_clock::now() >= next_log) {
          const double cpu_start=thread_cpu_ms();
          const auto s = playback.stats();
          const auto timeline = estimate.timeline();
          detail << std::fixed << std::setprecision(3) << "TELEMETRY submitted=" << submitted << " padding=" << padding
                 << " queueFrames=" << queue.active_queue_frames << " queueSource=" << queue.reason
                 << " timelineJitterRmsFrames=" << timeline.jitter_rms_frames << " timelineOutliers=" << timeline.outliers
                 << " timelineRecalibrations=" << timeline.recalibrations << " eventTimeouts=" << timeouts
                 << " clockReady=" << valid << " accepted=" << snap.accepted << " rejected=" << snap.rejected
                 << " clockLastStatus=" << nexus::clock_reply_status_name(snap.last_status)
                 << " clockMaxFailureStreak=" << snap.longest_failure_streak
                 << " estimatedUncertaintyMs=" << (valid ? snap.map.uncertainty_ns / 1e6 : -1)
                 << " songPhaseErrorMs=" << s.phase_error_ms << " songPeakErrorMs=" << s.peak_error_ms
                 << " gateMutes=" << s.gate_mutes << " incidentWriteFailures=" << incidents.failures()
                 << " incidentDroppedPending=" << incidents.pending_drops() << "\n";
          next=std::chrono::steady_clock::now();timing.log_format_ms=elapsed_ms(mark,next);mark=next;
          detail.flush();
          next=std::chrono::steady_clock::now();timing.log_flush_ms=elapsed_ms(mark,next);mark=next;
          adapter->send(playback.telemetry(submitted_before + submitted, valid, decoder->received_samples(),
                                           decoder->done(), decoder->yt_exit(), decoder->ff_exit()), true);
          next=std::chrono::steady_clock::now();timing.telemetry_ms=elapsed_ms(mark,next);mark=next;
          const double cpu_end=thread_cpu_ms();
          if(cpu_start>=0 && cpu_end>=cpu_start) timing.log_cpu_ms=cpu_end-cpu_start;
          timing.log_ms=timing.log_format_ms+timing.log_flush_ms+timing.telemetry_ms;
          // Headphones or remote desktop can change the default device while the
          // old one still works. Playback follows the default.
          const auto current = devices.default_id();
          next=std::chrono::steady_clock::now();timing.device_ms=elapsed_ms(mark,next);mark=next;
          default_changed = !current.empty() && current != output.id;
          next_log = std::chrono::steady_clock::now() + std::chrono::seconds(1);
        }
        const auto loop_end=std::chrono::steady_clock::now();
        timing.total_ms=elapsed_ms(loop_start,loop_end);
        timing.phase_error_ms=playback.stats().block_error_ms;history.push(timing);
        const auto start=playback.home_ns();
        const auto mute_count=playback.stats().gate_mutes;
        // A new cursor resets the counter; a delay retime changes start but
        // keeps the counter and must not duplicate an earlier incident.
        if(mute_count<seen_mutes)seen_mutes=0;
        if(mute_count>seen_mutes){
          seen_mutes=mute_count;
          const auto unix_ms=std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
          incidents.submit(history.snapshot(mute_count,start,unix_ms));
        }
      }
      if (!default_changed) {
        output.stop();
        submitted_before += submitted;
        break;
      }
      detail << "AUDIO_REOPEN reason=default-device-changed\n";
      detail.flush();
    } catch (const AudioError& lost) {
      if (!device_lost(lost.hr)) throw;
      if (!waiting_logged) {
        nexus::keep_failure(std::string("audio output lost, reopening: ") + lost.what());
        detail << "AUDIO_REOPEN reason=\"" << lost.what() << "\"\n";
        detail.flush();
        waiting_logged = true;
      }
      // Commands still work without a device, and the adapter is told we are alive.
      reply_to_start();
      nexus::PipeCommand command;
      while (adapter->take(command)) apply(command);
      adapter->send("{\"type\":\"waitingForDevice\"}", true);
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }
    submitted_before += submitted;
    playback.rejoin();
  }
  net.stop();
  detail << "STOPPED CLEANLY submitted=" << submitted_before << " eventTimeouts=" << timeouts << "\n";
  detail.flush();
  if (!detail) throw std::runtime_error("Unable to flush diagnostic log");
  adapter->flush();
  return 0;
}
}  // namespace

int main(int argc, char** argv) {
  try {
    const auto a = nexus::parse_renderer_args(argc, argv);
    if (a.help) {
      std::cerr << "nexus-live-wasapi " << nexus::renderer_usage << "\nnexus-live-wasapi --probe\n";
      return 0;
    }
    if (a.probe) {
      ComInit com;
      probe_default_output(Devices());
      return 0;
    }
    std::signal(SIGINT, on_stop);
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
