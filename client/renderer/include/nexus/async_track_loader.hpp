// A persistent renderer's decoder owner. One long-lived worker creates and
// destroys all decoder subprocesses, away from the audio thread. A successful
// result loans a stable Track pointer; the audio thread must stop using it
// before calling release(id). The worker keeps it alive until then.
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include "nexus/continuous_song_renderer.hpp"

namespace nexus {
template<class Decoder> class AsyncTrackLoader {
 public:
  using Factory=std::function<std::unique_ptr<Decoder>(StreamingPcm&,const std::string&,bool)>;
  struct Track {
    StreamingPcm pcm;
    std::unique_ptr<Decoder> decoder;
    std::string source;
    uint64_t wanted=0,start=0,behind=0;
    bool retried=false,delivered=false;
    std::chrono::steady_clock::time_point deadline;
  };
  struct Result {uint64_t id=0;Track* track=nullptr;std::string error;};
  explicit AsyncTrackLoader(Factory make):make_(std::move(make)),worker_([this]{work();}){}
  AsyncTrackLoader(const AsyncTrackLoader&)=delete;
  AsyncTrackLoader& operator=(const AsyncTrackLoader&)=delete;
  ~AsyncTrackLoader(){
    {std::lock_guard<std::mutex> lock(mutex_);stopping_=true;}
    wake_.notify_one();worker_.join();
  }
  // IDs must be unique until released. Source and start position are validated
  // by the control protocol before reaching this worker.
  void load(uint64_t id,std::string source,int64_t position_ms,int64_t behind_ms=0,int64_t ahead_ms=0){
    enqueue({id,std::move(source),position_ms,false,behind_ms,ahead_ms});
  }
  // Call only after no audio callback or pending result can use this track.
  void release(uint64_t id){enqueue({id,{},0,true});}
  bool take(Result& result){
    std::unique_lock<std::mutex> lock(mutex_,std::try_to_lock);
    if(!lock||results_.empty())return false;
    result=std::move(results_.front());results_.pop_front();return true;
  }
 private:
  struct Request{uint64_t id;std::string source;int64_t position_ms;bool release;int64_t behind_ms=0,ahead_ms=0;};
  void enqueue(Request request){
    {std::lock_guard<std::mutex> lock(mutex_);requests_.push_back(std::move(request));}
    wake_.notify_one();
  }
  void send(Result result){std::lock_guard<std::mutex> lock(mutex_);results_.push_back(std::move(result));}
  void work(){
    for(;;){
      std::deque<Request> requests;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        wake_.wait_for(lock,std::chrono::milliseconds(25),[this]{return stopping_||!requests_.empty();});
        if(stopping_)break;
        requests.swap(requests_);
      }
      for(auto& request:requests){
        if(request.release){
          // Drop not-yet-consumed results before destroying their track.
          {std::lock_guard<std::mutex> lock(mutex_);
           for(auto it=results_.begin();it!=results_.end();)if(it->id==request.id)it=results_.erase(it);else ++it;}
          tracks_.erase(request.id);continue;
        }
        if(tracks_.count(request.id)){send({request.id,nullptr,"duplicate track id"});continue;}
        try{
          auto track=std::make_unique<Track>();track->source=std::move(request.source);
          track->start=static_cast<uint64_t>(request.position_ms)*48;track->wanted=track->start+48000;
          track->pcm.set_window(static_cast<uint64_t>(request.behind_ms)*48,static_cast<uint64_t>(request.ahead_ms)*48);
          track->behind=static_cast<uint64_t>(request.behind_ms)*48;track->pcm.set_playhead(track->start);
          track->deadline=std::chrono::steady_clock::now()+std::chrono::seconds(120);
          track->decoder=make_(track->pcm,track->source,true);
          if(!track->decoder)throw std::runtime_error("decoder did not start");
          tracks_.emplace(request.id,std::move(track));
        }catch(const std::exception& e){send({request.id,nullptr,e.what()});}
      }
      for(auto it=tracks_.begin();it!=tracks_.end();){
        auto& track=*it->second;
        if(track.delivered){++it;continue;}
        try{
          if(track.decoder->done()&&track.decoder->received_samples()==0&&!track.retried){
            track.decoder.reset();track.pcm.reset();track.retried=true;
            track.decoder=make_(track.pcm,track.source,false);
            if(!track.decoder)throw std::runtime_error("decoder retry did not start");
          }
          const auto count=track.decoder->received_samples();
          const bool done=track.decoder->done();
          if(count>=48000&&(count>=track.wanted||(done&&count>track.start))){
            track.delivered=true;send({it->first,&track,{}});++it;continue;
          }
          if(done||std::chrono::steady_clock::now()>=track.deadline){
            send({it->first,nullptr,"stream prebuffer failed"});it=tracks_.erase(it);continue;
          }
          ++it;
        }catch(const std::exception& e){send({it->first,nullptr,e.what()});it=tracks_.erase(it);}
      }
    }
    // Child process cleanup occurs on the worker that created them.
    tracks_.clear();
  }
  Factory make_;std::mutex mutex_;std::condition_variable wake_;
  std::deque<Request> requests_;std::deque<Result> results_;
  std::map<uint64_t,std::unique_ptr<Track>> tracks_;
  bool stopping_=false;std::thread worker_;
};
} // namespace nexus
