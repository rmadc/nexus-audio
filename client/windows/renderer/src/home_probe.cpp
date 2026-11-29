#include "nexus/sync.hpp"
#include <algorithm>
#include <chrono>
#include <cstring>
#include <iostream>
#include <iomanip>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#pragma comment(lib,"ws2_32.lib")
using Socket=SOCKET;
using SockLen=int;
constexpr Socket invalid_socket=INVALID_SOCKET;
#else
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
using Socket=int;
using SockLen=socklen_t;
constexpr Socket invalid_socket=-1;
#endif
namespace {
int64_t monotonic_ns(){return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}
void close_socket(Socket s){
#ifdef _WIN32
 closesocket(s);
#else
 close(s);
#endif
}
struct NetworkInit {NetworkInit(){
#ifdef _WIN32
 WSADATA d{};if(WSAStartup(MAKEWORD(2,2),&d)!=0)throw std::runtime_error("WSAStartup failed");
#endif
}~NetworkInit(){
#ifdef _WIN32
 WSACleanup();
#endif
}};
struct SocketOwner {Socket s=invalid_socket;~SocketOwner(){if(s!=invalid_socket)close_socket(s);}};
std::string getarg(int argc,char**argv,const std::string& key,const std::string& def="") {
 for(int i=1;i<argc-1;i++)if(argv[i]==key)return argv[i+1];return def;
}
int positive(const std::string &v,int low,int high){size_t p=0;int n=std::stoi(v,&p);if(p!=v.size()||n<low||n>high)throw std::runtime_error("Argument out of range");return n;}
void set_timeout(Socket s,int ms){
#ifdef _WIN32
 DWORD v=static_cast<DWORD>(ms);if(setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<char*>(&v),sizeof(v))!=0)throw std::runtime_error("setsockopt timeout failed");
#else
 timeval v{ms/1000,(ms%1000)*1000};if(setsockopt(s,SOL_SOCKET,SO_RCVTIMEO,&v,sizeof(v))!=0)throw std::runtime_error("setsockopt timeout failed");
#endif
}
}
int main(int argc,char**argv){try{
 const auto host=getarg(argc,argv,"--host");if(host.empty())throw std::runtime_error("--host IPv4 required");
 int port=positive(getarg(argc,argv,"--port","48790"),1,65535);
 int count=positive(getarg(argc,argv,"--count","60"),1,100000);
 int interval=positive(getarg(argc,argv,"--interval","200"),20,60000);
 int timeout=positive(getarg(argc,argv,"--timeout-ms","250"),25,5000);
 std::string alt=getarg(argc,argv,"--accept-ip2","");
 NetworkInit nw; SocketOwner so;so.s=socket(AF_INET,SOCK_DGRAM,0);if(so.s==invalid_socket)throw std::runtime_error("socket failed");set_timeout(so.s,timeout);
 sockaddr_in target{};target.sin_family=AF_INET;target.sin_port=htons(static_cast<uint16_t>(port));
 if(inet_pton(AF_INET,host.c_str(),&target.sin_addr)!=1)throw std::runtime_error("bad master IP");
 in_addr alternate{};if(!alt.empty()&&inet_pton(AF_INET,alt.c_str(),&alternate)!=1)throw std::runtime_error("bad alternate reply IP");
 nexus::ClockEstimator estimator;int ok=0,lost=0;
 std::cout<<"NEXUS HOME PROBE M3 host="<<host<<" port="<<port<<" count="<<count<<"\n";
 for(int i=0;i<count;i++){
  auto t1=monotonic_ns();std::ostringstream q;q<<"NCLK1 "<<static_cast<uint64_t>(t1)<<" "<<t1;auto request=q.str();
  int sent=sendto(so.s,request.data(),static_cast<int>(request.size()),0,reinterpret_cast<sockaddr*>(&target),sizeof(target));
  char data[256];sockaddr_in reply{};SockLen len=sizeof(reply);
  int n=sent>0?recvfrom(so.s,data,sizeof(data)-1,0,reinterpret_cast<sockaddr*>(&reply),&len):-1;
  auto t4=monotonic_ns();bool valid=false;
  if(n>0 && reply.sin_port==target.sin_port && (reply.sin_addr.s_addr==target.sin_addr.s_addr || (!alt.empty() && reply.sin_addr.s_addr==alternate.s_addr))){
   data[n]='\0';std::istringstream parse(data);std::string magic;uint64_t id{};int64_t echo{},t2{},t3{};std::string excess;
   if(parse>>magic>>id>>echo>>t2>>t3 && !(parse>>excess) && magic=="NCLK1" && id==static_cast<uint64_t>(t1) && echo==t1){
    nexus::Exchange x{t1,t2,t3,t4};valid=estimator.add(x);
   }
  }
  if(valid){ok++;if(ok%10==0 || ok==1){auto m=estimator.estimate();
   std::cout<<std::fixed<<std::setprecision(3)<<"CLOCK samples="<<ok<<" offsetMs="<<m.offset_ns/1e6<<" ratePpm="<<m.rate_ppm<<" warningUncertaintyMs="<<m.uncertainty_ns/1e6<<" anchorLocalNs="<<m.anchor_local_ns<<"\n";}}
  else lost++;
  if(i+1<count)std::this_thread::sleep_for(std::chrono::milliseconds(interval));
 }
 std::cout<<"COMPLETED accepted="<<ok<<" lost="<<lost<<"\n";
 return ok?0:2;
 }catch(const std::exception&e){std::cerr<<"ERROR "<<e.what()<<"\n";return 1;}}
