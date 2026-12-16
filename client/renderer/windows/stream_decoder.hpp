// The Windows side of the audio source, with the same behaviour as
// linux/stream_decoder.hpp. YouTube is fetched by yt-dlp into FFmpeg's stdin;
// explicitly marked local store URLs go straight to FFmpeg over HTTP. Both
// paths produce interleaved stereo 48 kHz float PCM without shell commands.
#pragma once
#include <windows.h>
#include <array>
#include <atomic>
#include <cstdint>
#include <chrono>
#include <cstring>
#include <fstream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "nexus/continuous_song_renderer.hpp"
#include "nexus/failure_log.hpp"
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
                const std::string& error_log=std::string())
      :buffer_(output),error_log_(error_log),visionos_(visionos){
    if(track.find('"')!=std::string::npos || track.find('\n')!=std::string::npos || track.find('\r')!=std::string::npos)
      throw std::runtime_error("Invalid track argument");
    const auto store=nexus::parse_store_source(track);direct_=!store.url.empty();
    url_=direct_?store.url:track.size()==11 && track.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")==std::string::npos
      ? "https://www.youtube.com/watch?v="+track : track;
    if(!direct_&&!error_log_.empty()){
      static std::atomic<unsigned> serial{0};
      duration_file_=error_log_+".duration-"+std::to_string(GetCurrentProcessId())+"-"+std::to_string(++serial);
      DeleteFileA(duration_file_.c_str());
    }
    first_=buffer_.begin();
    launch(first_);
    worker_=std::thread([this]{read_loop();});
  }
 private:
  // Starts the programs so that their first output is frame `from` of the song.
  void launch(uint64_t from){
    close_processes();
    const std::string seek=from?" -ss "+std::to_string(from/48000)+"."+std::to_string(1000000+from%48000*125/6).substr(1):std::string();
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
    HANDLE child_errors=error_log_.empty()?INVALID_HANDLE_VALUE:CreateFileA(error_log_.c_str(),FILE_APPEND_DATA,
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
      // A store connection can sit idle for minutes while the window is full.
      const std::string ff="ffmpeg -hide_banner -loglevel error -nostdin -protocol_whitelist http,tcp -reconnect 1 -reconnect_streamed 1 -reconnect_on_network_error 1 -reconnect_delay_max 5"+seek+" -i \""+url_+"\" -vn -f f32le -acodec pcm_f32le -ac 2 -ar 48000 pipe:1";
      const bool ok=spawn(ff,no_input,pcm_write,f);
      if(no_input!=INVALID_HANDLE_VALUE)CloseHandle(no_input);
      CloseHandle(download_read);CloseHandle(download_write);CloseHandle(pcm_write);
      if(!ok){CloseHandle(pcm_read);throw std::runtime_error("FFmpeg process launch failed");}
      ff_process_=f.hProcess;CloseHandle(f.hThread);reader_=pcm_read;return;
    }
    // -o - emits media bytes on stdout progressively, not a completed file.
    // --no-simulate and -f audio-only ensure an actual download, not URLs.
    // The default clients start slower; some versions also add a 5 s ad wait.
    const std::string client=visionos_?" --extractor-args youtube:player_client=visionos":"";
    const std::string length=duration_file_.empty()?std::string():" --no-simulate --print-to-file \"%(duration)s\" \""+duration_file_+"\"";
    std::string yt="yt-dlp --no-playlist --no-warnings --quiet"+client+length+" -f \"bestaudio\" -o - \""+url_+"\"";
    HANDLE no_input=CreateFileA("NUL",GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,nullptr);
    bool y_ok=spawn(yt,no_input,download_write,y);
    if(no_input!=INVALID_HANDLE_VALUE)CloseHandle(no_input);
    CloseHandle(download_write);download_write=nullptr;
    if(y_ok){
      // Never pass signed media URLs to FFmpeg: input is solely pipe:0.
      std::string ff="ffmpeg -hide_banner -loglevel error -nostdin"+seek+" -i pipe:0 -vn -f f32le -acodec pcm_f32le -ac 2 -ar 48000 pipe:1";
      bool f_ok=spawn(ff,download_read,pcm_write,f);
      CloseHandle(download_read);download_read=nullptr;
      CloseHandle(pcm_write);pcm_write=nullptr;
      if(f_ok){
        yt_process_=y.hProcess;CloseHandle(y.hThread);
        ff_process_=f.hProcess;CloseHandle(f.hThread);
        reader_=pcm_read;
        return;
      }
      TerminateProcess(y.hProcess,1);CloseHandle(y.hProcess);CloseHandle(y.hThread);
    }
    if(download_read)CloseHandle(download_read);
    if(pcm_read)CloseHandle(pcm_read);
    if(pcm_write)CloseHandle(pcm_write);
    throw std::runtime_error(y_ok?"FFmpeg process launch failed":"yt-dlp process launch failed");
  }
  // Call with processes_ held, or before and after the reader thread.
  void close_processes(){
    if(reader_){CloseHandle(reader_);reader_=nullptr;}
    for(HANDLE* process:{&yt_process_,&ff_process_})if(*process){TerminateProcess(*process,0);CloseHandle(*process);*process=nullptr;}
  }
 public:
  ~StreamDecoder(){
    {
      std::lock_guard<std::mutex> lock(processes_);
      stopping_=true;
      if(yt_process_)TerminateProcess(yt_process_,0);
      if(ff_process_)TerminateProcess(ff_process_,0);
      if(reader_)CancelIoEx(reader_,nullptr);
    }
    if(worker_.joinable())worker_.join();
    close_processes();
    if(!duration_file_.empty())DeleteFileA(duration_file_.c_str());
    buffer_.finish();
  }
  bool done() const{return done_.load();}
  // The frame of the song decoded up to; 0 while nothing has arrived.
  uint64_t received_samples() const{const uint64_t got=received_.load()/2;return got?first_+got:0;}
  // The song's length as YouTube gives it; 0 if unknown.
  int64_t duration_ms() const{return duration_ms_.load();}
  bool failed_early()const{return done()&&received_samples()==0;}
  DWORD yt_exit()const {std::lock_guard<std::mutex> lock(processes_);DWORD x=direct_?0:STILL_ACTIVE;if(yt_process_)GetExitCodeProcess(yt_process_,&x);return x;}
  DWORD ff_exit()const {std::lock_guard<std::mutex> lock(processes_);DWORD x=STILL_ACTIVE;if(ff_process_)GetExitCodeProcess(ff_process_,&x);return x;}
 private:
  void read_loop(){
    std::vector<float> floats(8194);
    std::array<unsigned char,4> leftover{};unsigned carry=0;
    uint64_t resumed_at=0;int stalled_resumes=0;
    while(!stopping_){
      // Enough is decoded ahead: the programs wait on their full pipes.
      if(!buffer_.wants_more()){std::this_thread::sleep_for(std::chrono::milliseconds(50));continue;}
      std::array<unsigned char,32768> chunk{};DWORD n=0;
      if(!ReadFile(reader_,chunk.data(),static_cast<DWORD>(chunk.size()),&n,nullptr)||n==0){
        // A download that broke off goes on from where it stopped.
        const uint64_t at=received_samples();
        if(!at||stopping_||!broke_off())break;
        stalled_resumes=at<resumed_at+48000?stalled_resumes+1:0;resumed_at=at;
        if(stalled_resumes>=3)break;
        nexus::keep_failure("audio source broke off, resuming at "+std::to_string(at/48000)+" s");
        buffer_.drop_partial_frame();received_-=received_%2;carry=0;
        std::this_thread::sleep_for(std::chrono::seconds(1));
        std::lock_guard<std::mutex> lock(processes_);
        if(stopping_)break;
        try{launch(at);}catch(const std::exception& e){nexus::keep_failure(e.what());break;}
        continue;
      }
      size_t i=0,count=0;
      if(carry){while(carry<4&&i<n)leftover[carry++]=chunk[i++];
        if(carry==4){float x;std::memcpy(&x,leftover.data(),4);floats[count++]=x;carry=0;}}
      while(i+4<=n){float x;std::memcpy(&x,chunk.data()+i,4);floats[count++]=x;i+=4;}
      while(i<n)leftover[carry++]=chunk[i++];
      buffer_.append(floats.data(),count);received_+=count;
      read_duration();
    }
    buffer_.finish();done_=true;
  }
  // True once a program has ended with an error. Waits briefly for both.
  bool broke_off(){
    for(int i=0;i<100&&!stopping_;++i){
      const DWORD yt=yt_exit(),ff=ff_exit();
      if((yt!=0&&yt!=STILL_ACTIVE)||(ff!=0&&ff!=STILL_ACTIVE))return true;
      if(yt==0&&ff==0)return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return false;
  }
  // yt-dlp writes the length before the media, so it is there with the first audio.
  void read_duration(){
    if(duration_file_.empty()||duration_ms_.load())return;
    std::ifstream file(duration_file_);double seconds=0;
    if(file>>seconds&&seconds>0&&seconds<43200)duration_ms_=static_cast<int64_t>(seconds*1000);
  }
  nexus::StreamingPcm& buffer_;HANDLE reader_=nullptr,yt_process_=nullptr,ff_process_=nullptr;bool direct_=false;
  const std::string error_log_;const bool visionos_;std::string url_,duration_file_;uint64_t first_=0;
  mutable std::mutex processes_;std::atomic<bool> stopping_{false};std::atomic<int64_t> duration_ms_{0};
  std::thread worker_;std::atomic<bool> done_{false};std::atomic<uint64_t> received_{0};
};
