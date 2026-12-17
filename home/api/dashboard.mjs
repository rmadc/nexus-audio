// The dashboard: its files, the state it shows, the event log, the versions and
// the stream that keeps the page current.
import {readFile} from 'node:fs/promises';
import {headers,isSongId} from './http.mjs';
// The dashboard's files by URL: the file in ui/ and its content type. A phone
// needs the manifest and the icons to install the dashboard as an app.
const uiFiles={
  '/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8'],
  '/favicon-heart-32.png':['favicon-heart-32.png','image/png'],
  '/manifest.webmanifest':['manifest.webmanifest','application/manifest+json'],
  '/icon-192.png':['icon-192.png','image/png'],
  '/icon-512.png':['icon-512.png','image/png'],
};
const pageSecurity="default-src 'self'; connect-src 'self'; img-src 'self' https://i.ytimg.com; style-src 'self'; script-src 'self'; object-src 'none'";

// Title and artist from YouTube's public oEmbed page; not part of playback.
const trackInfoCache=new Map();
async function getPublicTrackInfo(videoId){
 const now=Date.now(),cached=trackInfoCache.get(videoId);
 if(cached&&cached.expires>now)return cached.promise;
 const promise=(async()=>{
  try{
   const url='https://www.youtube.com/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+videoId);
   const resp=await fetch(url,{signal:AbortSignal.timeout(4500)});
   if(!resp.ok)throw Error('Metadata unavailable');
   const body=await resp.json();
   return {ok:true,title:typeof body.title==='string'?body.title.slice(0,180):'',artist:typeof body.author_name==='string'?body.author_name.slice(0,120):''};
  }catch{return {ok:false,title:'',artist:''};}
 })();
 trackInfoCache.set(videoId,{promise,expires:now+120000});
 const value=await promise;
 trackInfoCache.set(videoId,{promise:Promise.resolve(value),expires:Date.now()+(value.ok?3600000:120000)});
 if(trackInfoCache.size>150)trackInfoCache.delete(trackInfoCache.keys().next().value);
 return value;
}


export function createDashboardRoutes(app){
  const {json,eventLog,state,subscribers,root,deviceVersions}=app;
  // Answers true when the address is one of its own, false otherwise.
  return async function(req,res){
    if(req.method==='GET'&&Object.hasOwn(uiFiles,req.url)){
      const [file,type]=uiFiles[req.url];
      const bytes=await readFile(new URL(`./ui/${file}`,root));
      res.writeHead(200,{...headers,'content-type':type,'content-length':bytes.length,...(req.url==='/'&&{'content-security-policy':pageSecurity})}).end(bytes);return true;
    }
    if(req.method==='GET'&&req.url?.startsWith('/api/track-info?')){
      const id=new URL(req.url,'http://localhost').searchParams.get('id')||'';
      if(!isSongId(id)){json(res,400,{ok:false,error:'Invalid track ID'});return true;}
      json(res,200,await getPublicTrackInfo(id));return true;
    }
    if(req.method==='GET'&&req.url==='/api/state'){json(res,200,state());return true;}
    if(req.method==='GET'&&/^\/api\/log(\?after=\d+)?$/.test(req.url)){json(res,200,eventLog.since(Number(req.url.split('=')[1]||0)));return true;}
    if(req.method==='GET'&&req.url==='/api/versions'){json(res,200,{devices:await deviceVersions()});return true;}
    if(req.method==='GET'&&req.url==='/api/events'){
      res.writeHead(200,{...headers,'content-type':'text/event-stream','connection':'keep-alive'});subscribers.add(res);res.write(`data: ${JSON.stringify(state())}\n\n`);req.on('close',()=>subscribers.delete(res));return true;
    }
    return false;
  };
}
