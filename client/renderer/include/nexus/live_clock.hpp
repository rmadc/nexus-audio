#pragma once
#include "nexus/sync.hpp"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <thread>
#include <string>
#include <stdexcept>
#include <sstream>
#include <cstring>
#include <array>
#include <cerrno>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
#endif
namespace nexus {
inline int64_t steady_ns(){return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}
enum class ClockReplyStatus : unsigned char {
 Accepted, SendFailure, ReceiveTimeout, ReceiveFailure, WrongSender,
 Malformed, WrongMagic, WrongId, WrongEcho, EstimatorRejected, LateReply, Count
};
inline const char* clock_reply_status_name(ClockReplyStatus s) {
 switch(s) {
 case ClockReplyStatus::Accepted:return "accepted";
 case ClockReplyStatus::SendFailure:return "send-failure";
 case ClockReplyStatus::ReceiveTimeout:return "receive-timeout";
 case ClockReplyStatus::ReceiveFailure:return "receive-failure";
 case ClockReplyStatus::WrongSender:return "wrong-sender";
 case ClockReplyStatus::Malformed:return "malformed";
 case ClockReplyStatus::WrongMagic:return "wrong-magic";
 case ClockReplyStatus::WrongId:return "wrong-id";
 case ClockReplyStatus::LateReply:return "late-reply";
 case ClockReplyStatus::WrongEcho:return "wrong-echo";
 case ClockReplyStatus::EstimatorRejected:return "estimator-rejected";
 default:return "unknown";
 }
}
inline ClockReplyStatus classify_clock_reply(const char* payload, int n,
 bool sender_matches, int64_t expected_t1) {
 if(!sender_matches)return ClockReplyStatus::WrongSender;
 if(n<=0 || n>=256)return ClockReplyStatus::Malformed;
 std::istringstream input(std::string(payload,static_cast<size_t>(n)));
 std::string magic,extra;uint64_t id{};int64_t echo{},t2{},t3{};
 if(!(input>>magic>>id>>echo>>t2>>t3) || (input>>extra))return ClockReplyStatus::Malformed;
 if(magic!="NCLK1")return ClockReplyStatus::WrongMagic;
 if(id!=static_cast<uint64_t>(expected_t1))return id<static_cast<uint64_t>(expected_t1)?ClockReplyStatus::LateReply:ClockReplyStatus::WrongId;
 if(echo!=expected_t1)return ClockReplyStatus::WrongEcho;
 return ClockReplyStatus::Accepted;
}
struct LiveClockSnapshot {ClockMapping map{};int64_t updated_ns{};uint64_t accepted{};uint64_t rejected{};bool ready{};std::array<uint64_t,static_cast<size_t>(ClockReplyStatus::Count)> reasons{};ClockReplyStatus last_status{ClockReplyStatus::Accepted};uint64_t last_failure_streak{};uint64_t longest_failure_streak{};uint64_t recovered_after_late{};};
class LiveHomeClock {
 std::string host_;int port_;int interval_ms_;int timeout_ms_;
 mutable std::mutex mu_; LiveClockSnapshot snap_{};
 std::atomic<bool> stop_{false};std::thread worker_;
 void run() noexcept {
#ifdef _WIN32
  WSADATA ws{}; if(WSAStartup(MAKEWORD(2,2),&ws)!=0)return;
  SOCKET s=socket(AF_INET,SOCK_DGRAM,IPPROTO_UDP);
  if(s==INVALID_SOCKET){WSACleanup();return;}
  DWORD tv=static_cast<DWORD>(timeout_ms_);
  setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<const char*>(&tv),sizeof(tv));
#else
  int s=socket(AF_INET,SOCK_DGRAM,0);
  if(s<0)return;
  timeval tv{timeout_ms_/1000,(timeout_ms_%1000)*1000};
  setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
#endif
  sockaddr_in dest{};dest.sin_family=AF_INET;dest.sin_port=htons(static_cast<uint16_t>(port_));
  if(inet_pton(AF_INET,host_.c_str(),&dest.sin_addr)!=1){
#ifdef _WIN32
   closesocket(s);WSACleanup();
#else
   close(s);
#endif
   return;
  }
  ClockEstimator estimator;
  while(!stop_.load()){
   int64_t t1=steady_ns();
   std::ostringstream out;out<<"NCLK1 "<<static_cast<uint64_t>(t1)<<" "<<t1;
   std::string msg=out.str();
   int sent=sendto(s,msg.data(),static_cast<int>(msg.size()),0,reinterpret_cast<const sockaddr*>(&dest),sizeof(dest));
   // A datagram that arrives late must never consume the current transaction.
   // Wait until the absolute deadline, discarding older replies while looking
   // for this specific request ID. This breaks the one-reply-behind failure.
   ClockReplyStatus status=ClockReplyStatus::Accepted;
   int64_t t4=steady_ns();
   bool saw_late=false;
   if(sent<=0)status=ClockReplyStatus::SendFailure;
   else {
    const int64_t deadline_ns=t1+static_cast<int64_t>(timeout_ms_)*1000000;
    while(!stop_.load()){
     const int64_t remaining_ns=deadline_ns-steady_ns();
     if(remaining_ns<=0){status=ClockReplyStatus::ReceiveTimeout;break;}
     timeval wait_tv{};
     wait_tv.tv_sec=static_cast<long>(remaining_ns/1000000000LL);
     wait_tv.tv_usec=static_cast<long>((remaining_ns%1000000000LL)/1000);
     if(wait_tv.tv_sec==0 && wait_tv.tv_usec==0)wait_tv.tv_usec=1;
     fd_set readset;FD_ZERO(&readset);FD_SET(s,&readset);
#ifdef _WIN32
     int ready=select(0,&readset,nullptr,nullptr,&wait_tv);
#else
     int ready=select(s+1,&readset,nullptr,nullptr,&wait_tv);
#endif
     if(ready==0){status=ClockReplyStatus::ReceiveTimeout;break;}
     if(ready<0){status=ClockReplyStatus::ReceiveFailure;break;}
     char buf[256];sockaddr_in source{};
#ifdef _WIN32
     int src_len=sizeof(source);
#else
     socklen_t src_len=sizeof(source);
#endif
     int n=recvfrom(s,buf,sizeof(buf),0,reinterpret_cast<sockaddr*>(&source),&src_len);
     t4=steady_ns();
     ClockReplyStatus packet_status=ClockReplyStatus::ReceiveFailure;
     if(n>=0) packet_status=classify_clock_reply(buf,n,
       source.sin_addr.s_addr==dest.sin_addr.s_addr && source.sin_port==dest.sin_port,t1);
     if(packet_status==ClockReplyStatus::LateReply){
      saw_late=true;
      std::lock_guard<std::mutex> guard(mu_);
      ++snap_.reasons[static_cast<size_t>(ClockReplyStatus::LateReply)];
      continue;
     }
     if(packet_status!=ClockReplyStatus::Accepted){
      // Bad packets are recorded separately, not treated as the response to
      // the outstanding request. Allow a valid response until the deadline.
      std::lock_guard<std::mutex> guard(mu_);
      ++snap_.reasons[static_cast<size_t>(packet_status)];
      continue;
     }
     std::istringstream input(std::string(buf,static_cast<size_t>(n)));
     std::string magic;uint64_t id{};int64_t echo{},t2{},t3{};
     input>>magic>>id>>echo>>t2>>t3;
     status=estimator.add({t1,t2,t3,t4})?ClockReplyStatus::Accepted:ClockReplyStatus::EstimatorRejected;
     break;
    }
   }
   {
    std::lock_guard<std::mutex> guard(mu_);
    ++snap_.reasons[static_cast<size_t>(status)];snap_.last_status=status;
    if(status==ClockReplyStatus::Accepted){++snap_.accepted;snap_.last_failure_streak=0;
     if(saw_late)++snap_.recovered_after_late;
     if(estimator.size()>=10){snap_.map=estimator.estimate();snap_.updated_ns=t4;snap_.ready=true;}
    }else {++snap_.rejected;++snap_.last_failure_streak;
     if(snap_.last_failure_streak>snap_.longest_failure_streak)snap_.longest_failure_streak=snap_.last_failure_streak;}
   }
   // Periodically check stop instead of sleeping a single long interval.
   int remaining=interval_ms_;
   while(remaining>0&&!stop_.load()) {int slice=remaining<20?remaining:20;std::this_thread::sleep_for(std::chrono::milliseconds(slice));remaining-=slice;}
  }
#ifdef _WIN32
  closesocket(s);WSACleanup();
#else
  close(s);
#endif
 }
public:
 LiveHomeClock(std::string host,int port=48790,int interval_ms=200,int timeout_ms=750):host_(std::move(host)),port_(port),interval_ms_(interval_ms),timeout_ms_(timeout_ms){
  if(host_.empty()||port_<1||port_>65535||interval_ms_<20||timeout_ms_<20)throw std::invalid_argument("Invalid clock endpoint/settings");
 }
 ~LiveHomeClock(){stop();}
 void start(){if(worker_.joinable())throw std::logic_error("Clock already started");stop_=false;worker_=std::thread([this]{run();});}
 void stop(){stop_=true;if(worker_.joinable())worker_.join();}
 LiveClockSnapshot snapshot() const {std::lock_guard<std::mutex> guard(mu_);return snap_;}
};
inline bool usable(const LiveClockSnapshot &s,int64_t now,int64_t max_age_ns=3'000'000'000LL){return s.ready && now>=s.updated_ns && now-s.updated_ns<max_age_ns && s.map.uncertainty_ns<10'000'000;}
inline double pulse_at_home_ns(double home_ns,double sample_rate=48000,double amplitude=0.02){
 if(!std::isfinite(home_ns)||!std::isfinite(sample_rate)||sample_rate<=0)return 0;
 // HOME-monotonic epoch provides a common one-second pulse grid for all receivers.
 double t=std::fmod(home_ns,1e9);if(t<0)t+=1e9;
 if(t>=40e6)return 0;
 double phase=t*1e-9;
 return amplitude*std::sin(3.141592653589793*t/40e6)*std::sin(6.283185307179586*880.0*phase);
}
}
