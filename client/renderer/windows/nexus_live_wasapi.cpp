#include <windows.h>
#include <mmdeviceapi.h>
#include <avrt.h>
#include <audioclient.h>
#include <ksmedia.h>
#include <functiondiscoverykeys_devpkey.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include "nexus/live_clock.hpp"
#include "nexus/test_signal.hpp"
#include "nexus/shared_pulse.hpp"
#include "nexus/device_clock_observer.hpp"
#include "nexus/stream_frame_correlator.hpp"
#include "nexus/playback_timeline.hpp"
#include "nexus/timeline_confidence.hpp"
#include "nexus/shadow_scheduler.hpp"
#include "nexus/timestamp_alignment.hpp"
#include "nexus/experimental_scheduler.hpp"
#include <atomic>
#include "pipe_link.hpp"
#include <deque>
#include <csignal>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <fstream>
#include <sstream>
#include <ctime>
#include <iomanip>
#include <stdexcept>
#include <string>
#include <algorithm>
#include <cstdlib>
#include <array>
#include <cstring>
#include "nexus/song_grid.hpp"
#include "nexus/continuous_song_renderer.hpp"
#include <vector>
#include <thread>
#include <memory>
#include <mutex>
using Microsoft::WRL::ComPtr;
namespace {
std::atomic<bool> run{true};
void on_stop(int){run=false;}
struct AudioError:std::runtime_error{HRESULT hr;AudioError(HRESULT code,const char* what):std::runtime_error(what),hr(code){}};
// Errors that a new output stream on the current default device can get past:
// the device went away, changed format, or the audio service is restarting.
bool device_lost(HRESULT hr){
 return hr==AUDCLNT_E_DEVICE_INVALIDATED||hr==AUDCLNT_E_RESOURCES_INVALIDATED||hr==AUDCLNT_E_SERVICE_NOT_RUNNING
  ||hr==AUDCLNT_E_ENDPOINT_CREATE_FAILED||hr==AUDCLNT_E_DEVICE_IN_USE||hr==HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
}
std::wstring endpoint_id(IMMDevice* dev){
 LPWSTR raw=nullptr;if(FAILED(dev->GetId(&raw))||!raw)return {};
 std::wstring id=raw;CoTaskMemFree(raw);return id;
}
void check(HRESULT hr,const char* what){if(FAILED(hr)){char err[128];sprintf_s(err,"%s HRESULT=0x%08lX",what,static_cast<unsigned long>(hr));throw AudioError(hr,err);}}
struct ComInit{ComInit(){check(CoInitializeEx(nullptr,COINIT_MULTITHREADED),"COM init");}~ComInit(){CoUninitialize();}};
struct Format{WAVEFORMATEX* p{};~Format(){if(p)CoTaskMemFree(p);}};
struct Event{HANDLE h{};~Event(){if(h)CloseHandle(h);}};
struct Session{IAudioClient* client{};bool started{};~Session(){if(started&&client)client->Stop();}void start(){check(client->Start(),"Start");started=true;}void stop(){if(started){check(client->Stop(),"Stop");started=false;}}};
std::string hostname(){char name[MAX_COMPUTERNAME_LENGTH+1]{};DWORD size=sizeof(name);return GetComputerNameA(name,&size)?std::string(name,size):"UNKNOWN";}
std::string endpoint_name(IMMDevice* dev){
 ComPtr<IPropertyStore> store;
 if(FAILED(dev->OpenPropertyStore(STGM_READ,&store)))return "unavailable";
 PROPVARIANT value;PropVariantInit(&value);
 if(FAILED(store->GetValue(PKEY_Device_FriendlyName,&value)))return "unavailable";
 std::string out="unavailable";
 if(value.vt==VT_LPWSTR&&value.pwszVal){
  int sz=WideCharToMultiByte(CP_UTF8,0,value.pwszVal,-1,nullptr,0,nullptr,nullptr);
  if(sz>0){std::string tmp(static_cast<size_t>(sz),'\0');WideCharToMultiByte(CP_UTF8,0,value.pwszVal,-1,tmp.data(),sz,nullptr,nullptr);tmp.pop_back();out=tmp;}
 }
 PropVariantClear(&value);return out;
}
// Direct binary Windows pipes: yt-dlp owns all YouTube network I/O and writes
// compressed audio to FFmpeg stdin; FFmpeg only decodes stdin to float PCM.
// No shell, temporary audio files, or HTTP requests from FFmpeg.
// Failures are appended to a file that a new start does not overwrite. The
// renderer runs in a hidden window, so standard error would be lost.
static std::string g_failure_log;
static void keep_failure(const std::string& text){
  if(g_failure_log.empty())return;
  SYSTEMTIME t{};GetLocalTime(&t);char stamp[32]{};
  sprintf_s(stamp,"%04d-%02d-%02dT%02d:%02d:%02d.%03d",t.wYear,t.wMonth,t.wDay,t.wHour,t.wMinute,t.wSecond,t.wMilliseconds);
  std::ofstream file(g_failure_log,std::ios::app);file<<stamp<<' '<<text<<'\n';
}
static HANDLE child_job(){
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
  StreamDecoder(nexus::StreamingPcm& output,const std::string& track,bool visionos=true):buffer_(output){
    if(track.find('"')!=std::string::npos || track.find('\n')!=std::string::npos || track.find('\r')!=std::string::npos)
      throw std::runtime_error("Invalid track argument");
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
    HANDLE child_errors=g_failure_log.empty()?INVALID_HANDLE_VALUE:CreateFileA(g_failure_log.c_str(),FILE_APPEND_DATA,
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
      std::string ff="ffmpeg -hide_banner -loglevel error -nostdin -i pipe:0 -vn -f f32le -acodec pcm_f32le -ac 1 -ar 48000 pipe:1";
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
  uint64_t received_samples() const{return received_.load();}
  bool failed_early()const{return done()&&received_samples()==0;}
  DWORD yt_exit()const {DWORD x=STILL_ACTIVE;if(yt_process_)GetExitCodeProcess(yt_process_,&x);return x;}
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
  nexus::StreamingPcm& buffer_;HANDLE reader_=nullptr,yt_process_=nullptr,ff_process_=nullptr;
  std::thread worker_;std::atomic<bool> done_{false};std::atomic<uint64_t> received_{0};
};
struct Args {std::string host;int port=48790,seconds=30;double volume=0.02;bool silent=false,experimental=false,pulse=false;bool pipe=false,probe=false;std::string log,song,stream_track;int64_t song_start_id=-1, start_home_ns=-1, start_position_ms=0;};
Args args(int argc,char** argv){Args a;for(int i=1;i<argc;i++){
 std::string k=argv[i];if(k=="--help"){std::cerr<<"nexus-live-wasapi --host HOME_IP [--port 48790] [--seconds 30] [--volume 0.02] [--silent] [--shared-pulse] [--song SONG.f32] [--stream-track YOUTUBE_ID_OR_URL] [--song-start-id N] [--experimental-scheduler] [--log PATH]\n";std::exit(0);}
 if(k=="--silent"){a.silent=true;continue;}
 if(k=="--pipe"){a.pipe=true;continue;}
 if(k=="--probe"){a.probe=true;continue;}
 if(k=="--shared-pulse"){a.pulse=true;continue;}
 if(k=="--experimental-scheduler"){a.experimental=true;continue;}
 if(i+1>=argc)throw std::invalid_argument("Missing value: "+k);
 std::string v=argv[++i];
 if(k=="--host")a.host=v;else if(k=="--port")a.port=std::stoi(v);else if(k=="--seconds")a.seconds=std::stoi(v);else if(k=="--volume")a.volume=std::stod(v);else if(k=="--log")a.log=v;else if(k=="--song")a.song=v;else if(k=="--stream-track")a.stream_track=v;else if(k=="--song-start-id")a.song_start_id=std::stoll(v);else if(k=="--start-position-ms")a.start_position_ms=std::stoll(v);else throw std::invalid_argument("Unknown argument: "+k);
 }
 if(a.start_position_ms<0||a.start_position_ms>43200000)throw std::invalid_argument("--start-position-ms must be 0 to 43200000");
 if(a.start_position_ms>0&&a.stream_track.empty())throw std::invalid_argument("--start-position-ms requires --stream-track");
 if(!a.stream_track.empty()&&!a.song.empty())throw std::invalid_argument("--stream-track excludes --song");
 if(!a.stream_track.empty()&&a.song_start_id<0&&!a.pipe)throw std::invalid_argument("--stream-track requires --song-start-id");
 if(!a.stream_track.empty()&&(a.silent||a.pulse))throw std::invalid_argument("--stream-track excludes --silent and --shared-pulse");
 if(!a.song.empty()&&(a.silent||a.pulse))throw std::invalid_argument("--song excludes --silent and --shared-pulse");
 if(!a.song.empty()&&a.song_start_id<0)throw std::invalid_argument("--song requires --song-start-id");
 if(a.song.empty()&&a.stream_track.empty()&&a.song_start_id>=0)throw std::invalid_argument("--song-start-id requires --song");
 if(a.pipe&&(a.stream_track.empty()||a.song_start_id>=0))throw std::invalid_argument("--pipe requires --stream-track and excludes --song-start-id");
 if(a.probe)return a;
 if(a.silent&&a.pulse)throw std::invalid_argument("--silent and --shared-pulse cannot be combined");
 if(a.host.empty()||a.seconds<1||a.seconds>3600||a.volume<0||a.volume>1||a.port<1||a.port>65535)throw std::invalid_argument("Invalid/missing options");
 return a;}
}
// Set once in pipe mode, so a fatal error also reaches the adapter.
static PipeLink* g_pipe=nullptr;
int main(int argc,char**argv){try{
 auto a=args(argc,argv);
 if(a.pipe)g_pipe=new PipeLink(run);const auto machine=hostname();std::signal(SIGINT,on_stop);ComInit com;
 if(a.probe){
  ComPtr<IMMDeviceEnumerator> list;check(CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&list)),"Enumerator");
  ComPtr<IMMDevice> output;check(list->GetDefaultAudioEndpoint(eRender,eConsole,&output),"Default endpoint");
  ComPtr<IAudioClient> probe;check(output->Activate(__uuidof(IAudioClient),CLSCTX_ALL,nullptr,reinterpret_cast<void**>(probe.GetAddressOf())),"Activate");
  Format mix;check(probe->GetMixFormat(&mix.p),"GetMixFormat");
  check(probe->Initialize(AUDCLNT_SHAREMODE_SHARED,0,0,0,mix.p,nullptr),"Initialize");
  return 0;
 }
 std::vector<float> song_samples;
 if(!a.song.empty()){
  std::ifstream source(a.song,std::ios::binary|std::ios::ate);
  if(!source)throw std::runtime_error("Cannot open decoded song: "+a.song);
  const std::streamoff length=static_cast<std::streamoff>(source.tellg());
  if(length<0||length%static_cast<std::streamoff>(sizeof(float))!=0||length>static_cast<std::streamoff>(48000LL*4*60*60))throw std::runtime_error("Invalid song sample count");
  song_samples.resize(static_cast<size_t>(length)/sizeof(float));
  source.seekg(0);
  if(!source.read(reinterpret_cast<char*>(song_samples.data()),static_cast<std::streamsize>(length)))throw std::runtime_error("Unable to read decoded song");
  if(song_samples.empty())throw std::runtime_error("Song contains no samples");
 }
 if(a.log.empty()){
  SYSTEMTIME now{};GetLocalTime(&now);char filename[192]{};
  sprintf_s(filename,"nexus-m20-%s-%04d%02d%02d-%02d%02d%02d.log",machine.c_str(),now.wYear,now.wMonth,now.wDay,now.wHour,now.wMinute,now.wSecond);
  a.log=filename;
 }
 const auto folder=a.log.find_last_of("\\/");
 g_failure_log=(folder==std::string::npos?std::string():a.log.substr(0,folder+1))+"renderer-errors.log";
 if(!a.stream_track.empty())keep_failure("loading track="+a.stream_track);
 std::ofstream detail(a.log,std::ios::out|std::ios::trunc);
 if(!detail)throw std::runtime_error("Cannot open diagnostic log: "+a.log);
 detail.exceptions(std::ios::badbit);

 // Network work is on a separate thread; the render callback only copies a snapshot.
 nexus::LiveHomeClock net(a.host,a.port);net.start();
uint64_t callbacks=0,staleCallbacks=0,timeoutTotal=0;
 uint64_t experimental_callbacks=0,fallback_callbacks=0;
 int64_t last_pulse_id=-1; uint64_t pulse_frame_events=0;
 // Count every callback, not only the once-per-second telemetry snapshots.
 std::array<uint64_t,6> fallback_reasons{};
 const char* const fallback_labels[]={"syntheticClock","homeClock","timestamp","timeline","bounds","warmup"};
 auto begin=std::chrono::steady_clock::now();
 std::cerr<<"NEXUS M27 "<<machine<<" | detailed log: "<<a.log<<"\n";
 nexus::StreamingPcm streaming_pcm;
 std::unique_ptr<StreamDecoder> decoder;
 if(!a.stream_track.empty())decoder=std::make_unique<StreamDecoder>(streaming_pcm,a.stream_track);
 std::unique_ptr<nexus::ContinuousSongRenderer> song_renderer;
 // Streaming always prepares the decoder BEFORE a shared HOME playback epoch is
 // committed. Nobody can claim READY until real decoded samples exist.
 uint64_t start_command_id=0;
 if(decoder){
   auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(120);
   // The song is decoded from the beginning, so READY waits for one second past
   // the start position (less if the song ends first).
   const uint64_t start_samples=static_cast<uint64_t>(a.start_position_ms)*48;
   const uint64_t wanted=start_samples+48000;
   auto next_state=std::chrono::steady_clock::now();
   const auto report=[&](const char* state){
     g_pipe->send(std::string("{\"type\":\"state\",\"state\":\"")+state+"\",\"samples\":"+std::to_string(decoder->received_samples())
       +",\"streamDone\":"+(decoder->done()?"true":"false")+"}",true);
   };
   const auto prebuffer=[&]{
     while(run && decoder->received_samples()<wanted && !decoder->done() && std::chrono::steady_clock::now()<deadline){
       if(g_pipe&&std::chrono::steady_clock::now()>=next_state){report("loading");next_state+=std::chrono::milliseconds(500);}
       std::this_thread::sleep_for(std::chrono::milliseconds(25));
     }
   };
   prebuffer();
   if(run&&decoder->done()&&decoder->received_samples()==0){
     // Some songs give nothing through the faster client. yt-dlp's own choice
     // is slower, sometimes by several seconds, but may still play them.
     keep_failure("no audio through the visionos client; retrying with yt-dlp's default clients");
     decoder.reset();streaming_pcm.reset();
     decoder=std::make_unique<StreamDecoder>(streaming_pcm,a.stream_track,false);
     prebuffer();
   }
   if(!run)return 0;
   detail<<"STREAM_PREBUFFER samples="<<decoder->received_samples()<<" ytExit="<<decoder->yt_exit()<<" ffExit="<<decoder->ff_exit()<<"\n";detail.flush();
   if(decoder->received_samples()<48000)throw std::runtime_error("Stream prebuffer failed: less than 1 second PCM, samples="+std::to_string(decoder->received_samples())+" ytExit="+std::to_string(decoder->yt_exit())+" ffExit="+std::to_string(decoder->ff_exit()));
   if(decoder->received_samples()<wanted&&!(decoder->done()&&decoder->received_samples()>start_samples))
     throw std::runtime_error("Stream prebuffer failed: start position not reached");
   if(a.pipe){
     // Ready means decoded and with a usable clock, so a start can be honoured.
     auto wait_until=std::chrono::steady_clock::now()+std::chrono::seconds(a.seconds);
     next_state=std::chrono::steady_clock::now();
     bool committed=false;
     while(run&&!committed&&std::chrono::steady_clock::now()<wait_until){
       const bool clock_ready=nexus::usable(net.snapshot(),nexus::steady_ns());
       if(std::chrono::steady_clock::now()>=next_state){report(clock_ready?"ready":"loading");next_state=std::chrono::steady_clock::now()+std::chrono::milliseconds(clock_ready?500:100);}
       nexus::PipeCommand command;
       while(!committed&&g_pipe->take(command)){
         if(command.type==nexus::PipeCommand::Type::Hold)g_pipe->send(nexus::pipe_reply(command.id));
         else{a.start_home_ns=command.home_ns;a.start_position_ms=command.position_ms;start_command_id=command.id;committed=true;}
       }
       std::this_thread::sleep_for(std::chrono::milliseconds(10));
     }
     if(!run)return 0;
     if(!committed)throw std::runtime_error("Timed out waiting for a start");
     detail<<"START_COMMITTED id="<<a.song_start_id<<" absoluteHomeNs="<<a.start_home_ns<<"\n";detail.flush();
   }
   const auto snap=net.snapshot();const auto local=nexus::steady_ns();
   if(!nexus::usable(snap,local))throw std::runtime_error("HOME clock not ready at START commit");
   const auto home=snap.map.to_home_ns(local);
   // A start that has already passed is fine for an absolute start: the cursor
   // begins where the song should be by now. A grid start still needs lead time.
   if(a.start_home_ns<0&&home+500000000.0>=static_cast<double>(a.song_start_id*nexus::song_grid_period_ns))
     throw std::runtime_error("HOME START epoch already passed or too close: abort rather than restart at 0");
 }
 if(!a.stream_track.empty()){
   if(a.start_home_ns>=0) song_renderer=std::make_unique<nexus::ContinuousSongRenderer>(streaming_pcm,a.start_home_ns,a.volume,nexus::ContinuousSongRenderer::AbsoluteHomeStart{});
   else song_renderer=std::make_unique<nexus::ContinuousSongRenderer>(streaming_pcm,a.song_start_id,a.volume);
   song_renderer->set_start_position(static_cast<double>(a.start_position_ms)*48.0);
 }
 else song_renderer=std::make_unique<nexus::ContinuousSongRenderer>(song_samples,a.song_start_id,a.volume);
 if(!a.song.empty())std::cerr<<"Native song samples="<<song_samples.size()<<" startId="<<a.song_start_id<<" startHOMEms="<<(a.song_start_id*5000LL)<<"\n";
 begin=std::chrono::steady_clock::now();
 // The adapter sets the volume. It changes amplitude only, never the cursor.
 std::atomic<double> live_gain{g_pipe?g_pipe->gain():1.0};
 double applied_gain=1.0;
 bool held=false,fade_out=false;int64_t playing_home_ns=a.start_home_ns,playing_position_ms=a.start_position_ms;
 // For each new mute: three blocks before it, the one that caused it and eight
 // after, each as error ms / ms since the previous wake-up / queued frames.
 std::deque<std::string> gate_recent;std::string gate_trace="none",gate_capture;
 uint64_t gate_seen=0,gate_trace_mute=0,gate_capture_mute=0;int gate_remaining=0;int64_t previous_wake_ns=0;
 // The scheduled task starts its processes below normal priority, and the
 // renderer inherits that. Raise it, and let MMCSS schedule this audio thread.
 // yt-dlp and ffmpeg were started earlier and keep their priority.
 const DWORD inherited_priority=GetPriorityClass(GetCurrentProcess());
 const bool raised=SetPriorityClass(GetCurrentProcess(),HIGH_PRIORITY_CLASS)!=0;
 struct Mmcss{DWORD task=0;HANDLE handle=AvSetMmThreadCharacteristicsW(L"Pro Audio",&task);
  ~Mmcss(){if(handle)AvRevertMmThreadCharacteristics(handle);}} mmcss;
 detail<<"PRIORITY inheritedClass="<<inherited_priority<<" raised="<<raised<<" mmcss="<<(mmcss.handle!=nullptr)
       <<" mmcssError="<<(mmcss.handle?0:GetLastError())<<"\n";detail.flush();
// The output stream. It is opened only now, so a renderer that waits for its
// start holds no device. When the device is lost or the default changes, a new
// stream is opened and playback rejoins at the right place in the song.
 ComPtr<IMMDeviceEnumerator> en;check(CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&en)),"Enumerator");
uint64_t submitted_before=0;bool start_replied=false,waiting_logged=false;
const auto apply=[&](const nexus::PipeCommand& command){
  if(command.type==nexus::PipeCommand::Type::Hold){fade_out=!held;held=true;}
  else if(!held&&command.position_ms==playing_position_ms){
   // The same start, moved: the speaker's delay changed while it plays.
   song_renderer->retime(command.home_ns);playing_home_ns=command.home_ns;
  }else{
   // A new cursor over the same decoded song; the stream keeps running.
   song_renderer=std::make_unique<nexus::ContinuousSongRenderer>(streaming_pcm,command.home_ns,a.volume,nexus::ContinuousSongRenderer::AbsoluteHomeStart{});
   song_renderer->set_start_position(static_cast<double>(command.position_ms)*48.0);
   playing_home_ns=command.home_ns;playing_position_ms=command.position_ms;held=false;fade_out=false;
   // The new start counts its own mutes; drop the previous start's trace.
   gate_recent.clear();gate_capture.clear();gate_trace="none";
   gate_seen=0;gate_trace_mute=0;gate_remaining=0;previous_wake_ns=0;
  }
  g_pipe->send(nexus::pipe_reply(command.id));
};
const auto reply_to_start=[&]{if(!start_replied&&g_pipe)g_pipe->send(nexus::pipe_reply(start_command_id));start_replied=true;};
// A fresh cursor for the same start: it lands where the song should be by now.
const auto rejoin=[&]{
 song_renderer=std::make_unique<nexus::ContinuousSongRenderer>(streaming_pcm,playing_home_ns,a.volume,nexus::ContinuousSongRenderer::AbsoluteHomeStart{});
 song_renderer->set_start_position(static_cast<double>(playing_position_ms)*48.0);
 applied_gain=0;fade_out=false;previous_wake_ns=0;
 gate_recent.clear();gate_capture.clear();gate_trace="none";gate_seen=0;gate_trace_mute=0;gate_remaining=0;
};
const bool can_reopen=!a.stream_track.empty()&&a.start_home_ns>=0;
while(run && std::chrono::steady_clock::now()-begin<std::chrono::seconds(a.seconds)){
 uint64_t submitted=0;
 try{
  ComPtr<IMMDevice> dev;check(en->GetDefaultAudioEndpoint(eRender,eConsole,&dev),"Default endpoint");const auto device_name=endpoint_name(dev.Get());
 ComPtr<IAudioClient> client;check(dev->Activate(__uuidof(IAudioClient),CLSCTX_ALL,nullptr,reinterpret_cast<void**>(client.GetAddressOf())),"Activate");
 Format fmt;check(client->GetMixFormat(&fmt.p),"GetMixFormat");
 bool f32=fmt.p->wFormatTag==WAVE_FORMAT_IEEE_FLOAT&&fmt.p->wBitsPerSample==32;
 if(fmt.p->wFormatTag==WAVE_FORMAT_EXTENSIBLE&&fmt.p->cbSize>=22){auto* e=reinterpret_cast<WAVEFORMATEXTENSIBLE*>(fmt.p);f32=(e->SubFormat==KSDATAFORMAT_SUBTYPE_IEEE_FLOAT&&fmt.p->wBitsPerSample==32);}
 if(!f32||!fmt.p->nChannels||fmt.p->nBlockAlign!=fmt.p->nChannels*4)throw std::runtime_error("Only float32 Windows shared mix format currently supported");
 // The song is 48 kHz. For another device rate, Windows converts.
 DWORD stream_flags=AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
 if(fmt.p->nSamplesPerSec!=48000){
  fmt.p->nSamplesPerSec=48000;fmt.p->nAvgBytesPerSec=48000*fmt.p->nBlockAlign;
  stream_flags|=AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM|AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
 }
 UINT32 rate=fmt.p->nSamplesPerSec;UINT32 channels=fmt.p->nChannels;
 check(client->Initialize(AUDCLNT_SHAREMODE_SHARED,stream_flags,0,0,fmt.p,nullptr),"Initialize");
 UINT32 buffer=0;check(client->GetBufferSize(&buffer),"GetBufferSize");
 Event event{CreateEventW(nullptr,FALSE,FALSE,nullptr)};if(!event.h)throw std::runtime_error("CreateEvent");check(client->SetEventHandle(event.h),"SetEventHandle");
 ComPtr<IAudioRenderClient> render;check(client->GetService(IID_PPV_ARGS(&render)),"RenderClient");
 ComPtr<IAudioClock> clock;check(client->GetService(IID_PPV_ARGS(&clock)),"AudioClock");
 ComPtr<IAudioClock2> clock2;HRESULT clock2hr=clock.As(&clock2);
 // Prime the initial buffer silently, avoiding falsely claiming it is already on HOME time.
 BYTE* p{};check(render->GetBuffer(buffer,&p),"Prime");check(render->ReleaseBuffer(buffer,AUDCLNT_BUFFERFLAGS_SILENT),"Prime release");
 submitted=buffer;
 const std::wstring device_id=endpoint_id(dev.Get());
 uint64_t consecutiveTimeouts=0,previous_recalibrations=0;bool default_changed=false;
 auto next_log=std::chrono::steady_clock::now();auto next_console=next_log;
 nexus::DeviceClockObserver device_observer;
 nexus::StreamFrameCorrelator frame_correlator;
 nexus::PlaybackTimeline timeline;
 nexus::TimestampAlignment timestamp_alignment;
 nexus::ExperimentalScheduler experimental(a.experimental);
 nexus::TimelineConfidenceHysteresis timeline_hysteresis;
 nexus::SchedulerDecision last_decision;
 LARGE_INTEGER qpc_freq{};if(!QueryPerformanceFrequency(&qpc_freq)||qpc_freq.QuadPart<=0)throw std::runtime_error("QPC frequency unavailable");
 UINT64 stream_frequency=0;check(clock->GetFrequency(&stream_frequency),"StreamClockFrequency");
 detail<<"NEXUS LIVE WASAPI M28 0.28.0 machine="<<machine<<"\n"<<"machine="<<machine<<" device=\""<<device_name<<"\" host="<<a.host<<":"<<a.port<<" rate="<<rate<<" channels="<<channels<<" bufferFrames="<<buffer<<" clock2="<<(SUCCEEDED(clock2hr)?"yes":"no")<<" scheduler="<<(a.experimental?"experimental-opt-in":"legacy-default")<<" mode="<<(a.silent?"silent":(a.pulse?"HOME-grid-shared-pulse":(!a.song.empty()?"HOME-grid-continuous-song":(!a.stream_track.empty()?"HOME-grid-stream":"HOME-grid-soft-chime"))))<<"\n";
 Session session{client.Get(),false};session.start();
 waiting_logged=false;
 reply_to_start();
 while(run && !default_changed && std::chrono::steady_clock::now()-begin<std::chrono::seconds(a.seconds)){
  DWORD w=WaitForSingleObject(event.h,250);
  if(w==WAIT_FAILED)throw std::runtime_error("WASAPI event wait failed");
  if(w==WAIT_TIMEOUT){++consecutiveTimeouts;++timeoutTotal;if(consecutiveTimeouts>=8)throw AudioError(AUDCLNT_E_DEVICE_INVALIDATED,"WASAPI callback stalled >=2 s");continue;}
  consecutiveTimeouts=0;
  UINT32 padding=0;check(client->GetCurrentPadding(&padding),"Padding");
  if(padding>buffer)throw std::runtime_error("Invalid padding");
  UINT32 fill=buffer-padding;
  const uint64_t submitted_at_padding=submitted;
  // Sample stream clock adjacent to GetCurrentPadding, BEFORE queueing new PCM.
  UINT64 stream_sample{},stream_qpc{};
  HRESULT stream_sample_hr=clock->GetPosition(&stream_sample,&stream_qpc);
  if(SUCCEEDED(stream_sample_hr)) {
   frame_correlator.add(submitted_at_padding,padding,stream_sample,stream_frequency,stream_qpc,rate);
   timeline.add(submitted_at_padding,padding,stream_sample,stream_frequency,stream_qpc,rate);
   LARGE_INTEGER callback_qpc{};if(QueryPerformanceCounter(&callback_qpc)){
    const uint64_t callback_100ns=static_cast<uint64_t>((static_cast<long double>(callback_qpc.QuadPart)*10000000.0L)/qpc_freq.QuadPart);
    timestamp_alignment.add(stream_sample,stream_frequency,stream_qpc,callback_100ns,submitted_at_padding,padding,rate);
   }
  }
  const int64_t sampled_local_ns=nexus::steady_ns();
  // Provisional output estimate: padding/rate from callback-time snapshot.
  // This is NOT a calibrated WASAPI hardware-output/QPC correlation.
  auto snap=net.snapshot();bool valid=nexus::usable(snap,sampled_local_ns);
  if(!valid)++staleCallbacks;
  const auto current_stats=timeline.stats();
  const double current_prediction=(SUCCEEDED(stream_sample_hr)&&current_stats.ready)?
      timeline.predict_consumed(stream_sample,stream_frequency,rate):-1.0;
  const auto current_confidence=timeline_hysteresis.update(current_stats,current_prediction,submitted_at_padding,padding);
  const auto current_alignment=timestamp_alignment.stats();
  const auto decision=experimental.update(current_confidence,current_prediction,submitted_at_padding,padding,
      rate,valid,SUCCEEDED(stream_sample_hr)&&current_alignment.ready,current_alignment.sample_age_us,current_stats.calibration_epoch,
      std::abs(current_stats.offset_frames)>0.5);
  last_decision=decision;
  if(decision.calibrated)++experimental_callbacks;
  else if(a.experimental){
   ++fallback_callbacks;
   if(std::strcmp(decision.reason,"fallback-synthetic-clock")==0)++fallback_reasons[0];
   else if(std::strcmp(decision.reason,"fallback-home-clock")==0)++fallback_reasons[1];
   else if(std::strcmp(decision.reason,"fallback-timestamp")==0)++fallback_reasons[2];
   else if(std::strcmp(decision.reason,"fallback-timeline")==0)++fallback_reasons[3];
   else if(std::strcmp(decision.reason,"fallback-bounds")==0)++fallback_reasons[4];
   else ++fallback_reasons[5];
  }
  if(fill){BYTE* raw{};check(render->GetBuffer(fill,&raw),"GetBuffer");
   auto* dst=reinterpret_cast<float*>(raw);
   nexus::PipeCommand command;
   if(g_pipe)live_gain.store(g_pipe->gain());
   if(g_pipe&&g_pipe->take(command)){
    apply(command);
   }
   if(!a.song.empty()||!a.stream_track.empty()){
    const double first_local_ns=static_cast<double>(sampled_local_ns)+(decision.active_queue_frames*1e9/rate);
    const double first_home_ns=valid?snap.map.to_home_ns(static_cast<int64_t>(first_local_ns)):0.0;
    if(held&&!fade_out)std::fill_n(dst,static_cast<size_t>(fill)*channels,0.0f);
    else{
     song_renderer->render(dst,fill,channels,first_home_ns,valid&&!a.silent);
     const auto s=song_renderer->stats();
     std::ostringstream sample;sample<<std::fixed<<std::setprecision(2)<<s.block_error_ms<<'/'
       <<(previous_wake_ns?(sampled_local_ns-previous_wake_ns)/1e6:0.0)<<'/'<<padding;
     if(s.gate_mutes<gate_seen)gate_seen=0; // a new start has a new cursor
     if(s.gate_mutes>gate_seen){
      gate_seen=s.gate_mutes;
      if(!gate_remaining){gate_capture.clear();for(const auto& x:gate_recent)gate_capture+=x+",";gate_capture_mute=s.gate_mutes;gate_remaining=9;}
     }
     if(gate_remaining){
      gate_capture+=sample.str();
      if(--gate_remaining){gate_capture+=",";}
      else{gate_trace=gate_capture;gate_trace_mute=gate_capture_mute;detail<<"GATE mute="<<gate_trace_mute<<" startHomeNs="<<playing_home_ns<<" trace="<<gate_trace<<"\n";}
     }
     gate_recent.push_back(sample.str());if(gate_recent.size()>3)gate_recent.pop_front();
    }
    previous_wake_ns=sampled_local_ns;
    if(fade_out){
     // Ramp the last block down, so a pause does not click.
     for(UINT32 i=0;i<fill;i++)for(UINT32 c=0;c<channels;c++)dst[static_cast<size_t>(i)*channels+c]*=1.0f-static_cast<float>(i+1)/static_cast<float>(fill);
     fade_out=false;
    }
    // Linear interpolation prevents clicks when HOME changes volume/mute.
    const double target=live_gain.load();
    const double step=(target-applied_gain)/std::max<UINT32>(1,fill);
    for(UINT32 i=0;i<fill;i++){
      const float gain=static_cast<float>(applied_gain+step*(i+1));
      for(UINT32 c=0;c<channels;c++)dst[static_cast<size_t>(i)*channels+c]*=gain;
    }
    applied_gain=target;
   }
   for(UINT32 i=0;i<fill;i++){
    if(!a.song.empty()||!a.stream_track.empty())continue; // The song renderer owns all frames, including HOME-clock holdover.
    const double local_out_ns=static_cast<double>(sampled_local_ns)+((decision.active_queue_frames+static_cast<double>(i))*1e9/rate);
    const double home_ns=valid?snap.map.to_home_ns(static_cast<int64_t>(local_out_ns)):0.0;
    const int64_t pulse_home_ns=(valid && std::isfinite(home_ns) && home_ns>=0.0 && home_ns<static_cast<double>(INT64_MAX))?static_cast<int64_t>(home_ns):-1;
    if(a.pulse && pulse_home_ns>=0 && pulse_home_ns%nexus::pulse_period_ns<nexus::pulse_length_ns){
     const auto id=nexus::pulse_id(pulse_home_ns);
     if(id!=last_pulse_id){
      last_pulse_id=id; ++pulse_frame_events;
      detail<<"PULSE_SCHEDULED machine="<<machine<<" id="<<id<<" homeNs="<<pulse_home_ns<<" submittedFrame="<<(submitted+i)<<" queueFrames="<<decision.active_queue_frames<<" clockUs="<<(valid?snap.map.uncertainty_ns/1000.0:-1.0)<<" calibrated="<<decision.calibrated<<"\n";
     }
    }
    float v=0.0f;
    if(valid&&!a.silent){
     if(!a.song.empty()||!a.stream_track.empty())continue; // Song PCM was rendered continuously above, once per block.
     else v=static_cast<float>(a.pulse?nexus::shared_pulse(pulse_home_ns,a.volume):nexus::soft_chime_at_home_ns(home_ns,a.volume));
    }
    for(UINT32 ch=0;ch<channels;ch++)dst[static_cast<size_t>(i)*channels+ch]=v;
   }
   check(render->ReleaseBuffer(fill,(!a.silent&& (valid||((!a.song.empty()||!a.stream_track.empty())&&song_renderer->stats().started)))?0:AUDCLNT_BUFFERFLAGS_SILENT),"ReleaseBuffer");submitted+=fill;
  }
  ++callbacks;
  // Correlated device timestamp sampled on every render callback, not at 1 Hz.
  // Observer is diagnostics-only: device position != submitted PCM frame index.
  UINT64 devicepos{},deviceqpc{};
  HRESULT hr2=clock2?clock2->GetDevicePosition(&devicepos,&deviceqpc):E_NOINTERFACE;
  if(SUCCEEDED(hr2))device_observer.add(devicepos,deviceqpc);
  if(std::chrono::steady_clock::now()>=next_log){
   UINT64 streampos{},streamqpc{};
   HRESULT hr=clock->GetPosition(&streampos,&streamqpc);
   auto device_stats=device_observer.stats(static_cast<double>(rate));
   auto frame_stats=frame_correlator.stats(rate);
   auto timeline_stats=timeline.stats();
   auto timeline_prediction=(SUCCEEDED(stream_sample_hr)&&timeline_stats.ready)?timeline.predict_consumed(stream_sample,stream_frequency,rate):-1.0;
   auto timeline_confidence=current_confidence;
   auto shadow=nexus::compare_shadow(timeline_confidence,timeline_prediction,submitted_at_padding,padding,rate);
   auto alignment=timestamp_alignment.stats();
   FILETIME utc{};GetSystemTimeAsFileTime(&utc);
   const uint64_t utc_filetime_100ns=(static_cast<uint64_t>(utc.dwHighDateTime)<<32)|utc.dwLowDateTime;
   detail<<std::fixed<<std::setprecision(3)<<"TELEMETRY utcFiletime100ns="<<utc_filetime_100ns<<" machine="<<machine<<" callbacks="<<callbacks<<" submitted="<<submitted<<" padding="<<padding
    <<" clockReady="<<valid<<" accepted="<<snap.accepted<<" rejected="<<snap.rejected<<" clockSendFailure="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::SendFailure)]
    <<" clockReceiveTimeout="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::ReceiveTimeout)]
    <<" clockReceiveFailure="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::ReceiveFailure)]
    <<" clockWrongSender="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::WrongSender)]
    <<" clockMalformed="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::Malformed)]
    <<" clockWrongMagic="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::WrongMagic)]
    <<" clockLateReply="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::LateReply)]
    <<" clockRecoveredAfterLate="<<snap.recovered_after_late
    <<" clockWrongId="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::WrongId)]
    <<" clockWrongEcho="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::WrongEcho)]
    <<" clockEstimatorRejected="<<snap.reasons[static_cast<size_t>(nexus::ClockReplyStatus::EstimatorRejected)]
    <<" clockLastStatus="<<nexus::clock_reply_status_name(snap.last_status)
    <<" clockFailureStreak="<<snap.last_failure_streak
    <<" clockMaxFailureStreak="<<snap.longest_failure_streak
    <<" staleCallbacks="<<staleCallbacks
    <<" estimatedUncertaintyMs="<<(valid?snap.map.uncertainty_ns/1e6:-1)<<" ratePpm="<<(valid?snap.map.rate_ppm:0)
    <<" deviceClock2="<<(SUCCEEDED(hr2)?"ok":"unavailable")<<" streamClock="<<(SUCCEEDED(hr)?"ok":"error")
    <<" eventTimeouts="<<timeoutTotal
    <<" outputEstimate=padding-plus-callback (uncalibrated)"
    <<" estimatedHeadHomePhaseMs="<<(valid?nexus::signed_phase_ms(snap.map.to_home_ns(sampled_local_ns+static_cast<int64_t>(static_cast<double>(padding)*1e9/rate)),2'000'000'000.0):-1.0)
    <<" deviceObserverReady="<<device_stats.ready
    <<" deviceObservedHz="<<(device_stats.ready?device_stats.measured_rate_hz:0.0)
    <<" deviceRateDeltaPpmVsMix="<<(device_stats.ready?device_stats.rate_error_ppm:0.0)
    <<" deviceTimestampRmsUs="<<(device_stats.ready?device_stats.residual_rms_us:-1.0)
    <<" deviceTimestampPeakUs="<<(device_stats.ready?device_stats.residual_peak_us:-1.0)
    <<" deviceDiscontinuities="<<device_stats.discontinuities
    <<" streamFrameCorrelationReady="<<frame_stats.ready
    <<" streamFrameRateHz="<<frame_stats.observed_stream_rate_hz
    <<" streamFrameRateDeltaPpm="<<frame_stats.stream_rate_delta_ppm
    <<" streamFrameOffsetFrames="<<frame_stats.offset_frames
    <<" streamFrameOffsetRms="<<frame_stats.offset_rms_frames
    <<" streamFrameOffsetPeak="<<frame_stats.offset_peak_frames
    <<" streamFrameDriftFrames="<<frame_stats.offset_drift_frames
    <<" timelineReady="<<timeline_stats.ready
    <<" timelineOffsetFrames="<<timeline_stats.offset_frames
    <<" timelineJitterRmsFrames="<<timeline_stats.jitter_rms_frames
    <<" timelineWindowSamples="<<timeline_stats.window_samples
    <<" timelineOutliers="<<timeline_stats.outliers
    <<" timelineResets="<<timeline_stats.resets
    <<" timelineCalibrationEpoch="<<timeline_stats.calibration_epoch
    <<" timelineRecalibrations="<<timeline_stats.recalibrations
    <<" timelineShiftCandidateSamples="<<timeline_stats.shift_candidate_samples
    <<" timelinePredictedConsumedFrames="<<timeline_prediction
    <<" timelineDiagnosticConfident="<<timeline_confidence.ready
    <<" timelineConfidenceReason="<<timeline_confidence.reason
    <<" timelineHysteresisAdmitted="<<timeline_hysteresis.admitted()
    <<" timelinePaddingErrorFrames="<<timeline_confidence.padding_error_frames
    <<" timelinePaddingErrorMs="<<(timeline_confidence.padding_error_frames*1000.0/rate)
    <<" timestampAlignReady="<<alignment.ready
    <<" timestampSampleAgeUs="<<alignment.sample_age_us
    <<" timestampSampleAgeRmsUs="<<alignment.age_rms_us
    <<" timestampProjectedConsumed="<<alignment.projected_consumed_frames
    <<" timestampVsPaddingFrames="<<alignment.disagreement_frames
    <<" timestampVsPaddingRmsFrames="<<alignment.disagreement_rms_frames
    <<" timestampResets="<<alignment.resets
    <<" timestampRejected="<<alignment.rejected
    <<" fallbackSyntheticClock="<<fallback_reasons[0]
    <<" fallbackHomeClock="<<fallback_reasons[1]
    <<" fallbackTimestamp="<<fallback_reasons[2]
    <<" fallbackTimeline="<<fallback_reasons[3]
    <<" fallbackBounds="<<fallback_reasons[4]
    <<" fallbackWarmup="<<fallback_reasons[5]
    <<" streamSamples="<<(decoder?decoder->received_samples():0)
    <<" streamDone="<<(decoder?decoder->done():false)
    <<" ytExit="<<(decoder?decoder->yt_exit():0)
    <<" ffExit="<<(decoder?decoder->ff_exit():0)
    <<" songCursorFrames="<<song_renderer->stats().position_frames
    <<" songPhaseErrorMs="<<song_renderer->stats().phase_error_ms
    <<" songRateCorrectionPpm="<<song_renderer->stats().correction_ppm
    <<" songCorrectionBlocks="<<song_renderer->stats().corrections
    <<" songClockMissingBlocks="<<song_renderer->stats().clock_missing
    <<" songHoldoverBlocks="<<song_renderer->stats().holdover_blocks
    <<" songRecoveryBlocks="<<song_renderer->stats().recovery_blocks
    <<" songLargeErrorBlocks="<<song_renderer->stats().large_error_blocks
    <<" songClockHoldover="<<song_renderer->stats().clock_holdover
    <<" songStarted="<<(!held&&song_renderer->stats().started)
    <<" startHomeNs="<<playing_home_ns
    <<" gateMuted="<<song_renderer->stats().muted
    <<" gateMutes="<<song_renderer->stats().gate_mutes
    <<" liveGain="<<live_gain.load()
    <<" appliedGain="<<applied_gain
    <<" songPeakErrorMs="<<song_renderer->stats().peak_error_ms
    <<" gateTraceMute="<<gate_trace_mute
    <<" gateTrace="<<gate_trace
    <<" transportHeld="<<held
    <<" schedulerMode="<<last_decision.reason
    <<" schedulerCalibrated="<<last_decision.calibrated
    <<" schedulerDeltaFrames="<<last_decision.difference_frames
    <<" schedulerExperimentalCallbacks="<<experimental_callbacks
    <<" schedulerFallbackCallbacks="<<fallback_callbacks
    <<" shadowValid="<<shadow.valid
    <<" shadowReason="<<shadow.reason
    <<" shadowQueueFrames="<<shadow.shadow_queue_frames
    <<" shadowVsPaddingFrames="<<shadow.disagreement_frames
    <<" shadowVsPaddingMs="<<shadow.disagreement_ms
    <<" streamFrameResets="<<frame_stats.resets
    <<" streamFrameRejected="<<frame_stats.rejected
    <<" deviceFrames="<<(SUCCEEDED(hr2)?std::to_string(devicepos):"unavailable")
    <<" deviceQpc100ns="<<(SUCCEEDED(hr2)?std::to_string(deviceqpc):"unavailable")
    <<"\n";
   if(g_pipe){
    const auto s=song_renderer->stats();
    std::ostringstream m;m<<std::fixed<<std::setprecision(3)
     <<"{\"type\":\"telemetry\",\"startHomeNs\":\""<<playing_home_ns<<"\",\"submittedFrames\":"<<(submitted_before+submitted)
     <<",\"cursorFrames\":"<<s.position_frames<<",\"started\":"<<((!held&&s.started)?"true":"false")<<",\"held\":"<<(held?"true":"false")
     <<",\"clockReady\":"<<(valid?"true":"false")<<",\"samples\":"<<(decoder?decoder->received_samples():0)
     <<",\"streamDone\":"<<((decoder&&decoder->done())?"true":"false")<<",\"ytExit\":"<<(decoder?decoder->yt_exit():0)<<",\"ffExit\":"<<(decoder?decoder->ff_exit():0)
     <<",\"errorMs\":"<<s.phase_error_ms<<",\"peakErrorMs\":"<<s.peak_error_ms<<",\"muted\":"<<(s.muted?"true":"false")
     <<",\"muteReason\":\""<<s.mute_reason<<"\",\"mutes\":"<<s.gate_mutes<<",\"liveGain\":"<<live_gain.load()<<",\"appliedGain\":"<<applied_gain
     <<",\"traceMute\":"<<gate_trace_mute<<",\"trace\":\""<<gate_trace<<"\"}";
    g_pipe->send(m.str(),true);
    song_renderer->reset_peak();
   }
   if(timeline_stats.recalibrations>previous_recalibrations){
    std::cerr<<"RECALIBRATED epoch="<<timeline_stats.calibration_epoch<<" offset="<<std::fixed<<std::setprecision(1)<<timeline_stats.offset_frames<<" frames\n";
    previous_recalibrations=timeline_stats.recalibrations;
   }
   if(std::chrono::steady_clock::now()>=next_console){
    std::cerr<<"STATUS "<<std::fixed<<std::setprecision(0)<<std::chrono::duration<double>(std::chrono::steady_clock::now()-begin).count()<<"s"
      <<" | clock="<<(valid?"ready":"waiting")<<" ("<<snap.accepted<<"/"<<snap.rejected<<")"
      <<" | timeline="<<(timeline_confidence.ready?"ready":timeline_confidence.reason)
      <<" | experimental="<<experimental_callbacks<<" fallback="<<fallback_callbacks
      <<" | timeouts="<<timeoutTotal<<"\n";
    next_console=std::chrono::steady_clock::now()+std::chrono::seconds(5);
   }
   // Headphones or remote desktop can change the default device while the old
   // one still works. Playback follows the default.
   ComPtr<IMMDevice> current;
   if(SUCCEEDED(en->GetDefaultAudioEndpoint(eRender,eConsole,&current))&&endpoint_id(current.Get())!=device_id)default_changed=true;
   next_log=std::chrono::steady_clock::now()+std::chrono::seconds(1);
  }
 }
 if(!default_changed||!can_reopen){session.stop();break;}
 detail<<"AUDIO_REOPEN reason=default-device-changed\n";detail.flush();
 }catch(const AudioError& lost){
  if(!can_reopen||!device_lost(lost.hr))throw;
  if(!waiting_logged){keep_failure(std::string("audio output lost, reopening: ")+lost.what());detail<<"AUDIO_REOPEN reason=\""<<lost.what()<<"\"\n";detail.flush();waiting_logged=true;}
  // Commands still work without a device, and the adapter is told we are alive.
  reply_to_start();
  if(g_pipe){
   nexus::PipeCommand command;while(g_pipe->take(command))apply(command);
   g_pipe->send("{\"type\":\"waitingForDevice\"}",true);
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(250));
 }
 submitted_before+=submitted;
 rejoin();
}
 net.stop();detail<<"STOPPED CLEANLY machine="<<machine<<" callbacks="<<callbacks<<" staleCallbacks="<<staleCallbacks<<" eventTimeouts="<<timeoutTotal<<" schedulerExperimentalCallbacks="<<experimental_callbacks<<" schedulerFallbackCallbacks="<<fallback_callbacks<<" pulseEvents="<<pulse_frame_events<<"\n";
 if(a.experimental){
  detail<<"FALLBACK_BREAKDOWN machine="<<machine;
  for(size_t i=0;i<fallback_reasons.size();++i) detail<<" "<<fallback_labels[i]<<"="<<fallback_reasons[i];
  detail<<"\n";
 }
 detail.flush();
 if(!detail)throw std::runtime_error("Unable to flush diagnostic log");
 std::cerr<<"DONE callbacks="<<callbacks<<" experimental="<<experimental_callbacks<<" fallback="<<fallback_callbacks<<" timeouts="<<timeoutTotal<<" | log="<<a.log<<"\n";
 if(g_pipe)g_pipe->flush();
 return 0;
 }catch(const std::exception&e){keep_failure(std::string("ERROR ")+e.what());std::cerr<<"ERROR "<<e.what()<<"\n";
 if(g_pipe){g_pipe->send(std::string("{\"type\":\"error\",\"message\":\"")+nexus::pipe_escape(e.what())+"\"}");g_pipe->flush();}
 return 1;}}
