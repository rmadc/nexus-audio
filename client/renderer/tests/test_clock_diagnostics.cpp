#include <cstdlib>
#include <iostream>
#define NEXUS_CHECK(condition) do { if(!(condition)) { std::cerr << "CHECK FAIL: " << __FILE__ << ":" << __LINE__ << " " << #condition << "\n"; std::exit(1); } } while(0)
#include "nexus/live_clock.hpp"
#include <cassert>
#include <string>
int main(){
 using nexus::ClockReplyStatus;using nexus::classify_clock_reply;
 const int64_t t=123456789;auto check=[&](const std::string& s,ClockReplyStatus expect,bool sender=true){NEXUS_CHECK(classify_clock_reply(s.data(),static_cast<int>(s.size()),sender,t)==expect);};
 check("NCLK1 123456789 123456789 900 901",ClockReplyStatus::Accepted);
 check("NCLK1 123456789 123456789 900 901",ClockReplyStatus::WrongSender,false);
 check("NCLK2 123456789 123456789 900 901",ClockReplyStatus::WrongMagic);
 check("NCLK1 123456788 123456789 900 901",ClockReplyStatus::LateReply);
 check("NCLK1 123456790 123456789 900 901",ClockReplyStatus::WrongId);
 check("NCLK1 123456789 123456788 900 901",ClockReplyStatus::WrongEcho);
 check("NCLK1 123456789 123456789 900",ClockReplyStatus::Malformed);
 check("NCLK1 123456789 123456789 900 901 extra",ClockReplyStatus::Malformed);
 check("",ClockReplyStatus::Malformed);
 nexus::LiveClockSnapshot s;NEXUS_CHECK(s.reasons.size()==static_cast<size_t>(ClockReplyStatus::Count));
}
