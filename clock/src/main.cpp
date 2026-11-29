#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iomanip>
#include <iostream>
#include <limits>
#include <numeric>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib,"ws2_32.lib")
using socklen_type = int;
using socket_type = SOCKET;
constexpr socket_type bad_socket = INVALID_SOCKET;
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>
using socklen_type = socklen_t;
using socket_type = int;
constexpr socket_type bad_socket = -1;
#endif

namespace {
std::atomic<bool> running{true};
void stop(int) { running = false; }
void close_sock(socket_type s) {
#ifdef _WIN32
  closesocket(s);
#else
  close(s);
#endif
}
int64_t now_ns() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
    std::chrono::steady_clock::now().time_since_epoch()).count();
}
bool valid(socket_type s) { return s != bad_socket; }
struct SocketSystem {
  SocketSystem() {
#ifdef _WIN32
    WSADATA w; if(WSAStartup(MAKEWORD(2,2), &w) != 0) throw std::runtime_error("WSAStartup failed");
#endif
  }
  ~SocketSystem() {
#ifdef _WIN32
    WSACleanup();
#endif
  }
};
struct Sample { double elapsed_s, offset_ms, rtt_ms; };
void usage() {
  std::cerr << "Usage:\n  nexus-clock server [--port 48790] [--bind 0.0.0.0]\n"
            << "  nexus-clock client --host HOME_IP [--port 48790] [--interval 200] [--count 100]\n"
            << "For diagnostics only. No authenticated control messages; use trusted LAN only.\n";
}
std::string arg(int argc,char** argv,const std::string& name,const std::string& def="") {
  for(int i=2;i+1<argc;i++) if(argv[i]==name) return argv[i+1];
  return def;
}
int to_int(const std::string& x,int lo,int hi,const char* name) {
  try { size_t n=0; int v=std::stoi(x,&n); if(n!=x.size()||v<lo||v>hi) throw 1; return v; }
  catch (...) { throw std::runtime_error(std::string("Invalid ")+name); }
}
void read_timeout(socket_type s) {
#ifdef _WIN32
  DWORD ms=1000; setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<const char*>(&ms),sizeof(ms));
#else
  timeval tv{1,0}; setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
#endif
}
int server(int argc,char** argv) {
  int port=to_int(arg(argc,argv,"--port","48790"),1,65535,"port");
  std::string bind_ip=arg(argc,argv,"--bind","0.0.0.0");
  socket_type s=socket(AF_INET,SOCK_DGRAM,0);
  if(!valid(s)) throw std::runtime_error("UDP socket failed");
  sockaddr_in addr{}; addr.sin_family=AF_INET; addr.sin_port=htons(static_cast<uint16_t>(port));
  if(inet_pton(AF_INET,bind_ip.c_str(),&addr.sin_addr)!=1) { close_sock(s); throw std::runtime_error("Invalid bind IPv4 address"); }
  if(bind(s,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))!=0) { close_sock(s); throw std::runtime_error("UDP bind failed (port in use?)"); }
  read_timeout(s);
  std::cout << "CLOCK HOME SERVER UDP " << bind_ip << ":" << port << " (Ctrl+C to exit)\n" << std::flush;
  char b[256];
  while(running) {
    sockaddr_in from{}; socklen_type len=sizeof(from);
    int n=recvfrom(s,b,sizeof(b)-1,0,reinterpret_cast<sockaddr*>(&from),&len);
    if(n<=0) continue;
    int64_t t2=now_ns(); b[n]='\0';
    std::istringstream in(b); std::string header; uint64_t id; int64_t t1;
    if(!(in>>header>>id>>t1)||header!="NCLK1"||t1<0) continue;
    // Timestamp taken as close as practical to sendto; not kernel/hardware timestamping.
    int64_t t3=now_ns();
    std::ostringstream out; out << "NCLK1 " << id << " " << t1 << " " << t2 << " " << t3;
    std::string data=out.str();
    sendto(s,data.c_str(),static_cast<int>(data.size()),0,reinterpret_cast<sockaddr*>(&from),len);
  }
  close_sock(s); return 0;
}
void print_stats(const std::vector<Sample>& all) {
  if(all.empty()) return;
  std::vector<Sample> recent;
  double cutoff=all.back().elapsed_s-30.0;
  for(auto &x:all) if(x.elapsed_s>=cutoff) recent.push_back(x);
  std::sort(recent.begin(),recent.end(),[](const Sample&a,const Sample&b){return a.rtt_ms<b.rtt_ms;});
  size_t k=std::min<size_t>(7,recent.size());
  std::vector<double> offsets; for(size_t i=0;i<k;i++) offsets.push_back(recent[i].offset_ms);
  std::sort(offsets.begin(),offsets.end());
  double median=offsets[k/2],spread=offsets.back()-offsets.front();
  double drift_ppm=std::numeric_limits<double>::quiet_NaN();
  // Drift estimate only from low-RTT samples in each half of the 30s window.
  if(recent.size()>=12) {
    std::vector<Sample> ordered=recent;
    std::sort(ordered.begin(),ordered.end(),[](const Sample&a,const Sample&b){return a.elapsed_s<b.elapsed_s;});
    double mid=(ordered.front().elapsed_s+ordered.back().elapsed_s)/2;
    auto estimate=[&](bool later) {
      std::vector<Sample> part;
      for(auto &x:ordered) if((x.elapsed_s>=mid)==later) part.push_back(x);
      std::sort(part.begin(),part.end(),[](const Sample&a,const Sample&b){return a.rtt_ms<b.rtt_ms;});
      size_t n=std::min<size_t>(5,part.size());
      if(n<3) return std::pair<double,double>{NAN,NAN};
      double t=0,o=0; for(size_t i=0;i<n;i++){t+=part[i].elapsed_s;o+=part[i].offset_ms;}
      return std::pair<double,double>{t/n,o/n};
    };
    auto a=estimate(false),b=estimate(true);
    if(std::isfinite(a.first)&&std::isfinite(b.first)&&b.first-a.first>1) drift_ppm=(b.second-a.second)/(b.first-a.first)*1000;
  }
  std::cout<<std::fixed<<std::setprecision(3)
           <<"WINDOW n="<<recent.size()<<" best="<<k<<" offset(server-client)="<<median
           <<" ms bestSpread="<<spread<<" ms minRTT="<<recent.front().rtt_ms<<" ms";
  if(std::isfinite(drift_ppm)) std::cout<<" driftEstimate="<<std::setprecision(2)<<drift_ppm<<" ppm";
  std::cout<<"\n"<<std::flush;
}
int client(int argc,char** argv) {
  std::string host=arg(argc,argv,"--host"); if(host.empty()) throw std::runtime_error("--host required");
  int port=to_int(arg(argc,argv,"--port","48790"),1,65535,"port");
  int interval=to_int(arg(argc,argv,"--interval","200"),20,60000,"interval");
  int count=to_int(arg(argc,argv,"--count","100"),1,1000000,"count");
  socket_type s=socket(AF_INET,SOCK_DGRAM,0); if(!valid(s)) throw std::runtime_error("UDP socket failed");
  sockaddr_in addr{}; addr.sin_family=AF_INET;addr.sin_port=htons(static_cast<uint16_t>(port));
  if(inet_pton(AF_INET,host.c_str(),&addr.sin_addr)!=1) {close_sock(s);throw std::runtime_error("--host must be an IPv4 address");}
  if(connect(s,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))!=0) {close_sock(s);throw std::runtime_error("UDP connect failed");}
  read_timeout(s);
  std::vector<Sample> samples; samples.reserve(count); int lost=0; int64_t start=now_ns();
  std::cout<<"CLOCK CLIENT master="<<host<<":"<<port<<" probes="<<count<<" interval="<<interval<<"ms\n";
  for(int i=0;i<count && running;i++) {
    int64_t t1=now_ns(); uint64_t id=static_cast<uint64_t>(t1);
    std::ostringstream o;o<<"NCLK1 "<<id<<" "<<t1; std::string req=o.str();
    int sent=send(s,req.c_str(),static_cast<int>(req.size()),0);
    char b[256]; int n=sent>0?recv(s,b,sizeof(b)-1,0):-1;
    int64_t t4=now_ns();
    if(n>0) {
      b[n]='\0';std::istringstream in(b); std::string hdr;uint64_t rid;int64_t rt1,t2,t3;
      if((in>>hdr>>rid>>rt1>>t2>>t3)&&hdr=="NCLK1"&&rid==id&&rt1==t1&&t3>=t2) {
        double rtt=((t4-t1)-(t3-t2))/1e6;
        double offset=((double)(t2-t1)+(double)(t3-t4))/2e6;
        if(rtt>=0&&rtt<1000) {
          samples.push_back({(t4-start)/1e9,offset,rtt});
          if(samples.size()==1||samples.size()%10==0) print_stats(samples);
        } else lost++;
      } else lost++;
    } else lost++;
    if(i+1<count&&running) std::this_thread::sleep_for(std::chrono::milliseconds(interval));
  }
  std::cout<<"Completed: received="<<samples.size()<<" lost="<<lost<<". Estimates include path asymmetry and OS scheduling bias.\n";
  close_sock(s); return samples.empty()?2:0;
}
}
int main(int argc,char** argv) {
  std::signal(SIGINT,stop);std::signal(SIGTERM,stop);
  try {
    if(argc<2){usage();return 1;}
    SocketSystem sys;
    std::string mode=argv[1];
    if(mode=="server")return server(argc,argv);
    if(mode=="client")return client(argc,argv);
    usage();return 1;
  } catch(const std::exception& e){std::cerr<<"ERROR: "<<e.what()<<"\n";return 1;}
}
