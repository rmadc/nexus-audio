// Which build each part runs. A part reports its own version. HOME keeps the
// last report in one file, so a sleeping speaker still shows what it had.
import {readFileSync,writeFileSync} from 'node:fs';

export function readJson(file){try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}}

// `latest` is what the repository held when HOME was deployed. A part deployed
// later reports a higher number, which then counts as the latest of its kind.
export function createVersions({latest={},file,log=()=>{}}){
 const seen=(file&&readJson(file))||{};
 function report(id,v){
  if(!v||typeof v.component!=='string'||!Number.isInteger(v.version))return;
  const next={component:v.component,version:v.version,commit:String(v.commit||''),date:String(v.date||'')};
  if(JSON.stringify(seen[id])===JSON.stringify(next))return;
  seen[id]=next;
  if(file)try{writeFileSync(file,JSON.stringify(seen,null,1)+'\n');}catch(e){log(`Could not save versions: ${e.message}`);}
 }
 function list(ids){
  const newest={...latest};
  for(const v of Object.values(seen))newest[v.component]=Math.max(v.version,newest[v.component]||0);
  return ids.map(id=>seen[id]?{id,...seen[id],outdated:seen[id].version<newest[seen[id].component]}:{id});
 }
 return {report,list};
}
