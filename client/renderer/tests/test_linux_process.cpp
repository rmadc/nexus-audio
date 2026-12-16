// Linux only: the decoder runs stand-ins for yt-dlp and ffmpeg, and the pipe
// link talks over ordinary pipes. No network and no audio.
#include <sys/stat.h>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <sstream>
#include "pipe_io.hpp"
#include "stream_decoder.hpp"

#define CHECK(condition) do { if (!(condition)) { \
  std::cerr << "FAILED line " << __LINE__ << ": " #condition "\n"; std::exit(1); } } while (0)

static std::string folder;

static void script(const std::string& name, const std::string& body) {
  const auto path = folder + "/" + name;
  std::ofstream(path) << "#!/bin/sh\n" << body << "\n";
  CHECK(chmod(path.c_str(), 0755) == 0);
}
static std::string text_of(const std::string& name) {
  std::ifstream file(folder + "/" + name);
  std::ostringstream out;
  out << file.rdbuf();
  return out.str();
}
template <class Check> static bool eventually(Check check) {
  for (int i = 0; i < 500; ++i) {
    if (check()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return false;
}
// A killed process counts as gone also while it waits to be reaped.
static bool gone(pid_t pid) {
  std::ifstream status("/proc/" + std::to_string(pid) + "/stat");
  std::string line;
  if (!std::getline(status, line)) return true;
  const auto at = line.rfind(')');
  return at != std::string::npos && at + 2 < line.size() && line[at + 2] == 'Z';
}
static pid_t pid_from(const std::string& name) {
  CHECK(eventually([&] { return text_of(name).find('\n') != std::string::npos; }));
  return static_cast<pid_t>(std::stol(text_of(name)));
}

static void decodes_to_the_end() {
  // 384002 bytes: 48000 stereo frames, and half of one that must be dropped.
  script("yt-dlp", "printf '%s\\n' \"$@\" > " + folder + "/yt.args\necho 'a warning' >&2\nhead -c 384002 /dev/zero");
  script("ffmpeg", "exec cat");
  nexus::StreamingPcm pcm;
  StreamDecoder decoder(pcm, "abcdefghijk", true, folder + "/errors.log");
  CHECK(eventually([&] { return decoder.done(); }));
  CHECK(decoder.received_samples() == 48000);
  CHECK(pcm.size() == 48000);
  CHECK(pcm.finished());
  CHECK(!decoder.failed_early());
  CHECK(eventually([&] { return decoder.yt_exit() == 0 && decoder.ff_exit() == 0; }));
  const auto args = text_of("yt.args");
  CHECK(args.find("youtube:player_client=visionos\n") != std::string::npos);
  CHECK(args.find("https://www.youtube.com/watch?v=abcdefghijk\n") != std::string::npos);
  CHECK(text_of("errors.log") == "a warning\n");
}

static void reports_a_failure() {
  script("yt-dlp", "exit 3");
  script("ffmpeg", "exec cat");
  nexus::StreamingPcm pcm;
  StreamDecoder decoder(pcm, "abcdefghijk", false);
  CHECK(eventually([&] { return decoder.done(); }));
  CHECK(decoder.failed_early());
  CHECK(eventually([&] { return decoder.yt_exit() == 3; }));
}

static void store_reads_skip_yt_dlp() {
  script("yt-dlp", "echo started > " + folder + "/unexpected-yt");
  script("ffmpeg", "printf '%s\\n' \"$@\" > " + folder + "/direct.args\nhead -c 384000 /dev/zero");
  nexus::StreamingPcm pcm;
  StreamDecoder decoder(pcm,"store:http://127.0.0.1:32130/songs/abcdefghijk/audio");
  CHECK(eventually([&]{return decoder.done();}));
  CHECK(decoder.received_samples()==48000);CHECK(decoder.yt_exit()==0);
  CHECK(text_of("direct.args").find("http://127.0.0.1:32130/songs/abcdefghijk/audio\n")!=std::string::npos);
  CHECK(text_of("direct.args").find("http,tcp\n")!=std::string::npos);
  CHECK(access((folder+"/unexpected-yt").c_str(),F_OK)!=0);
}

// A download that breaks off goes on from the frame it reached.
static void resumes_a_broken_source() {
  std::remove((folder + "/second").c_str());
  script("yt-dlp", "if [ -e " + folder + "/second ]; then head -c 384000 /dev/zero; exit 0; fi\n"
                   "touch " + folder + "/second\nhead -c 768000 /dev/zero\nexit 1");
  script("ffmpeg", "printf '%s\\n' \"$@\" > " + folder + "/ff.args\nexec cat");
  nexus::StreamingPcm pcm;
  StreamDecoder decoder(pcm, "abcdefghijk");
  CHECK(eventually([&] { return decoder.done(); }));
  CHECK(decoder.received_samples() == 3 * 48000);
  CHECK(text_of("ff.args").find("-ss\n2.000000\n") != std::string::npos);
  CHECK(eventually([&] { return decoder.yt_exit() == 0 && decoder.ff_exit() == 0; }));
}

// With a window the source starts behind the start position, waits while enough
// is decoded ahead, and goes on when the playhead moves.
static void waits_while_the_window_is_full() {
  script("yt-dlp", "while [ $# -gt 1 ]; do [ \"$1\" = --print-to-file ] && echo 3600 > \"$3\"; shift; done\n"
                   "exec cat /dev/zero");
  script("ffmpeg", "printf '%s\\n' \"$@\" > " + folder + "/ff.args\nexec cat");
  nexus::StreamingPcm pcm;
  pcm.set_window(10 * 48000, 5 * 48000);
  pcm.set_playhead(100 * 48000);
  StreamDecoder decoder(pcm, "abcdefghijk", true, folder + "/errors.log");
  CHECK(eventually([&] { return pcm.size() >= 105 * 48000; }));
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  CHECK(pcm.size() < 106 * 48000);
  CHECK(!decoder.done() && decoder.duration_ms() == 3600000);
  CHECK(text_of("ff.args").find("-ss\n90.000000\n") != std::string::npos);
  pcm.set_playhead(130 * 48000);
  CHECK(eventually([&] { return pcm.size() >= 135 * 48000; }));
  CHECK(pcm.base() >= 119 * 48000);
}

// Both stand-ins run on, and each has a child of its own.
static void endless_scripts() {
  script("yt-dlp", "sleep 60 &\necho $! > " + folder + "/yt.grandchild\necho $$ > " + folder + "/yt.pid\nwait");
  script("ffmpeg", "echo $$ > " + folder + "/ff.pid\nexec cat");
  for (const char* name : {"yt.pid", "yt.grandchild", "ff.pid"}) std::remove((folder + "/" + name).c_str());
}

static void stops_everything_it_started() {
  endless_scripts();
  pid_t yt = 0, grandchild = 0, ff = 0;
  nexus::StreamingPcm pcm;
  {
    StreamDecoder decoder(pcm, "abcdefghijk");
    yt = pid_from("yt.pid");
    grandchild = pid_from("yt.grandchild");
    ff = pid_from("ff.pid");
    CHECK(decoder.yt_exit() == StreamDecoder::running);
    CHECK(!decoder.done());
  }
  CHECK(pcm.finished());
  CHECK(eventually([&] { return gone(yt) && gone(grandchild) && gone(ff); }));
}

// A renderer that is killed cannot clean up: the kernel must end its programs.
// What those programs start is left to the service's control group.
static void programs_die_with_the_renderer() {
  endless_scripts();
  const pid_t renderer = fork();
  CHECK(renderer >= 0);
  if (renderer == 0) {
    nexus::StreamingPcm pcm;
    StreamDecoder decoder(pcm, "abcdefghijk");
    for (;;) pause();
  }
  const pid_t yt = pid_from("yt.pid"), grandchild = pid_from("yt.grandchild"), ff = pid_from("ff.pid");
  CHECK(kill(renderer, SIGKILL) == 0);
  CHECK(waitpid(renderer, nullptr, 0) == renderer);
  CHECK(eventually([&] { return gone(yt) && gone(ff); }));
  kill(grandchild, SIGKILL);
}

static void missing_program_is_an_error() {
  CHECK(std::remove((folder + "/ffmpeg").c_str()) == 0);
  script("yt-dlp", "exec sleep 60");
  nexus::StreamingPcm pcm;
  std::string error;
  try { StreamDecoder decoder(pcm, "abcdefghijk"); } catch (const std::exception& e) { error = e.what(); }
  CHECK(error == "FFmpeg process launch failed");
  error.clear();
  try { StreamDecoder decoder(pcm, "--exec=anything"); } catch (const std::exception& e) { error = e.what(); }
  CHECK(error == "Invalid track argument");
}

static std::string read_line(int fd) {
  std::string line;
  char c;
  while (::read(fd, &c, 1) == 1 && c != '\n') line += c;
  return line;
}

static void pipe_link_speaks_the_protocol() {
  int to[2], from[2];
  CHECK(pipe(to) == 0 && pipe(from) == 0);
  static std::atomic<bool> run{true};
  // Never destroyed: its threads outlive this function, as in the renderer.
  auto* link = new PipeLink(run, to[0], from[1]);
  CHECK(read_line(from[0]) == "{\"type\":\"hello\",\"protocol\":1}");
  const std::string commands =
      "{\"id\":1,\"cmd\":\"gain\",\"value\":0.5}\r\n{\"id\":2,\"cmd\":\"start\",\"homeNs\":\"123\",\"positionMs\":4}\n";
  CHECK(write(to[1], commands.data(), commands.size()) == static_cast<ssize_t>(commands.size()));
  CHECK(read_line(from[0]) == "{\"type\":\"reply\",\"id\":1,\"ok\":true}");
  CHECK(link->gain() == 0.5);
  nexus::PipeCommand command;
  CHECK(eventually([&] { return link->take(command); }));
  CHECK(command.id == 2 && command.home_ns == 123 && command.position_ms == 4);
  CHECK(run.load());
  close(to[1]);
  CHECK(eventually([] { return !run.load(); }));
  // A reply to a reader that is gone must not end this process.
  close(from[0]);
  link->send("{}");
  link->flush();
}

int main() {
  char pattern[] = "/tmp/nexus-test-XXXXXX";
  CHECK(mkdtemp(pattern) != nullptr);
  folder = pattern;
  const char* path = std::getenv("PATH");
  const std::string shell_path = path ? path : "";
  CHECK(setenv("PATH", (folder + ":" + shell_path).c_str(), 1) == 0);
  decodes_to_the_end();
  store_reads_skip_yt_dlp();
  resumes_a_broken_source();
  waits_while_the_window_is_full();
  reports_a_failure();
  stops_everything_it_started();
  programs_die_with_the_renderer();
  // Without the system folders, so that no real ffmpeg can be found.
  script("ffmpeg", "exit 0");
  CHECK(setenv("PATH", folder.c_str(), 1) == 0);
  missing_program_is_an_error();
  pipe_link_speaks_the_protocol();
  CHECK(setenv("PATH", shell_path.c_str(), 1) == 0);
  const int removed = std::system(("rm -rf '" + folder + "'").c_str());
  CHECK(removed == 0);
  std::cout << "Linux process tests passed\n";
}
