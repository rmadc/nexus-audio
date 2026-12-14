#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/live_clock.hpp"
#include <cassert>
#include <chrono>
#include <iostream>
#include <thread>
#include <atomic>
#include <string>
#include <sstream>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>
#endif
int main(){
#ifdef _WIN32
 WSADATA ws{};NEXUS_CHECK(WSAStartup(MAKEWORD(2,2),&ws)==0);
#endif
 auto server=socket(AF_INET,SOCK_DGRAM,0);
 sockaddr_in bind_to{};bind_to.sin_family=AF_INET;bind_to.sin_addr.s_addr=htonl(INADDR_LOOPBACK);bind_to.sin_port=0;
 NEXUS_CHECK(bind(server,reinterpret_cast<sockaddr*>(&bind_to),sizeof(bind_to))==0);
#ifdef _WIN32
 int slen=sizeof(bind_to);
#else
 socklen_t slen=sizeof(bind_to);
#endif
 NEXUS_CHECK(getsockname(server,reinterpret_cast<sockaddr*>(&bind_to),&slen)==0);
 std::atomic<bool> done{false};
 std::thread worker([&]{
  std::string prior;
  while(!done.load()){
   fd_set fds;FD_ZERO(&fds);FD_SET(server,&fds);timeval tv{0,100000};
#ifdef _WIN32
   int ready=select(0,&fds,nullptr,nullptr,&tv);
#else
   int ready=select(server+1,&fds,nullptr,nullptr,&tv);
#endif
   if(ready<=0)continue;
   sockaddr_in peer{};
#ifdef _WIN32
   int peerlen=sizeof(peer);
#else
   socklen_t peerlen=sizeof(peer);
#endif
   char buf[256];int n=recvfrom(server,buf,sizeof(buf),0,reinterpret_cast<sockaddr*>(&peer),&peerlen);
   if(n<=0)continue;
   std::istringstream in(std::string(buf,n));std::string magic;uint64_t id{};int64_t t1{};
   if(!(in>>magic>>id>>t1)||magic!="NCLK1")continue;
   // On each transaction inject a reply from the PREVIOUS request first.
   if(!prior.empty())sendto(server,prior.data(),static_cast<int>(prior.size()),0,reinterpret_cast<sockaddr*>(&peer),peerlen);
   const int64_t now=nexus::steady_ns();
   std::string current="NCLK1 "+std::to_string(id)+" "+std::to_string(t1)+" "+std::to_string(now)+" "+std::to_string(now+1000);
   std::this_thread::sleep_for(std::chrono::milliseconds(2));
   sendto(server,current.data(),static_cast<int>(current.size()),0,reinterpret_cast<sockaddr*>(&peer),peerlen);
   prior=current;
  }
 });
 {
  // Default 200 ms steady cadence must not make cold startup wait 1.8 s.
  nexus::LiveHomeClock clock("127.0.0.1",ntohs(bind_to.sin_port));
  const auto started=std::chrono::steady_clock::now();clock.start();
  while(!clock.snapshot().ready&&std::chrono::steady_clock::now()-started<std::chrono::milliseconds(1400))
   std::this_thread::sleep_for(std::chrono::milliseconds(5));
  const auto snap=clock.snapshot();clock.stop();
  NEXUS_CHECK(snap.ready&&snap.accepted>=10);
  NEXUS_CHECK(snap.map.rate_ppm==0);
 }
 {
  nexus::LiveHomeClock clock("127.0.0.1",ntohs(bind_to.sin_port),30,300);
  clock.start();std::this_thread::sleep_for(std::chrono::milliseconds(850));clock.stop();
  auto snap=clock.snapshot();
  NEXUS_CHECK(snap.accepted>=10);
  NEXUS_CHECK(snap.recovered_after_late>=5);
  NEXUS_CHECK(snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::LateReply)]>=5);
  NEXUS_CHECK(snap.rejected==0);
  NEXUS_CHECK(snap.ready);
 }
 done=true;worker.join();
#ifdef _WIN32
 closesocket(server);WSACleanup();
#else
 close(server);
#endif
 std::cout<<"Late-reply recovery loopback OK\n";
}
