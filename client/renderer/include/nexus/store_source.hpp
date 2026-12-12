// Only an explicitly marked store URL uses FFmpeg's direct HTTP path. A plain
// YouTube ID or URL always keeps the existing yt-dlp pipeline.
#pragma once
#include <string>
#include <stdexcept>
namespace nexus {
struct StoreSource {std::string url,id;};
inline StoreSource parse_store_source(const std::string& source){
  if(source.rfind("store:",0)!=0)return {};
  const std::string url=source.substr(6),prefix="http://",suffix="/audio";
  if(url.rfind(prefix,0)!=0)throw std::invalid_argument("Invalid store URL");
  const auto slash=url.find('/',prefix.size());
  if(slash==std::string::npos)throw std::invalid_argument("Invalid store URL");
  const auto host=url.substr(prefix.size(),slash-prefix.size()),path=url.substr(slash);
  if(host.empty()||host.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.-:")!=std::string::npos||
     path.size()!=7+11+suffix.size()||path.rfind("/songs/",0)!=0||path.substr(path.size()-suffix.size())!=suffix)
    throw std::invalid_argument("Invalid store URL");
  const auto id=path.substr(7,11);
  if(id.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")!=std::string::npos)
    throw std::invalid_argument("Invalid store track ID");
  return {url,id};
}
// A failed direct read retries through the ordinary YouTube path.
inline std::string decoder_source(const std::string& source,bool first_attempt){
  const auto store=parse_store_source(source);return !first_attempt&&!store.id.empty()?store.id:source;
}
} // namespace nexus
