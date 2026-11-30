#include "nexus/live_clock.hpp"
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>
#endif
#define CHECK(x) do {if(!(x)){std::cerr<<"FAIL "<<__LINE__<<": "<<#x<<"\n";std::exit(1);}}while(0)
int main(){
#ifdef _WIN32
 WSADATA ws{};CHECK(WSAStartup(MAKEWORD(2,2),&ws)==0);
#endif
 auto sock=socket(AF_INET,SOCK_DGRAM,0);
#ifdef _WIN32
 CHECK(sock!=INVALID_SOCKET);
#else
 CHECK(sock>=0);
#endif
 sockaddr_in addr{};addr.sin_family=AF_INET;addr.sin_addr.s_addr=htonl(INADDR_LOOPBACK);addr.sin_port=0;
 CHECK(bind(sock,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))==0);
#ifdef _WIN32
 int addrlen=sizeof(addr);
#else
 socklen_t addrlen=sizeof(addr);
#endif
 CHECK(getsockname(sock,reinterpret_cast<sockaddr*>(&addr),&addrlen)==0);
 std::atomic<bool> stop{false};std::atomic<unsigned> total{0};
 std::thread server([&]{
  std::string previous;
  while(!stop.load()){
   fd_set fds;FD_ZERO(&fds);FD_SET(sock,&fds);timeval wait{0,30000};
#ifdef _WIN32
   int ready=select(0,&fds,nullptr,nullptr,&wait);
#else
   int ready=select(sock+1,&fds,nullptr,nullptr,&wait);
#endif
   if(ready<=0)continue;
   sockaddr_in peer{};
#ifdef _WIN32
   int plen=sizeof(peer);
#else
   socklen_t plen=sizeof(peer);
#endif
   char buffer[256];int n=recvfrom(sock,buffer,sizeof(buffer),0,reinterpret_cast<sockaddr*>(&peer),&plen);
   if(n<=0)continue;
   std::istringstream input(std::string(buffer,n));std::string magic;uint64_t id{};int64_t t1{};
   if(!(input>>magic>>id>>t1)||magic!="NCLK1")continue;
   auto number=++total;
   // Interleave dropped responses, corrupted packets, future request IDs,
   // and a delayed response for the previous transaction.
   if(number%11==0)continue;
   if(!previous.empty() && number%3==0)
    sendto(sock,previous.data(),static_cast<int>(previous.size()),0,reinterpret_cast<sockaddr*>(&peer),plen);
   if(number%5==0){
    const std::string garbage="NCLK1 not_a_number";
    sendto(sock,garbage.data(),static_cast<int>(garbage.size()),0,reinterpret_cast<sockaddr*>(&peer),plen);
   }
   if(number%7==0){
    const std::string future="NCLK1 "+std::to_string(id+500000000000ULL)+" "+std::to_string(t1)+" 1 2";
    sendto(sock,future.data(),static_cast<int>(future.size()),0,reinterpret_cast<sockaddr*>(&peer),plen);
   }
   auto now=nexus::steady_ns();
   const std::string current="NCLK1 "+std::to_string(id)+" "+std::to_string(t1)+" "+std::to_string(now)+" "+std::to_string(now+1000);
   std::this_thread::sleep_for(std::chrono::milliseconds(3));
   sendto(sock,current.data(),static_cast<int>(current.size()),0,reinterpret_cast<sockaddr*>(&peer),plen);
   previous=current;
  }
 });
 {
  nexus::LiveHomeClock c("127.0.0.1",ntohs(addr.sin_port),25,85);
  c.start();std::this_thread::sleep_for(std::chrono::milliseconds(2100));c.stop();
  const auto s=c.snapshot();
  CHECK(total>=30);
  CHECK(s.accepted>=20);
  CHECK(s.ready);
  CHECK(s.reasons[static_cast<size_t>(nexus::ClockReplyStatus::LateReply)]>=4);
  CHECK(s.reasons[static_cast<size_t>(nexus::ClockReplyStatus::Malformed)]>=4);
  CHECK(s.reasons[static_cast<size_t>(nexus::ClockReplyStatus::WrongId)]>=3);
  CHECK(s.rejected>=2);
  CHECK(s.recovered_after_late>=3);
  CHECK(s.accepted+s.rejected==s.reasons[static_cast<size_t>(nexus::ClockReplyStatus::Accepted)]+s.rejected);
 }
 stop=true;server.join();
#ifdef _WIN32
 closesocket(sock);WSACleanup();
#else
 close(sock);
#endif
 std::cout<<"Mixed UDP fault-injection and recovery passed\n";
}
