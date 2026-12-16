#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>
#include <shared_mutex>
#include <mutex>
#include <sstream>
#include <string>

namespace nexus {
// The decoded audio of one song, addressed by frame from the song's start. With
// a window set it holds only what is near the playhead: the decoder waits while
// enough is decoded ahead, and what has fallen far enough behind is dropped.
// One-second blocks, so nothing is ever copied or moved while the audio waits.
class StreamingPcm {
 public:
  static constexpr size_t block_frames=48000,block_samples=block_frames*2;
  // Forgets the audio and keeps the window and the playhead.
  void reset(){std::unique_lock<std::shared_mutex> lock(mutex_);blocks_.clear();samples_=0;base_=0;finished_=false;}
  // Frames kept behind the playhead and decoded ahead of it. Ahead 0: no window,
  // the whole song is kept.
  void set_window(uint64_t behind,uint64_t ahead){behind_=behind;ahead_=ahead;}
  void set_playhead(uint64_t frame){playhead_=frame;}
  // Where a decoder for this buffer starts. Call before the first append.
  uint64_t begin(){
    const uint64_t at=playhead_,behind=behind_;
    const uint64_t first=ahead_&&at>behind?at-behind:0;
    std::unique_lock<std::shared_mutex> lock(mutex_);base_=first;return first;
  }
  // The first frame still held.
  uint64_t base() const {std::shared_lock<std::shared_mutex> lock(mutex_);return base_;}
  // Asked by the decoder before it reads more. Drops what is behind the window.
  bool wants_more(){
    const uint64_t ahead=ahead_;
    if(!ahead)return true;
    const uint64_t at=playhead_,behind=behind_;
    std::deque<std::vector<float>> dropped;  // freed after the lock
    std::unique_lock<std::shared_mutex> lock(mutex_);
    while(blocks_.size()>1&&base_+block_frames+behind<=at){
      dropped.push_back(std::move(blocks_.front()));blocks_.pop_front();
      base_+=block_frames;samples_-=block_samples;
    }
    return base_+samples_/2<at+ahead;
  }
  void append(const float* input,size_t count){
    std::unique_lock<std::shared_mutex> lock(mutex_);
    while(count){
      if(blocks_.empty()||blocks_.back().size()==block_samples){blocks_.emplace_back();blocks_.back().reserve(block_samples);}
      auto& block=blocks_.back();
      const size_t part=std::min(count,block_samples-block.size());
      block.insert(block.end(),input,input+part);
      input+=part;count-=part;samples_+=part;
    }
  }
  // Drops half a frame left by a source that broke off, before another resumes.
  void drop_partial_frame(){
    std::unique_lock<std::shared_mutex> lock(mutex_);
    if(samples_%2){blocks_.back().pop_back();--samples_;}
  }
  // The frame after the last complete one decoded.
  size_t size() const {std::shared_lock<std::shared_mutex> lock(mutex_);return static_cast<size_t>(base_)+samples_/2;}
  void finish(){std::unique_lock<std::shared_mutex> lock(mutex_);finished_=true;}
  bool finished() const {std::shared_lock<std::shared_mutex> lock(mutex_);return finished_;}
 private:
  friend class ContinuousSongRenderer;
  // With the lock held, for a frame from base_ up to size().
  float sample(size_t frame,size_t channel) const {
    const size_t at=frame-static_cast<size_t>(base_);
    return blocks_[at/block_frames][(at%block_frames)*2+channel];
  }
  mutable std::shared_mutex mutex_;
  std::deque<std::vector<float>> blocks_;
  size_t samples_=0;
  uint64_t base_=0;
  std::atomic<uint64_t> behind_{0},ahead_{0},playhead_{0};
  bool finished_=false;
};

class ContinuousSongRenderer {
 public:
  struct Stats {
    double position_frames=0, phase_error_ms=0, correction_ppm=0;
    // The error as measured, before the gate jumps the cursor: for the last
    // block, and the largest (signed) since reset_peak().
    double block_error_ms=0, peak_error_ms=0;
    uint64_t corrections=0, gate_mutes=0;
    bool started=false, muted=false;
    const char* mute_reason="";
  };
  // Sample 0 is heard at `start_home_ns` on the HOME clock.
  ContinuousSongRenderer(StreamingPcm& stream,int64_t start_home_ns,double gain)
      : stream_(stream),start_ns_(static_cast<long double>(start_home_ns)),gain_(gain){}

  // Starts partway through the song: sample `frames` is heard at the HOME start
  // time given to the constructor. Call before the first render.
  void set_start_position(double frames) {
    if(stats_.started||!std::isfinite(frames)||frames<=0)return;
    offset_=frames;
    start_ns_-=static_cast<long double>(frames)*1000000000.L/48000.L;
  }

  // Moves the whole schedule, as when the speaker's delay changes while it
  // plays. The gate then treats the difference like any other error: a large one
  // fades out, jumps and fades back in; a small one is corrected gently.
  void retime(int64_t start_home_ns) {
    start_ns_=static_cast<long double>(start_home_ns)-offset_*1000000000.L/48000.L;
  }

  void render(float* dst,size_t frames,unsigned channels,double home_ns,bool clock_valid) {
    if(!dst||!channels)return;
    const bool valid=clock_valid&&std::isfinite(home_ns)&&home_ns>=0;
    const long double target=valid?(static_cast<long double>(home_ns)-start_ns_)*48000.L/1000000000.L:0.L;
    if(!stats_.started){
      if(!valid){silence(dst,frames,channels);return;}
      if(target+static_cast<long double>(frames)<=offset_){silence(dst,frames,channels);return;}
      // Negative initial position represents precisely the silent frames before
      // the shared HOME grid crossing, including a crossing within this buffer.
      position_=target;
      stats_.started=true;
    }
    // In sync or silent. Past the limit the output fades out, the cursor jumps
    // to the right place while silent, and it fades in once the error has stayed
    // small. A late join starts at the right place too, so it never catches up
    // audibly.
    stats_.block_error_ms=valid?static_cast<double>((target-position_)/48.L):0;
    if(std::abs(stats_.block_error_ms)>std::abs(stats_.peak_error_ms))stats_.peak_error_ms=stats_.block_error_ms;
    if(valid){
      lost_frames_=0;
      // One noisy timing reading is not drift: the error must last.
      if(std::abs(target-position_)>gate_limit_frames){if(++over_blocks_>=gate_confirm_blocks)close_gate("error");}
      else over_blocks_=0;
      if(hold_frames_>0&&envelope_<1e-6L&&std::abs(target-position_)>48.L){position_=target;correction_=0;}
    }else{
      lost_frames_+=frames;
      if(lost_frames_>clock_loss_limit_frames)close_gate("clock");
    }
    if(!valid){
      // Keep the output running through transient network clock loss.
      // Decay rate correction gently; do NOT mute or freeze the audio cursor.
      correction_*=.95L;
      stats_.phase_error_ms=0;
    }else{
      const long double error=target-position_;
      stats_.phase_error_ms=static_cast<double>(error/48.L);
      // Small phase errors use the gentle 1000 ppm tracking loop.
      // Errors exceeding 10 ms can recover with bounded 2% resampling.
      // Never seek, drop or repeat entire PCM blocks.
      const bool large=std::abs(error)>480.L;
      const long double cap=large?.02L:.001L;
      const long double desired=std::clamp(error/24000.L,-cap,cap);
      const long double slew=large?.0005L:.00025L;
      correction_=std::clamp(desired,correction_-slew,correction_+slew);
      correction_=std::clamp(correction_,-.02L,.02L);
    }
    stats_.correction_ppm=static_cast<double>(correction_*1'000'000.L);
    if(std::abs(correction_)>1e-9L)++stats_.corrections;
    const long double step=1.L+correction_;
    // One shared lock per WASAPI block, not per sample. The decoder only
    // contends while appending, never does network I/O under this lock.
    const std::shared_lock<std::shared_mutex> stream_lock(stream_.mutex_);
    const size_t first_frame=static_cast<size_t>(stream_.base_);
    const size_t available_frames=first_frame+stream_.samples_/2;
    if(position_>0)stream_.playhead_=static_cast<uint64_t>(std::max(position_,offset_));
    for(size_t i=0;i<frames;++i){
      float left=0, right=0;
      envelope_=std::clamp(envelope_+(hold_frames_>0?-1.L:1.L)/480.L,0.L,1.L);
      if(position_>=offset_ && position_>=static_cast<long double>(first_frame) && position_<static_cast<long double>(available_frames)){
        const size_t index=static_cast<size_t>(position_);
        const size_t next=std::min(index+1,available_frames-1);
        const long double frac=position_-static_cast<long double>(index);
        const long double fade=std::clamp((position_-offset_)/480.L,0.L,1.L);
        const auto channel=[&](size_t ch){
          float a=stream_.sample(index,ch),b=stream_.sample(next,ch);
          if(!std::isfinite(a))a=0;
          if(!std::isfinite(b))b=a;
          return static_cast<float>((a+(b-a)*frac)*gain_*fade*envelope_);
        };
        left=channel(0);right=channel(1);
      }
      if(channels==1)dst[i]=(left+right)*0.5f;
      else {
        dst[i*channels]=left;dst[i*channels+1]=right;
        for(unsigned c=2;c<channels;++c)dst[i*channels+c]=0;
      }
      position_+=step;
    }
    stats_.position_frames=static_cast<double>(position_);
    // The mute lasts until the clock is usable and the error is small again.
    if(hold_frames_>0&&valid&&std::abs(target-(position_-static_cast<long double>(frames)))<=gate_limit_frames)
      hold_frames_=hold_frames_>frames?hold_frames_-frames:0;
    stats_.muted=hold_frames_>0;
    if(!stats_.muted)stats_.mute_reason="";
  }
  Stats stats()const{return stats_;}
  void reset_peak(){stats_.peak_error_ms=0;}
  static constexpr long double gate_limit_frames=240.L;   // 5 ms
  static constexpr size_t gate_hold_frames=9600;           // 200 ms in sync before unmuting
  static constexpr int gate_confirm_blocks=3;              // about 30 ms over the limit before muting
  static constexpr size_t clock_loss_limit_frames=96000;   // 2 s without a usable clock
 private:
  void close_gate(const char* reason){if(hold_frames_==0){++stats_.gate_mutes;stats_.mute_reason=reason;}hold_frames_=gate_hold_frames;}
  size_t hold_frames_=0,lost_frames_=0;
  int over_blocks_=0;
  long double envelope_=1;
  static void silence(float* dst,size_t frames,unsigned channels){std::fill_n(dst,frames*channels,0.0f);}
  StreamingPcm& stream_;
  long double start_ns_,position_=0,correction_=0,offset_=0;
  double gain_;
  Stats stats_{};
};
}
