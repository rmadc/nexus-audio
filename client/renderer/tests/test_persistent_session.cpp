#include "nexus/persistent_session.hpp"
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <thread>
#include <vector>
#define CHECK(x) do {if(!(x)){std::cerr<<"FAILED "<<__LINE__<<": " #x "\n";std::exit(1);}}while(0)
struct Decoder {
 bool finished=true;uint64_t frames=48000*3;
 Decoder(nexus::StreamingPcm& pcm,const std::string& source,bool){
  std::vector<float> data(frames*2);
  for(size_t i=0;i<frames;++i){data[2*i]=source=="next"?0.2f:0.5f;data[2*i+1]=source=="next"?-0.4f:0.5f;}
  pcm.append(data.data(),data.size());
 }
 bool done()const{return finished;}uint64_t received_samples()const{return frames;}
};
struct Link {std::vector<std::string> messages;void send(const std::string& value){messages.push_back(value);}
 bool has(const std::string& text)const{for(const auto& item:messages)if(item.find(text)!=std::string::npos)return true;return false;}};
using Session=nexus::PersistentSession<Decoder,Link>;
static void ready(Session& s,Link& link,int id){
 const auto end=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 const auto needle="\"type\":\"trackReady\",\"trackId\":"+std::to_string(id);
 while(std::chrono::steady_clock::now()<end){s.pump(true);if(link.has(needle))return;std::this_thread::sleep_for(std::chrono::milliseconds(2));}
 CHECK(false);
}
static nexus::PipeCommand command(const char* line){auto c=nexus::parse_pipe_command(line);CHECK(c.type!=nexus::PipeCommand::Type::Invalid);return c;}
int main(){
 Link link;Session session([](auto& pcm,const auto& source,bool fast){return std::make_unique<Decoder>(pcm,source,fast);},link);
 std::vector<float> block(960,1.0f);std::ostringstream log;
 // A warm device receives silence before any track exists.
 session.render(block.data(),480,2,1e9,true,0,0,log);CHECK(block.front()==0&&block.back()==0);
 session.apply(command(R"({"id":1,"cmd":"load","trackId":1,"source":"current","positionMs":0})"),true);ready(session,link,1);
 session.apply(command(R"({"id":2,"cmd":"start","trackId":1,"homeNs":"1000000000","positionMs":0})"),true);
 session.set_gain(1);session.render(block.data(),480,2,1e9,true,0,0,log);
 session.render(block.data(),480,2,1.01e9,true,0,0,log);CHECK(std::abs(block[0]-0.5f)<1e-4);
 // The next song prepares while the first remains the active renderer.
 auto* const output=session.playback();
 session.apply(command(R"({"id":3,"cmd":"load","trackId":2,"source":"next","positionMs":0})"),true);ready(session,link,2);
 session.render(block.data(),480,2,1.02e9,true,0,0,log);CHECK(std::abs(block[0]-0.5f)<1e-4);
 session.apply(command(R"({"id":4,"cmd":"release","trackId":1})"),true);CHECK(link.has("cannot release current track"));
 session.apply(command(R"({"id":5,"cmd":"start","trackId":2,"homeNs":"1040000000","positionMs":0})"),true);
 CHECK(session.playback()==output && session.current_id()==2);
 session.apply(command(R"({"id":6,"cmd":"release","trackId":1})"),true);
 session.render(block.data(),480,2,1.04e9,true,0,0,log);
 session.render(block.data(),480,2,1.05e9,true,0,0,log);
 CHECK(std::abs(block[0]-0.2f)<1e-4 && std::abs(block[1]+0.4f)<1e-4);
 session.apply(command(R"({"id":7,"cmd":"hold"})"),true);
 session.render(block.data(),480,2,1.06e9,true,0,0,log);
 session.render(block.data(),480,2,1.07e9,true,0,0,log);CHECK(block.front()==0&&block.back()==0);
 session.apply(command(R"({"id":8,"cmd":"start","trackId":2,"homeNs":"1100000000","positionMs":0})"),false);
 CHECK(link.has("HOME clock not ready"));
 std::cout<<"persistent session tests passed\n";
}
