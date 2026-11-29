#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <avrt.h>
#include <ksmedia.h>
#include <wrl/client.h>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>
#include <atomic>
#include <csignal>
#include <algorithm>
#include <memory>
#pragma comment(lib, "avrt.lib")
using Microsoft::WRL::ComPtr;
static std::atomic<bool> running{true};
static void on_sigint(int) { running.store(false); }
static void check(HRESULT hr, const char* where) {
 if (FAILED(hr)) { char buf[160]; sprintf_s(buf,"%s HRESULT=0x%08lX",where,static_cast<unsigned long>(hr)); throw std::runtime_error(buf); }
}
static double qpc_ms() { LARGE_INTEGER f{},t{}; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&t); return double(t.QuadPart)*1000.0/double(f.QuadPart); }
struct CoInit { CoInit(){check(CoInitializeEx(nullptr,COINIT_MULTITHREADED),"CoInitializeEx");} ~CoInit(){CoUninitialize();} };
struct Handle { HANDLE h=nullptr; ~Handle(){if(h)CloseHandle(h);} };
struct AudioSession {
 IAudioClient* client=nullptr;
 bool started=false;
 ~AudioSession() noexcept { if(started && client) client->Stop(); }
 void start(){ check(client->Start(),"Start"); started=true; }
 void stop(){ if(started){ HRESULT hr=client->Stop(); started=false; check(hr,"Stop"); } }
};
struct CoMem { WAVEFORMATEX* p=nullptr; ~CoMem(){if(p)CoTaskMemFree(p);} };
struct Args { int seconds=30; double hz=880,volume=0.08; bool mute=true; };
static Args parse(int argc,char**argv){Args a;for(int i=1;i<argc;i++){
 std::string v=argv[i]; if(v=="--help"||v=="-h"){std::cout<<"nexus-audio 0.1.1 WASAPI timing milestone\n--seconds N (1..300) --tone (audible 40ms tone once per second) --hz F --volume F (0..0.2)\nDefault output is SILENCE. Ctrl+C stops. No network, HOME changes or permanent processes.\n";std::exit(0);}
 if(v=="--tone")a.mute=false;
 else if((v=="--seconds"||v=="--hz"||v=="--volume")&&i+1<argc){double n=std::stod(argv[++i]);if(v=="--seconds")a.seconds=int(n);else if(v=="--hz")a.hz=n;else a.volume=n;}
 else throw std::runtime_error("Unknown/missing argument: "+v);
 }if(a.seconds<1||a.seconds>300||a.hz<50||a.hz>10000||a.volume<0||a.volume>0.2)throw std::runtime_error("Argument outside safe range");return a;}
int main(int argc,char**argv) {
 try {
  const Args args=parse(argc,argv); std::signal(SIGINT,on_sigint); CoInit co;
  ComPtr<IMMDeviceEnumerator> en;check(CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&en)),"DeviceEnumerator");
  ComPtr<IMMDevice> device;check(en->GetDefaultAudioEndpoint(eRender,eConsole,&device),"Default endpoint");
  ComPtr<IAudioClient> client;check(device->Activate(__uuidof(IAudioClient),CLSCTX_ALL,nullptr,reinterpret_cast<void**>(client.GetAddressOf())),"Activate audio client");
  CoMem fmt;check(client->GetMixFormat(&fmt.p),"GetMixFormat");
  bool floating=false; if(fmt.p->wFormatTag==WAVE_FORMAT_IEEE_FLOAT && fmt.p->wBitsPerSample==32) floating=true;
  if(fmt.p->wFormatTag==WAVE_FORMAT_EXTENSIBLE && fmt.p->cbSize>=22){auto *e=reinterpret_cast<WAVEFORMATEXTENSIBLE*>(fmt.p);floating=(e->SubFormat==KSDATAFORMAT_SUBTYPE_IEEE_FLOAT && e->Format.wBitsPerSample==32);}
  if(!floating)throw std::runtime_error("This milestone requires a floating-point 32-bit shared-mode Windows mix format. Set default format to float or wait for PCM converter.");
  const UINT32 rate=fmt.p->nSamplesPerSec; const UINT32 channels=fmt.p->nChannels;
  if(channels==0||fmt.p->nBlockAlign != channels*4)throw std::runtime_error("Unsupported mix format layout");
  check(client->Initialize(AUDCLNT_SHAREMODE_SHARED,AUDCLNT_STREAMFLAGS_EVENTCALLBACK,0,0,fmt.p,nullptr),"Initialize WASAPI shared event");
  UINT32 frames=0;check(client->GetBufferSize(&frames),"GetBufferSize");
  Handle event{CreateEventW(nullptr,FALSE,FALSE,nullptr)};if(!event.h)throw std::runtime_error("CreateEvent failed");check(client->SetEventHandle(event.h),"SetEventHandle");
  ComPtr<IAudioRenderClient> render;check(client->GetService(IID_PPV_ARGS(&render)),"RenderClient");
  ComPtr<IAudioClock> clock;check(client->GetService(IID_PPV_ARGS(&clock)),"AudioClock");
  ComPtr<IAudioClock2> clock2; HRESULT clock2result=clock.As(&clock2);
  UINT64 frequency=0;check(clock->GetFrequency(&frequency),"GetFrequency");
  if(!frequency)throw std::runtime_error("AudioClock returned zero frequency");
  AudioSession session{client.Get(),false};
  // Prime with silence to keep the audio device active before emitting any test samples.
  BYTE* ptr=nullptr;check(render->GetBuffer(frames,&ptr),"Prime GetBuffer");check(render->ReleaseBuffer(frames,AUDCLNT_BUFFERFLAGS_SILENT),"Prime silence");
  UINT64 written=frames; const double begin=qpc_ms();
  std::cout<<"NEXUS_NATIVE_AUDIO 0.1.1\n"<<"backend=WASAPI_shared_event sampleRate="<<rate<<" channels="<<channels<<" bufferFrames="<<frames<<" clockFrequency="<<frequency<<" clock2="<<(SUCCEEDED(clock2result)?"yes":"no")<<" output="<<(args.mute?"silence":"pulse")<<"\n";
  session.start();
  auto fill=[&](UINT32 amount) {
   BYTE* data=nullptr;check(render->GetBuffer(amount,&data),"Render GetBuffer");
   if(args.mute){check(render->ReleaseBuffer(amount,AUDCLNT_BUFFERFLAGS_SILENT),"Render silence");written+=amount;return;}
   float* out=reinterpret_cast<float*>(data);
   for(UINT32 i=0;i<amount;i++){
    UINT64 f=written+i; UINT32 within=UINT32(f%rate); double sample=0;
    if(within < rate/25){double envelope=std::sin(3.141592653589793*double(within)/double(rate/25)); sample=args.volume*envelope*std::sin(6.283185307179586*args.hz*double(within)/double(rate));}
    for(UINT32 c=0;c<channels;c++)out[i*channels+c]=float(sample);
   }
   check(render->ReleaseBuffer(amount,0),"Render release");written+=amount;
  };
  double nextLog=begin;UINT64 firstDevicePos=0;bool haveFirst=false;UINT64 callbacks=0;
  UINT64 timeouts=0; UINT32 consecutiveTimeouts=0; UINT64 maxCallbackGapUs=0;
  double lastCallbackMs=qpc_ms();
  while(running.load() && qpc_ms()-begin < args.seconds*1000.0){
   DWORD wait=WaitForSingleObject(event.h,250);
   if(wait==WAIT_FAILED)throw std::runtime_error("WaitForSingleObject failed");
   if(wait==WAIT_TIMEOUT){
    ++timeouts; ++consecutiveTimeouts;
    if(consecutiveTimeouts>=8) throw std::runtime_error("No WASAPI render event for 2 seconds; stopped to avoid silent starvation");
   } else if(wait==WAIT_OBJECT_0){
    const double callbackMs=qpc_ms();
    const auto gapUs=static_cast<UINT64>(std::max(0.0,(callbackMs-lastCallbackMs)*1000.0));
    maxCallbackGapUs=std::max(maxCallbackGapUs,gapUs);
    lastCallbackMs=callbackMs;consecutiveTimeouts=0;
    UINT32 padding=0;check(client->GetCurrentPadding(&padding),"GetCurrentPadding");
    if(padding>frames)throw std::runtime_error("Padding > buffer size");
    if(frames-padding)fill(frames-padding);callbacks++;
   } else throw std::runtime_error("Unexpected audio event wait status");
   double now=qpc_ms();if(now>=nextLog){
    UINT64 devFrames=0,devQpc100ns=0,unitPos=0,unitQpc100ns=0;
    HRESULT hr2=clock2?clock2->GetDevicePosition(&devFrames,&devQpc100ns):E_NOINTERFACE;
    HRESULT hr=clock->GetPosition(&unitPos,&unitQpc100ns);
    UINT32 padding=0;check(client->GetCurrentPadding(&padding),"Telemetry padding");
    if(SUCCEEDED(hr2)&&!haveFirst){firstDevicePos=devFrames;haveFirst=true;}
    std::cout<<std::fixed<<std::setprecision(3)<<"TELEMETRY qpcMs="<<now<<" elapsedMs="<<(now-begin)<<" writtenFrames="<<written<<" paddingFrames="<<padding<<" renderCallbacks="<<callbacks<<" eventTimeouts="<<timeouts<<" maxCallbackGapUs="<<maxCallbackGapUs;
    if(SUCCEEDED(hr2))std::cout<<" deviceFrames="<<devFrames<<" deviceQpcMs="<<(double(devQpc100ns)/10000.0)<<" deviceDeltaFrames="<<(devFrames>=firstDevicePos ? (devFrames-firstDevicePos):0);
    else std::cout<<" deviceClockUnavailable=0x"<<std::hex<<static_cast<unsigned long>(hr2)<<std::dec;
    if(SUCCEEDED(hr))std::cout<<" streamClockUnits="<<unitPos<<" streamQpcMs="<<(double(unitQpc100ns)/10000.0);
    else std::cout<<" streamClockError=0x"<<std::hex<<static_cast<unsigned long>(hr)<<std::dec;
    std::cout<<"\n";nextLog=now+1000.0;
   }
  }
  session.stop();std::cout<<"STOPPED CLEANLY callbacks="<<callbacks<<" timeouts="<<timeouts<<" writtenFrames="<<written<<"\n";return 0;
 }catch(const std::exception& e){std::cerr<<"ERROR: "<<e.what()<<"\n";return 1;}
}
