cmake_minimum_required(VERSION 3.13)
# The C++ runtime is linked into the Windows programs, so a binary built on one
# machine runs on a PC that lacks that compiler's redistributable.
if(POLICY CMP0091)
  cmake_policy(SET CMP0091 NEW)
endif()
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
project(nexus_native_sync VERSION 0.26.0 LANGUAGES CXX)
add_library(nexus_sync INTERFACE)
target_include_directories(nexus_sync INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(nexus_sync INTERFACE cxx_std_17)
find_package(Threads REQUIRED)
add_executable(nexus-sync-tests tests/test_sync.cpp)
target_link_libraries(nexus-sync-tests PRIVATE nexus_sync)
if(WIN32)
 add_executable(nexus-live-wasapi windows/nexus_live_wasapi.cpp)
 target_link_libraries(nexus-live-wasapi PRIVATE nexus_sync Threads::Threads ole32 uuid avrt ws2_32)
 target_compile_definitions(nexus-live-wasapi PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS)
endif()
add_executable(nexus-live-clock-tests tests/test_live_clock.cpp)
target_link_libraries(nexus-live-clock-tests PRIVATE nexus_sync Threads::Threads)
if(WIN32)
 target_link_libraries(nexus-live-clock-tests PRIVATE ws2_32)
endif()
enable_testing()
add_test(NAME nexus-sync-core COMMAND nexus-sync-tests)
add_test(NAME nexus-live-clock-tests COMMAND nexus-live-clock-tests)

add_executable(nexus-playback-timeline-tests tests/test_timeline.cpp)
target_link_libraries(nexus-playback-timeline-tests PRIVATE nexus_sync)
add_test(NAME nexus-playback-timeline COMMAND nexus-playback-timeline-tests)

add_executable(nexus-timeline-confidence-tests tests/test_timeline_confidence.cpp)
target_link_libraries(nexus-timeline-confidence-tests PRIVATE nexus_sync)
add_test(NAME nexus-timeline-confidence COMMAND nexus-timeline-confidence-tests)

add_executable(nexus-timestamp-alignment-tests tests/test_timestamp_alignment.cpp)
target_link_libraries(nexus-timestamp-alignment-tests PRIVATE nexus_sync)
add_test(NAME nexus-timestamp-alignment COMMAND nexus-timestamp-alignment-tests)

add_executable(nexus-queue-scheduler-tests tests/test_queue_scheduler.cpp)
target_link_libraries(nexus-queue-scheduler-tests PRIVATE nexus_sync)
add_test(NAME nexus-queue-scheduler COMMAND nexus-queue-scheduler-tests)

add_executable(nexus-clock-diagnostics-tests tests/test_clock_diagnostics.cpp)
target_link_libraries(nexus-clock-diagnostics-tests PRIVATE nexus_sync Threads::Threads)
if(WIN32)
 target_link_libraries(nexus-clock-diagnostics-tests PRIVATE ws2_32)
endif()
add_test(NAME nexus-clock-rejection-diagnostics COMMAND nexus-clock-diagnostics-tests)

add_executable(nexus-timeline-recalibration-tests tests/test_recalibration.cpp)
target_link_libraries(nexus-timeline-recalibration-tests PRIVATE nexus_sync)
add_test(NAME nexus-timeline-shift-recalibration COMMAND nexus-timeline-recalibration-tests)

add_executable(nexus-clock-recovery-tests tests/test_clock_recovery.cpp)
target_link_libraries(nexus-clock-recovery-tests PRIVATE nexus_sync Threads::Threads)
if(WIN32)
 target_link_libraries(nexus-clock-recovery-tests PRIVATE ws2_32)
endif()
add_test(NAME nexus-clock-late-reply-recovery COMMAND nexus-clock-recovery-tests)

add_executable(nexus-calibration-epoch-tests tests/test_calibration_epoch.cpp)
target_link_libraries(nexus-calibration-epoch-tests PRIVATE nexus_sync)
add_test(NAME nexus-calibration-epoch-fallback-and-recovery COMMAND nexus-calibration-epoch-tests)

add_executable(nexus-clock-fault-injection-tests tests/test_clock_fault_injection.cpp)
target_link_libraries(nexus-clock-fault-injection-tests PRIVATE nexus_sync Threads::Threads)
if(WIN32)
 target_link_libraries(nexus-clock-fault-injection-tests PRIVATE ws2_32)
endif()
add_test(NAME nexus-clock-mixed-udp-fault-recovery COMMAND nexus-clock-fault-injection-tests)

add_executable(nexus-continuous-song-tests tests/test_continuous_song.cpp)
target_link_libraries(nexus-continuous-song-tests PRIVATE nexus_sync)
add_test(NAME nexus-continuous-song-continuity COMMAND nexus-continuous-song-tests)

add_executable(nexus-pipe-protocol-tests tests/test_pipe_protocol.cpp)
target_link_libraries(nexus-pipe-protocol-tests PRIVATE nexus_sync)
add_test(NAME nexus-pipe-protocol COMMAND nexus-pipe-protocol-tests)

# Confirm this test is executed with Release assertions disabled; checks must still run.
target_compile_definitions(nexus-continuous-song-tests PRIVATE NDEBUG)

add_executable(nexus-streaming-pcm-tests tests/test_streaming_pcm.cpp)
target_link_libraries(nexus-streaming-pcm-tests PRIVATE nexus_sync Threads::Threads)
add_test(NAME nexus-streaming-pcm-tests COMMAND nexus-streaming-pcm-tests)

add_executable(nexus-async-track-loader-tests tests/test_async_track_loader.cpp)
target_link_libraries(nexus-async-track-loader-tests PRIVATE nexus_sync Threads::Threads)
add_test(NAME nexus-async-track-loader COMMAND nexus-async-track-loader-tests)

add_executable(nexus-persistent-session-tests tests/test_persistent_session.cpp)
target_link_libraries(nexus-persistent-session-tests PRIVATE nexus_sync Threads::Threads)
add_test(NAME nexus-persistent-session COMMAND nexus-persistent-session-tests)

add_executable(nexus-pipe-playback-tests tests/test_pipe_playback.cpp)
target_link_libraries(nexus-pipe-playback-tests PRIVATE nexus_sync)
add_test(NAME nexus-pipe-playback COMMAND nexus-pipe-playback-tests)

add_executable(nexus-incident-diagnostics-tests tests/test_incident_diagnostics.cpp)
target_include_directories(nexus-incident-diagnostics-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/windows")
target_link_libraries(nexus-incident-diagnostics-tests PRIVATE nexus_sync Threads::Threads)
add_test(NAME nexus-incident-diagnostics COMMAND nexus-incident-diagnostics-tests)

add_executable(nexus-stamped-log-tests tests/test_stamped_log.cpp)
target_link_libraries(nexus-stamped-log-tests PRIVATE nexus_sync)
add_test(NAME nexus-stamped-log COMMAND nexus-stamped-log-tests)

# The Linux renderer needs the ALSA development files.
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
 find_package(ALSA)
 if(ALSA_FOUND)
  add_executable(nexus-live-alsa linux/nexus_live_alsa.cpp)
  target_include_directories(nexus-live-alsa PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/linux")
  target_link_libraries(nexus-live-alsa PRIVATE nexus_sync Threads::Threads ALSA::ALSA)
 else()
  message(STATUS "ALSA not found: nexus-live-alsa is not built")
 endif()
endif()

# The Linux decoder and pipe link, with stand-ins for yt-dlp and ffmpeg.
if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
 add_executable(nexus-linux-process-tests tests/test_linux_process.cpp)
 target_include_directories(nexus-linux-process-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/linux")
 target_link_libraries(nexus-linux-process-tests PRIVATE nexus_sync Threads::Threads)
 add_test(NAME nexus-linux-process COMMAND nexus-linux-process-tests)
 set_tests_properties(nexus-linux-process PROPERTIES TIMEOUT 60)
endif()
