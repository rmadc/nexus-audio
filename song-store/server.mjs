import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {dataDir,openStore,validId} from './store.mjs';
const db=openStore();
const server=http.createServer((req,res)=>{
 const pathname=new URL(req.url,'http://localhost').pathname;
 if(pathname==='/health' && req.method==='GET'){res.writeHead(200);return res.end('ok');}
 const match=/^\/songs\/([A-Za-z0-9_-]{11})\/(audio|metadata)$/.exec(pathname);
 if(!match || !validId(match[1]) || !['GET','HEAD'].includes(req.method)){res.writeHead(404);return res.end();}
 const song=db.prepare('SELECT * FROM songs WHERE video_id=?').get(match[1]);
 if(!song){res.writeHead(404);return res.end();}
 if(match[2]==='metadata'){
  const body=JSON.stringify(song);res.writeHead(200,{'content-type':'application/json','content-length':Buffer.byteLength(body)});
  return res.end(req.method==='HEAD'?undefined:body);
 }
 const file=path.join(dataDir,'audio',song.filename);
 let stat;try{stat=fs.statSync(file);if(!stat.isFile())throw Error('not a file');}catch{res.writeHead(404);return res.end();}
 res.writeHead(200,{'content-type':({'webm':'audio/webm','m4a':'audio/mp4','mp3':'audio/mpeg','ogg':'audio/ogg','opus':'audio/ogg'})[path.extname(file).slice(1)]||'application/octet-stream','content-length':stat.size});
 if(req.method==='HEAD')return res.end();
 const stream=fs.createReadStream(file);stream.on('error',()=>res.destroy());stream.pipe(res);
});
server.listen(Number(process.env.STORE_PORT||32130),'0.0.0.0');
