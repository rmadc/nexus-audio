// The Linux side of the audio source, with the same behaviour as
// windows/stream_decoder.hpp: yt-dlp fetches YouTube into FFmpeg's stdin;
// explicitly marked local store URLs go straight to FFmpeg over HTTP. Both
// paths produce interleaved stereo 48 kHz float PCM without a shell.
#pragma once
#include <fcntl.h>
#include <poll.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <array>
#include <atomic>
#include <chrono>
#include <cerrno>
#include <csignal>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "nexus/continuous_song_renderer.hpp"
#include "nexus/failure_log.hpp"
#include "nexus/store_source.hpp"

class StreamDecoder {
 public:
  // The exit value reported while a program still runs, as on Windows.
  static constexpr unsigned long running = 259;

  // error_log: yt-dlp and ffmpeg append their errors to it. Empty: they use the
  // renderer's standard error.
  StreamDecoder(nexus::StreamingPcm& output, const std::string& track, bool visionos = true,
                const std::string& error_log = std::string())
      : buffer_(output), error_log_(error_log), visionos_(visionos) {
    if (track.find('"') != std::string::npos || track.find('\n') != std::string::npos ||
        track.find('\r') != std::string::npos)
      throw std::runtime_error("Invalid track argument");
    const auto store=nexus::parse_store_source(track);direct_=!store.url.empty();
    const bool is_id = track.size() == 11 && track.find_first_not_of(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") == std::string::npos;
    url_ = direct_ ? store.url : is_id ? "https://www.youtube.com/watch?v=" + track : track;
    // A URL that begins with a dash would be read as an option.
    if (url_.empty() || url_.front() == '-') throw std::runtime_error("Invalid track argument");
    if (!direct_ && !error_log_.empty()) {
      static std::atomic<unsigned> serial{0};
      duration_file_ = error_log_ + ".duration-" + std::to_string(getpid()) + "-" + std::to_string(++serial);
      ::unlink(duration_file_.c_str());
    }
    first_ = buffer_.begin();
    launch(first_);
    worker_ = std::thread([this] { read_loop(); });
  }

 private:
  // Starts the programs so that their first output is frame `from` of the song.
  void launch(uint64_t from) {
    // -o - emits media bytes progressively. The default clients start slower;
    // some versions also add a 5 s ad wait.
    std::vector<std::string> yt{"yt-dlp", "--no-playlist", "--no-warnings", "--quiet"};
    if (visionos_) yt.insert(yt.end(), {"--extractor-args", "youtube:player_client=visionos"});
    if (!duration_file_.empty())
      yt.insert(yt.end(), {"--no-simulate", "--print-to-file", "%(duration)s", duration_file_});
    yt.insert(yt.end(), {"-f", "bestaudio", "-o", "-", url_});
    // Signed YouTube media URLs still pass through yt-dlp; only a marked store
    // URL is passed to FFmpeg, with the protocols it may open restricted.
    std::vector<std::string> ff{"ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"};
    // A store connection can sit idle for minutes while the window is full.
    if(direct_)ff.insert(ff.end(),{"-protocol_whitelist","http,tcp","-reconnect","1","-reconnect_streamed","1",
                                   "-reconnect_on_network_error","1","-reconnect_delay_max","5"});
    if(from)ff.insert(ff.end(),{"-ss",std::to_string(from/48000)+"."+std::to_string(1000000+from%48000*125/6).substr(1)});
    ff.insert(ff.end(),{"-i",direct_?url_:"pipe:0", "-vn", "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "2", "-ar", "48000", "pipe:1"});

    // Every descriptor closes on exec; a child keeps only what it is given.
    Descriptor download_read, download_write, pcm_read, pcm_write;
    if(!direct_)make_pipe(download_read, download_write, "yt-dlp pipe creation failed");
    make_pipe(pcm_read, pcm_write, "FFmpeg pipe creation failed");
    Descriptor no_input{open("/dev/null", O_RDONLY | O_CLOEXEC)};
    Descriptor errors{error_log_.empty() ? -1
        : open(error_log_.c_str(), O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0644)};

    // Fresh ones: a resumed source replaces programs that have ended.
    yt_->stop();
    ff_->stop();
    yt_ = std::make_unique<Child>();
    ff_ = std::make_unique<Child>();
    if(!direct_){yt_->start(yt, no_input.fd, download_write.fd, errors.fd, "yt-dlp process launch failed");download_write.close();}
    try {
      ff_->start(ff, direct_?no_input.fd:download_read.fd, pcm_write.fd, errors.fd, "FFmpeg process launch failed");
    } catch (...) {
      yt_->stop();
      throw;
    }
    if (reader_ >= 0) ::close(reader_);
    reader_ = pcm_read.release();
  }

 public:
  StreamDecoder(const StreamDecoder&) = delete;
  StreamDecoder& operator=(const StreamDecoder&) = delete;

  ~StreamDecoder() {
    {
      std::lock_guard<std::mutex> lock(processes_);
      stopping_ = true;
      yt_->stop();
      ff_->stop();
    }
    if (worker_.joinable()) worker_.join();
    if (reader_ >= 0) ::close(reader_);
    if (!duration_file_.empty()) ::unlink(duration_file_.c_str());
    buffer_.finish();
  }

  bool done() const { return done_.load(); }
  // The frame of the song decoded up to; 0 while nothing has arrived.
  uint64_t received_samples() const { const uint64_t got = received_.load()/2; return got ? first_ + got : 0; }
  // The song's length as YouTube gives it; 0 if unknown.
  int64_t duration_ms() const { return duration_ms_.load(); }
  bool failed_early() const { return done() && received_samples() == 0; }
  unsigned long yt_exit() const { std::lock_guard<std::mutex> lock(processes_); return direct_?0:yt_->exit_code(); }
  unsigned long ff_exit() const { std::lock_guard<std::mutex> lock(processes_); return ff_->exit_code(); }

 private:
  struct Descriptor {
    int fd = -1;
    Descriptor() = default;
    explicit Descriptor(int value) : fd(value) {}
    Descriptor(const Descriptor&) = delete;
    ~Descriptor() { close(); }
    void close() { if (fd >= 0) ::close(fd); fd = -1; }
    int release() { const int value = fd; fd = -1; return value; }
  };

  static void make_pipe(Descriptor& read_end, Descriptor& write_end, const char* what) {
    int ends[2];
    if (pipe2(ends, O_CLOEXEC) != 0) throw std::runtime_error(what);
    read_end.fd = ends[0];
    write_end.fd = ends[1];
  }

  class Child {
   public:
    // The kernel kills the child if the thread that started it ends, so start
    // decoders only from the renderer's main thread.
    void start(const std::vector<std::string>& command, int in, int out, int errors, const char* what) {
      std::vector<char*> argv;
      for (const auto& part : command) argv.push_back(const_cast<char*>(part.c_str()));
      argv.push_back(nullptr);
      // The child writes here only if it cannot run the program.
      Descriptor failed_read, failed_write;
      make_pipe(failed_read, failed_write, what);
      const pid_t parent = getpid();
      const pid_t child = fork();
      if (child < 0) throw std::runtime_error(what);
      if (child == 0) {
        // Only async-signal-safe work between fork and exec.
        prctl(PR_SET_PDEATHSIG, SIGKILL);
        if (getppid() != parent) _exit(127);
        // Its own group, so that stopping it also stops what it starts.
        setpgid(0, 0);
        std::signal(SIGPIPE, SIG_DFL);
        if (dup2(in, STDIN_FILENO) >= 0 && dup2(out, STDOUT_FILENO) >= 0 &&
            (errors < 0 || dup2(errors, STDERR_FILENO) >= 0))
          execvp(argv[0], argv.data());
        const char byte = 1;
        const ssize_t ignored = ::write(failed_write.fd, &byte, 1);
        (void)ignored;
        _exit(127);
      }
      setpgid(child, child);
      failed_write.close();
      char byte = 0;
      ssize_t count;
      do count = ::read(failed_read.fd, &byte, 1); while (count < 0 && errno == EINTR);
      if (count > 0) {
        waitpid(child, nullptr, 0);
        throw std::runtime_error(what);
      }
      pid_ = child;
    }

    unsigned long exit_code() const {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pid_ > 0 && !reaped_) reap(WNOHANG);
      return code_;
    }

    void stop() {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pid_ <= 0 || reaped_) return;
      reap(WNOHANG);
      if (reaped_) return;
      kill(-pid_, SIGKILL);
      reap(0);
    }

   private:
    void reap(int options) const {
      int status = 0;
      pid_t result;
      do result = waitpid(pid_, &status, options); while (result < 0 && errno == EINTR);
      if (result != pid_) return;
      reaped_ = true;
      code_ = WIFEXITED(status) ? static_cast<unsigned long>(WEXITSTATUS(status))
                                : 128UL + static_cast<unsigned long>(WTERMSIG(status));
    }
    mutable std::mutex mutex_;
    pid_t pid_ = -1;
    mutable bool reaped_ = false;
    mutable unsigned long code_ = running;
  };

  void read_loop() {
    std::vector<float> floats(8194);
    std::array<unsigned char, 4> leftover{};
    unsigned carry = 0;
    std::array<unsigned char, 32768> chunk{};
    uint64_t resumed_at = 0;
    int stalled_resumes = 0;
    while (!stopping_) {
      // Enough is decoded ahead: the programs wait on their full pipes.
      if (!buffer_.wants_more()) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        continue;
      }
      // A timeout, so that a process that kept the pipe open cannot block the end.
      pollfd waiting{reader_, POLLIN, 0};
      const int ready = poll(&waiting, 1, 100);
      if (ready == 0 || (ready < 0 && errno == EINTR)) continue;
      if (ready < 0) break;
      const ssize_t got = ::read(reader_, chunk.data(), chunk.size());
      if (got < 0 && errno == EINTR) continue;
      if (got <= 0) {
        // A download that broke off goes on from where it stopped.
        const uint64_t at = received_samples();
        if (!at || stopping_ || !broke_off()) break;
        stalled_resumes = at < resumed_at + 48000 ? stalled_resumes + 1 : 0;
        resumed_at = at;
        if (stalled_resumes >= 3) break;
        nexus::keep_failure("audio source broke off, resuming at " + std::to_string(at / 48000) + " s");
        buffer_.drop_partial_frame();
        received_ -= received_ % 2;
        carry = 0;
        std::this_thread::sleep_for(std::chrono::seconds(1));
        std::lock_guard<std::mutex> lock(processes_);
        if (stopping_) break;
        try { launch(at); } catch (const std::exception& e) { nexus::keep_failure(e.what()); break; }
        continue;
      }
      const size_t n = static_cast<size_t>(got);
      size_t i = 0, count = 0;
      if (carry) {
        while (carry < 4 && i < n) leftover[carry++] = chunk[i++];
        if (carry == 4) {
          float x;
          std::memcpy(&x, leftover.data(), 4);
          floats[count++] = x;
          carry = 0;
        }
      }
      while (i + 4 <= n) {
        float x;
        std::memcpy(&x, chunk.data() + i, 4);
        floats[count++] = x;
        i += 4;
      }
      while (i < n) leftover[carry++] = chunk[i++];
      buffer_.append(floats.data(), count);
      received_ += count;
      read_duration();
    }
    buffer_.finish();
    done_ = true;
  }

  // True once a program has ended with an error. Waits briefly for both.
  bool broke_off() {
    for (int i = 0; i < 100 && !stopping_; ++i) {
      const unsigned long yt = yt_exit(), ff = ff_exit();
      if ((yt != 0 && yt != running) || (ff != 0 && ff != running)) return true;
      if (yt == 0 && ff == 0) return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    return false;
  }

  // yt-dlp writes the length before the media, so it is there with the first audio.
  void read_duration() {
    if (duration_file_.empty() || duration_ms_.load()) return;
    std::ifstream file(duration_file_);
    double seconds = 0;
    if (file >> seconds && seconds > 0 && seconds < 43200) duration_ms_ = static_cast<int64_t>(seconds * 1000);
  }

  nexus::StreamingPcm& buffer_;
  const std::string error_log_;
  const bool visionos_;
  std::string url_, duration_file_;
  uint64_t first_ = 0;
  std::atomic<int64_t> duration_ms_{0};
  mutable std::mutex processes_;
  std::unique_ptr<Child> yt_ = std::make_unique<Child>(), ff_ = std::make_unique<Child>();
  bool direct_=false;
  int reader_ = -1;
  std::thread worker_;
  std::atomic<bool> stopping_{false}, done_{false};
  std::atomic<uint64_t> received_{0};
};
