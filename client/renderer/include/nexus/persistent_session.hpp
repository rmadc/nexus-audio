// Platform-independent state of one persistent output. The caller owns the
// device and clock and invokes commands/pump/render on its audio thread only.
#pragma once
#include <map>
#include <memory>
#include <set>
#include <string>
#include "nexus/async_track_loader.hpp"
#include "nexus/pipe_playback.hpp"
#include "nexus/pipe_protocol.hpp"

namespace nexus {
template<class Decoder,class Link> class PersistentSession {
 public:
  using Loader=AsyncTrackLoader<Decoder>;
  using Track=typename Loader::Track;
  PersistentSession(typename Loader::Factory factory,Link& link):loader_(std::move(factory)),link_(link){}
  // Replies acknowledge applied commands; the loader reports readiness later.
  void apply(const PipeCommand& command,bool clock_ready){
    using Type=PipeCommand::Type;
    switch(command.type){
     case Type::Load:
      if(!command.track_id||requested_.count(command.track_id)){reply(command,"duplicate track id");break;}
      requested_.insert(command.track_id);loader_.load(command.track_id,command.source,command.position_ms,command.behind_ms,command.ahead_ms);reply(command);break;
     case Type::Release:
      if(command.track_id==current_id_){reply(command,"cannot release current track");break;}
      requested_.erase(command.track_id);tracks_.erase(command.track_id);notified_.erase(command.track_id);
      loader_.release(command.track_id);reply(command);break;
     case Type::Start: {
      const auto found=tracks_.find(command.track_id);
      if(!clock_ready){reply(command,"HOME clock not ready");break;}
      if(!command.track_id||found==tracks_.end()||!notified_.count(command.track_id)){reply(command,"track not ready");break;}
      if(!playback_){
        auto song=std::make_unique<ContinuousSongRenderer>(found->second->pcm,command.home_ns,1.0);
        song->set_start_position(static_cast<double>(command.position_ms)*48.0);
        playback_=std::make_unique<PipePlayback>(found->second->pcm,std::move(song),1.0,command.home_ns,command.position_ms,1.0);
      }else if(current_id_!=command.track_id)playback_->replace_song(found->second->pcm,command.home_ns,command.position_ms);
      else playback_->apply(command);
      // A song loaded ahead of time holds less until it is the one playing.
      if(command.ahead_ms)found->second->pcm.set_window(found->second->behind,static_cast<uint64_t>(command.ahead_ms)*48);
      playback_->set_song_gain_db(command.gain_db);current_id_=command.track_id;reply(command);break;
     }
     case Type::Hold:
      if(playback_)playback_->apply(command);
      reply(command);break;
     default:reply(command,"unsupported persistent command");break;
    }
  }
  // Called even while idle or the output is unavailable, so loading completes
  // and stop/release commands remain responsive during device recovery.
  void pump(bool clock_ready){
    typename Loader::Result result;
    while(loader_.take(result)){
      if(!requested_.count(result.id)){if(result.track)loader_.release(result.id);continue;}
      if(!result.track){requested_.erase(result.id);link_.send("{\"type\":\"trackError\",\"trackId\":"+std::to_string(result.id)+",\"error\":\""+pipe_escape(result.error)+"\"}");}
      else tracks_[result.id]=result.track;
    }
    if(clock_ready)for(const auto& item:tracks_)if(notified_.insert(item.first).second)
      link_.send("{\"type\":\"trackReady\",\"trackId\":"+std::to_string(item.first)+"}");
  }
  void set_gain(double gain){if(playback_)playback_->set_gain(gain);}
  void set_balance(double balance){if(playback_)playback_->set_balance(balance);}
  void render(float* dst,size_t frames,unsigned channels,double home_ns,bool clock_ready,
              int64_t wake_ns,uint64_t queued,std::ostream& log){
    if(playback_)playback_->render(dst,frames,channels,home_ns,clock_ready,wake_ns,queued,log);
    else std::fill_n(dst,frames*channels,0.0f);
  }
  void rejoin(){if(playback_)playback_->rejoin();}
  PipePlayback* playback(){return playback_.get();}
  Track* current_track(){const auto it=tracks_.find(current_id_);return it==tracks_.end()?nullptr:it->second;}
  uint64_t current_id()const{return current_id_;}
 private:
  void reply(const PipeCommand& command,const std::string& error={}){link_.send(pipe_reply(command.id,error));}
  Loader loader_;Link& link_;std::map<uint64_t,Track*> tracks_;std::set<uint64_t> requested_,notified_;
  uint64_t current_id_=0;std::unique_ptr<PipePlayback> playback_;
};
} // namespace nexus
