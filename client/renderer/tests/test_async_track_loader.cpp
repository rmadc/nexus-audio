#include "nexus/async_track_loader.hpp"
#include "nexus/store_source.hpp"
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <thread>
#include <vector>
#define CHECK(x) do { if(!(x)){std::cerr<<"FAILED "<<__LINE__<<": " #x "\n";std::exit(1);} } while(0)
struct Decoder {
 static std::atomic<int> alive,tries,mismatched_threads;
 const std::thread::id owner=std::this_thread::get_id();
 bool finished;uint64_t frames;
 Decoder(nexus::StreamingPcm& pcm,const std::string& source,bool fast):finished(source!="waiting"),frames(source=="bad"||source=="waiting"?0:48000){
  ++alive;++tries;if(source=="retry"&&fast)frames=0;
  if(frames){std::vector<float> data(frames*2,source=="next"?0.25f:0.5f);pcm.append(data.data(),data.size());}
 }
 ~Decoder(){if(owner!=std::this_thread::get_id())++mismatched_threads;--alive;}
 bool done()const{return finished;}
 uint64_t received_samples()const{return frames;}
};
std::atomic<int> Decoder::alive{0},Decoder::tries{0},Decoder::mismatched_threads{0};
using Loader=nexus::AsyncTrackLoader<Decoder>;
static bool result(Loader& loader,Loader::Result& out){
 const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 while(std::chrono::steady_clock::now()<until){if(loader.take(out))return true;std::this_thread::sleep_for(std::chrono::milliseconds(2));}return false;
}
static bool until(const std::function<bool()>& check){
 const auto end=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 while(std::chrono::steady_clock::now()<end){if(check())return true;std::this_thread::sleep_for(std::chrono::milliseconds(2));}return false;
}
int main(){
 {
  Loader loader([](auto& pcm,const auto& source,bool fast){return std::make_unique<Decoder>(pcm,source,fast);});
  loader.load(1,"current",0);Loader::Result current;CHECK(result(loader,current));
  CHECK(current.id==1&&current.track&&current.track->pcm.size()==48000);
  loader.load(2,"next",0);Loader::Result next;CHECK(result(loader,next));
  CHECK(next.id==2&&next.track&&next.track!=current.track);
  CHECK(current.track->pcm.size()==48000&&next.track->pcm.size()==48000);
  loader.release(1);CHECK(until([]{return Decoder::alive==1;}));
  CHECK(next.track->pcm.size()==48000);
  loader.load(3,"retry",0);Loader::Result retry;CHECK(result(loader,retry));CHECK(retry.id==3&&retry.track);
  loader.load(4,"bad",0);Loader::Result bad;CHECK(result(loader,bad));CHECK(bad.id==4&&!bad.track&&!bad.error.empty());
  loader.load(5,"waiting",0);CHECK(until([]{return Decoder::alive==3;}));loader.release(5);CHECK(until([]{return Decoder::alive==2;}));
  loader.release(2);loader.release(3);CHECK(until([]{return Decoder::alive==0;}));
 }
 CHECK(Decoder::mismatched_threads==0);
 {
  std::atomic<int> directAttempts{0},youtubeAttempts{0};
  Loader loader([&](auto& pcm,const auto& source,bool fast){
   const auto chosen=nexus::decoder_source(source,fast);
   if(chosen.rfind("store:",0)==0){++directAttempts;return std::make_unique<Decoder>(pcm,"bad",fast);}
   if(chosen=="abcdefghijk")++youtubeAttempts;
   return std::make_unique<Decoder>(pcm,chosen,fast);
  });
  loader.load(6,"store:http://127.0.0.1:32130/songs/abcdefghijk/audio",0);
  Loader::Result fallback;CHECK(result(loader,fallback));CHECK(fallback.track);
  CHECK(directAttempts==1&&youtubeAttempts==1);
 }
 std::cout<<"async track loader tests passed\n";
}
