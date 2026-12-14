// The Windows side of the audio source, with the same behaviour as
// linux/stream_decoder.hpp. YouTube is fetched by yt-dlp into FFmpeg's stdin;
// explicitly marked local store URLs go straight to FFmpeg over HTTP. Both
// paths produce interleaved stereo 48 kHz float PCM without shell commands.
#pragma once
#include <windows.h>
#include <array>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "nexus/continuous_song_renderer.hpp"
#include "nexus/store_source.hpp"

// Every program a decoder starts belongs to this job, which ends with the
// renderer, so none of them can outlive it.
inline HANDLE child_job(){
  static HANDLE job=[]{
    HANDLE created=CreateJobObjectW(nullptr,nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if(created)SetInformationJobObject(created,JobObjectExtendedLimitInformation,&limits,sizeof(limits));
    return created;
  }();
  return job;
}
class StreamDecoder {
 public:
  // error_log: yt-dlp and ffmpeg append their errors to it. Empty: they use the
  // renderer's standard error.
  StreamDecoder(nexus::StreamingPcm& output,const std::string& track,bool visionos=true,
                const std::string& error_log=std::string()):buffer_(output){
    if(track.find('"')!=std::string::npos || track.find('\n')!=std::string::npos || track.find('\r')!=std::string::npos)
      throw std::runtime_error("Invalid track argument");
    const auto store=nexus::parse_store_source(track);direct_=!store.url.empty();
    SECURITY_ATTRIBUTES sa{sizeof(sa),nullptr,TRUE};
    HANDLE download_read=nullptr,download_write=nullptr,pcm_read=nullptr,pcm_write=nullptr;
    if(!CreatePipe(&download_read,&download_write,&sa,0))throw std::runtime_error("yt-dlp pipe creation failed");
    if(!CreatePipe(&pcm_read,&pcm_write,&sa,0)){
      CloseHandle(download_read);CloseHandle(download_write);throw std::runtime_error("FFmpeg pipe creation failed");
    }
    SetHandleInformation(download_write,HANDLE_FLAG_INHERIT,0); // fixed below during spawn
    SetHandleInformation(pcm_read,HANDLE_FLAG_INHERIT,0);
    // Explicit STARTF_USESTDHANDLES requires inheritable children handles.
    SetHandleInformation(download_write,HANDLE_FLAG_INHERIT,HANDLE_FLAG_INHERIT);
    // yt-dlp and ffmpeg write their errors straight into the failure file.
    HANDLE child_errors=error_log.empty()?INVALID_HANDLE_VALUE:CreateFileA(error_log.c_str(),FILE_APPEND_DATA,
        FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL,nullptr);
    struct CloseErrors{HANDLE h;~CloseErrors(){if(h!=INVALID_HANDLE_VALUE)CloseHandle(h);}} close_errors{child_errors};
    auto spawn=[child_errors](const std::string& command,HANDLE in,HANDLE out,PROCESS_INFORMATION& pi){
      STARTUPINFOA si{};si.cb=sizeof(si);si.dwFlags=STARTF_USESTDHANDLES;
      si.hStdInput=in;si.hStdOutput=out;si.hStdError=child_errors!=INVALID_HANDLE_VALUE?child_errors:GetStdHandle(STD_ERROR_HANDLE);
      std::vector<char> cmd(command.begin(),command.end());cmd.push_back('\0');
      // Suspended until it is in the job, so it cannot start a process outside it.
      if(!CreateProcessA(nullptr,cmd.data(),nullptr,nullptr,TRUE,CREATE_NO_WINDOW|CREATE_SUSPENDED,nullptr,nullptr,&si,&pi))return FALSE;
      if(child_job())AssignProcessToJobObject(child_job(),pi.hProcess);
      ResumeThread(pi.hThread);
      return TRUE;
    };
    PROCESS_INFORMATION y{},f{};
    if(direct_){
      HANDLE no_input=CreateFileA("NUL",GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,nullptr);
      const std::string ff="ffmpeg -hide_banner -loglevel error -nostdin -protocol_whitelist http,tcp -i \""+store.url+"\" -vn -f f32le -acodec pcm_f32le -ac 2 -ar 48000 pipe:1";
      const bool ok=spawn(ff,no_input,pcm_write,f);
      if(no_input!=INVALID_HANDLE_VALUE)CloseHandle(no_input);
      CloseHandle(download_read);CloseHandle(download_write);CloseHandle(pcm_write);
      if(!ok){CloseHandle(pcm_read);throw std::runtime_error("FFmpeg process launch failed");}
      ff_process_=f.hProcess;CloseHandle(f.hThread);reader_=pcm_read;
      worker_=std::thread([this]{read_loop();});return;
    }
    const auto url=track.size()==11 && track.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")==std::string::npos
      ? "https://www.youtube.com/watch?v="+track : track;
    // -o - emits media bytes on stdout progressively, not a completed file.
    // --no-simulate and -f audio-only ensure an actual download, not URLs.
    // The default clients start slower; some versions also add a 5 s ad wait.
    const std::string client=visionos?" --extractor-args youtube:player_client=visionos":"";
    std::string yt="yt-dlp --no-playlist --no-warnings --quiet"+client+" -f \"bestaudio\" -o - \""+url+"\"";
    HANDLE no_input=CreateFileA("NUL",GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,nullptr);
    bool y_ok=spawn(yt,no_input,download_write,y);
    if(no_input!=INVALID_HANDLE_VALUE)CloseHandle(no_input);
    CloseHandle(download_write);download_write=nullptr;
    if(y_ok){
      // Never pass signed media URLs to FFmpeg: input is solely pipe:0.
      std::string ff="ffmpeg -hide_banner -loglevel error -nostdin -i pipe:0 -vn -f f32le -acodec pcm_f32le -ac 2 -ar 48000 pipe:1";
      bool f_ok=spawn(ff,download_read,pcm_write,f);
      CloseHandle(download_read);download_read=nullptr;
      CloseHandle(pcm_write);pcm_write=nullptr;
      if(f_ok){
        yt_process_=y.hProcess;CloseHandle(y.hThread);
        ff_process_=f.hProcess;CloseHandle(f.hThread);
        reader_=pcm_read;
        worker_=std::thread([this]{read_loop();});
        return;
      }
      TerminateProcess(y.hProcess,1);CloseHandle(y.hProcess);CloseHandle(y.hThread);
    }
    if(download_read)CloseHandle(download_read);
    if(pcm_read)CloseHandle(pcm_read);
    if(pcm_write)CloseHandle(pcm_write);
    throw std::runtime_error(y_ok?"FFmpeg process launch failed":"yt-dlp process launch failed");
  }
  ~StreamDecoder(){
    if(yt_process_)TerminateProcess(yt_process_,0);
    if(ff_process_)TerminateProcess(ff_process_,0);
    if(reader_)CancelIoEx(reader_,nullptr);
    if(worker_.joinable())worker_.join();
    if(reader_)CloseHandle(reader_);
    if(yt_process_)CloseHandle(yt_process_);
    if(ff_process_)CloseHandle(ff_process_);
    buffer_.finish();
  }
  bool done() const{return done_.load();}
  uint64_t received_samples() const{return received_.load()/2;} // complete stereo frames
  bool failed_early()const{return done()&&received_samples()==0;}
  DWORD yt_exit()const {DWORD x=direct_?0:STILL_ACTIVE;if(yt_process_)GetExitCodeProcess(yt_process_,&x);return x;}
  DWORD ff_exit()const {DWORD x=STILL_ACTIVE;if(ff_process_)GetExitCodeProcess(ff_process_,&x);return x;}
 private:
  void read_loop(){
    std::vector<float> floats(8194);
    std::array<unsigned char,4> leftover{};unsigned carry=0;
    while(true){
      std::array<unsigned char,32768> chunk{};DWORD n=0;
      if(!ReadFile(reader_,chunk.data(),static_cast<DWORD>(chunk.size()),&n,nullptr)||n==0)break;
      size_t i=0,count=0;
      if(carry){while(carry<4&&i<n)leftover[carry++]=chunk[i++];
        if(carry==4){float x;std::memcpy(&x,leftover.data(),4);floats[count++]=x;carry=0;}}
      while(i+4<=n){float x;std::memcpy(&x,chunk.data()+i,4);floats[count++]=x;i+=4;}
      while(i<n)leftover[carry++]=chunk[i++];
      buffer_.append(floats.data(),count);received_+=count;
    }
    buffer_.finish();done_=true;
  }
  nexus::StreamingPcm& buffer_;HANDLE reader_=nullptr,yt_process_=nullptr,ff_process_=nullptr;bool direct_=false;
  std::thread worker_;std::atomic<bool> done_{false};std::atomic<uint64_t> received_{0};
};
