'use strict';
const $=id=>document.getElementById(id);
let current=null,revision=-1;
async function save(clients){
 try{const r=await fetch('/api/clients',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({clients})});const data=await r.json();if(!r.ok)throw Error(data.error);$('message').textContent='';render(data);}
 catch(e){$('message').textContent=e.message;}
}
// Maintain stable text nodes, and freeze their updates while the user selects diagnostics.
// The SSE stream and playback controller continue independently.
let latestDiagnostics=null;
const statNodes=new Map();
function diagnosticsLines(data){
 const mon=data.syncMonitor;
 return (data.clients||[]).filter(c=>c.selected).map(c=>{
  const t=mon?.measurements?.[c.id];
  const drift=t&&Number.isFinite(t.driftMs)?`${t.driftMs>0?'+':''}${t.driftMs}ms`:'NO READING';
  const age=t&&Number.isFinite(t.ageMs)?`${(t.ageMs/1000).toFixed(1)}s`:'no telemetry';
  return [c.id,`${c.id} · ${drift} · ${t?.status||'wait'} · ${age}`];
 });
}
function selectingDiagnostics(){
 const s=window.getSelection();
 if(!s||s.isCollapsed)return false;
 const root=$('sync-stats');
 if(!root)return false;
 return root.contains(s.anchorNode)||root.contains(s.focusNode);
}
function updateSyncStats(data){
 latestDiagnostics=data;
 if(selectingDiagnostics())return;
 const root=$('sync-stats');if(!root)return;const seen=new Set();
 if(statNodes.size===0 && root.textContent.trim()==='Waiting for telemetry…')root.textContent='';
 for(const c of (data.clients||[]).filter(c=>c.selected)){
  const id=c.id, t=data.syncMonitor?.measurements?.[id];
  const value=t&&Number.isFinite(t.driftMs)?`${t.driftMs>0?'+':''}${t.driftMs} ms`:'—';
  const status=(t?.status||'WAIT').replaceAll('-',' ').toUpperCase();
  const age=Number.isFinite(t?.ageMs)?`${(t.ageMs/1000).toFixed(1)} s old`:'no sample';
  seen.add(id);let el=statNodes.get(id);
  if(!el){
   el=document.createElement('div');el.className='scope-stat';el.dataset.client=id;
   for(const cl of ['sync-client-name','sync-drift-value','sync-status']){
    const part=document.createElement('span');part.className=cl;el.append(part);
   }
   statNodes.set(id,el);
  }
  const texts=[id,value,status];
  [...el.children].forEach((part,i)=>{if(part.textContent!==texts[i])part.textContent=texts[i];});
  el.title=`${id}: ${value}, ${t?.status||'waiting'}, ${age}`;
  if(el.parentNode!==root)root.append(el);
 }
 for(const [id,el] of statNodes)if(!seen.has(id)){el.remove();statNodes.delete(id);}
}
function copyDiagnosticsFallback(value){
 const box=document.createElement('textarea');box.value=value;box.setAttribute('readonly','');
 box.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';document.body.append(box);
 box.select();let copied=false;
 try{copied=document.execCommand('copy');}finally{box.remove();}
 if(!copied)throw Error('Browser denied clipboard access');
}
$('copy-sync-diagnostics')?.addEventListener('click',async()=>{
 if(!latestDiagnostics)return;
 const lines=diagnosticsLines(latestDiagnostics).map(([,value])=>value);
 const text=`Nexus synchronization diagnostics · ${new Date().toISOString()}\n${lines.length?lines.join('\n'):'No selected speakers'}`;
 const button=$('copy-sync-diagnostics');
 try{
  if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);
  else copyDiagnosticsFallback(text);
  button.textContent='Copied!';
 }catch(e){button.textContent='Copy failed';console.warn('Copy diagnostics:',e.message);}
 setTimeout(()=>{button.textContent='Copy diagnostics';},1600);
});
document.addEventListener('selectionchange',()=>{
 if(latestDiagnostics&&!selectingDiagnostics())updateSyncStats(latestDiagnostics);
});

const DELAY_STEP_MS=10;
const VOLUME_STEP=5;
const BALANCE_STEP=5;
const expandedClients=new Set();
let saveChain=Promise.resolve();
function adjustDelay(id, delta){
 saveChain=saveChain.catch(()=>{}).then(()=>{
  const old=current?.find(c=>c.id===id);
  if(!old)return;
  const value=Math.max(0,Math.min(10000,old.delayMs+delta));
  if(value!==old.delayMs)return save(current.map(c=>c.id===id?{...c,delayMs:value}:c));
 });
}
function setClientField(id, field, value){
 saveChain=saveChain.catch(()=>{}).then(()=>save(current.map(c=>c.id===id?{...c,[field]:value}:c)));
}
// A number box with minus and plus. `get` reads the value now, `set` stores one.
function makeControl({className,title,label,value,step,min,max,unit,get,set}){
 const group=document.createElement('div');group.className=`bias-control ${className}`;group.title=title;
 const minus=document.createElement('button');minus.type='button';minus.textContent='−';minus.setAttribute('aria-label',`Decrease ${label} by ${step}`);
 const plus=document.createElement('button');plus.type='button';plus.textContent='+';plus.setAttribute('aria-label',`Increase ${label} by ${step}`);
 const input=document.createElement('input');input.type='number';input.inputMode='numeric';input.min=String(min);input.max=String(max);input.step='1';input.value=String(value);
 input.setAttribute('aria-label',`${label} in ${unit}`);
 const apply=n=>{const bounded=Math.max(min,Math.min(max,Math.round(n)));
  if(!Number.isFinite(bounded)){input.value=String(value);return;}
  set(bounded);
 };
 minus.onclick=()=>apply(get()-step);plus.onclick=()=>apply(get()+step);
 input.addEventListener('change',()=>apply(Number(input.value)));
 const suffix=document.createElement('span');suffix.className='bias-unit';suffix.textContent=unit;
 group.append(minus,input,plus,suffix);return group;
}
function muteButton(label,isMuted,toggle){
 const mute=document.createElement('button');mute.type='button';mute.className='client-mute';
 mute.textContent=isMuted?'🔇':'♪';mute.classList.toggle('is-muted',isMuted);
 mute.setAttribute('aria-pressed',String(isMuted));mute.setAttribute('aria-label',`${isMuted?'Unmute':'Mute'} ${label}`);
 mute.onclick=toggle;return mute;
}
// The master is the phone itself. HOME tells the phone, so its controls follow.
async function setMaster(path,change){
 try{const r=await fetch(path,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(change)});const data=await r.json();if(!r.ok)throw Error(data.error);$('message').textContent='';}
 catch(e){$('message').textContent=e.message;}
}
function playButton(playback){
 const button=document.createElement('button');button.type='button';button.className='client-mute';
 const paused=playback?.paused!==false;
 button.textContent=paused?'▶':'⏸';button.disabled=!playback?.videoId;
 button.setAttribute('aria-label',paused?'Play':'Pause');
 button.onclick=()=>setMaster('/api/playback',{paused:!paused});return button;
}
function masterRow(volume,playback){
 const row=document.createElement('div');row.className='client client-master';
 const name=document.createElement('span');name.className='client-name client-toggle';name.dataset.enabled='true';name.textContent='MASTER';
 const level=Number.isFinite(volume?.level)?volume.level:0;
 const gain=makeControl({className:'gain-bias',title:'MASTER volume (%): the phone\'s volume',label:'MASTER volume',value:level,step:VOLUME_STEP,min:0,max:100,unit:'%',
  get:()=>masterVolume.level,set:n=>setMaster('/api/volume',{level:n})});
 row.append(name,playButton(playback),gain,document.createElement('span'));
 return row;
}
let masterVolume={level:0};
function renderClients(data){
 if(data.revision===revision)return;
 revision=data.revision;current=data.clients||[];
 masterVolume=data.playback?.volume||masterVolume;
 $('client-count').textContent=`${current.filter(c=>c.selected).length}/${current.length} on`;
 const root=$('clients');root.replaceChildren(masterRow(masterVolume,data.playback));
 // Enabled speakers first, the rest greyed out below. The saved order does not change.
 for(const c of [...current.filter(x=>x.selected),...current.filter(x=>!x.selected)]){
  const row=document.createElement('div');row.className='client';row.classList.toggle('is-off',!c.selected);
  const name=document.createElement('button');name.type='button';name.className='client-name client-toggle';
  name.dataset.enabled=String(c.selected);name.textContent=c.id;
  name.setAttribute('aria-label',`${c.id}: ${c.selected?'enabled':'disabled'}`);
  name.setAttribute('aria-pressed',String(c.selected));
  name.onclick=()=>setClientField(c.id,'selected',!c.selected);
  const mute=muteButton(c.id,Boolean(c.muted),()=>setClientField(c.id,'muted',!c.muted));
  const field=(name,className,label,unit,step,min,max,fallback)=>makeControl({className,title:`${c.id} ${label} (${unit})`,label:`${c.id} ${label}`,value:c[name]??fallback,step,min,max,unit,
   get:()=>current.find(x=>x.id===c.id)?.[name]??fallback,set:n=>setClientField(c.id,name,n)});
  // The box is this speaker's factor: its share of the phone's volume.
  const gain=field('volumeScale','gain-bias','volume','%',VOLUME_STEP,0,100,100);
  const delay=field('delayMs','delay-bias','delay','ms',DELAY_STEP_MS,0,10000,0);
  const balance=field('balance','balance-bias','balance','%',BALANCE_STEP,0,100,50);
  const details=document.createElement('div');details.className='client-extra-controls';details.hidden=!expandedClients.has(c.id);
  for(const [text,control] of [['BALANCE · %',balance],['DELAY · ms',delay]]){const section=document.createElement('div');const title=document.createElement('div');title.className='client-extra-label';title.textContent=text;section.append(title,control);details.append(section);}
  const more=document.createElement('button');more.type='button';more.className='client-details-toggle';more.textContent='⋯';
  more.setAttribute('aria-label',`${c.id} balance and delay`);more.setAttribute('aria-expanded',String(!details.hidden));
  more.onclick=()=>{details.hidden=!details.hidden;if(details.hidden)expandedClients.delete(c.id);else expandedClients.add(c.id);more.setAttribute('aria-expanded',String(!details.hidden));};
  row.append(name,mute,gain,more,details);root.append(row);
 }
 markLogColumns();
}

// NEXUS_METADATA_V4_2: the artwork URL needs only the ID. Title and artist come
// from one bounded oEmbed lookup for public tracks.
const trackMetaCache=new Map();
let storedSongs=new Map();
const trackMetaInFlight=new Set();
let currentTrackId='';
function requestTrackMetadata(id){
 if(!/^[A-Za-z0-9_-]{11}$/.test(id)||trackMetaCache.has(id)||trackMetaInFlight.has(id))return;
 trackMetaInFlight.add(id);
 const timer=AbortSignal.timeout?AbortSignal.timeout(4500):undefined;
 fetch(`/api/track-info?id=${encodeURIComponent(id)}`,{signal:timer})
  .then(r=>{if(!r.ok)throw Error(`oEmbed HTTP ${r.status}`);return r.json();})
  .then(j=>{
   const title=typeof j.title==='string'?j.title.trim().slice(0,180):'';
   const artist=typeof (j.artist||j.author_name)==='string'?(j.artist||j.author_name).trim().slice(0,120):'';
   trackMetaCache.set(id,{title,artist});
  })
  .catch(()=>trackMetaCache.set(id,{title:'',artist:''}))
  .finally(()=>{
   trackMetaInFlight.delete(id);
   if(currentTrackId===id && latestDiagnostics?.playback){
    renderTrackInfo(latestDiagnostics.playback);
   }
  });
 // Bound memory if this dashboard stays open for days.
 if(trackMetaCache.size>100){const first=trackMetaCache.keys().next().value;trackMetaCache.delete(first);}
}
function renderTrackInfo(playback){
 const id=playback?.videoId||'';currentTrackId=id;
 if(id)requestTrackMetadata(id);
 const fallback=trackMetaCache.get(id);
 const title=fallback?.title||(id?(fallback?'Track details unavailable':'Loading track details…'):'No track');
 const artist=fallback?.artist||'';
 const titleNode=$('track');
 if(titleNode.textContent!==title)titleNode.textContent=title;
 titleNode.title=id||'';
 const artistNode=$('artist');if(artistNode && artistNode.textContent!==artist)artistNode.textContent=artist;
 const songGain=playback?.gainDb;$('song-gain').textContent=Number.isFinite(songGain)?`Song gain: ${songGain>0?'+':''}${Number(songGain.toFixed(1))} dB`:'';
 const stored=storedSongs.get(id);$('track-store').textContent=stored?[storeSize(stored.sizeBytes),`${stored.plays} ${stored.plays===1?'play':'plays'}`,stored.lastPlayedAt?`played ${songAge(stored.lastPlayedAt)}`:`added ${songAge(stored.addedAt)}`].join(' · '):'';
}
let homeStart=null;
function renderWindow(window){
 if(!window)return;
 // Both songs at once, at 23 MB a minute.
 $('window-text').textContent=`up to ${Math.round((window.behind+window.ahead+window.next)*23)} MB per speaker`;
 for(const input of $('window-form').elements)if(document.activeElement!==input)input.value=window[input.name];
}
$('window-form').addEventListener('submit',event=>event.preventDefault());
$('window-form').addEventListener('change',async()=>{
 const form=$('window-form');if(!form.reportValidity())return;
 const window=Object.fromEntries([...form.elements].map(input=>[input.name,Number(input.value)]));
 try{const r=await fetch('/api/window',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(window)});const data=await r.json();if(!r.ok)throw Error(data.error);$('message').textContent='';}
 catch(e){$('message').textContent=e.message;}
});
function render(data){
 // HOME was restarted, perhaps with new dashboard code.
 if(data.started){if(homeStart&&data.started!==homeStart){location.reload();return;}homeStart=data.started;}
 $('connection').textContent=data.error||'● Online';
 $('connection').dataset.health=data.error?'failed':(data.groupHealth&&!data.groupHealth.ok?'degraded':'online');$('code').textContent=data.pairingCode||'Waiting for code…';
 $('phones').textContent=`${data.phoneCount||0} connected`;
 $('status').textContent=data.playback?.paused?'Paused':'Playing';renderTrackInfo(data.playback);
 const cover=$('cover');
 if(cover)cover.onerror=()=>{cover.hidden=true;};
 if(cover){const id=data.playback?.videoId;
  if(/^[a-zA-Z0-9_-]{11}$/.test(id||'')){
   const url=`https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
   if(cover.getAttribute('src')!==url)cover.src=url;
   cover.hidden=false;
  }else{cover.hidden=true;cover.removeAttribute('src');}
 }
 const group=data.groupHealth||{};
 $('group-health').textContent=group.ok?(group.phase||'Ready'):(group.failures?.length?`FAILED: ${group.failures.join('; ')}`:(group.phase||'Idle'));
 updateSyncStats(data);feedScope(data);renderClients(data);renderWindow(data.audioWindow);
}
$('copy-code').onclick=async()=>{
 const code=$('code').textContent;
 try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(code);else copyDiagnosticsFallback(code);$('copy-code').textContent='Copied!';}
 catch{$('copy-code').textContent='Copy unavailable';}
 setTimeout(()=>$('copy-code').textContent='Copy',1400);
};
const events=new EventSource('/api/events');events.onmessage=e=>render(JSON.parse(e.data));events.onerror=()=>{$('connection').textContent='Reconnecting…';};
fetch('/api/state').then(r=>r.json()).then(render).catch(e=>$('message').textContent=e.message);

// Graph history exists in the viewer only; HOME never stores chart samples.
const scopeHistory=new Map(),scopeColors=['#0d584a','#580d43','#58410d','#0d1d58','#581c0d','#2a580d','#0d4f58','#430d58'];
const scopeSeenCorrections=new Map();let scopeCurrent=null,scopeFramePending=false;
let scopeWindow=60000;
function feedScope(data){
 scopeCurrent=data;const mon=data.syncMonitor;if(!mon)return;
 const now=Date.now(),sel=(data.clients||[]).filter(c=>c.selected);
 for(const c of sel){
  const m=mon.measurements?.[c.id];let points=scopeHistory.get(c.id)||[];
  if(Number.isFinite(m?.driftMs)&&m?.valid){
   if(!points.length||now-points[points.length-1].x>=850)points.push({x:now,y:m.driftMs});
  }else if(points.length&&now-points[points.length-1].x>1200){points.push({x:now,y:null});}
  points=points.filter(x=>now-x.x<=610000);scopeHistory.set(c.id,points);
  if(m?.correctionAt&&scopeSeenCorrections.get(c.id)!==m.correctionAt){
   scopeSeenCorrections.set(c.id,m.correctionAt);
   const event=$('scope-event');event.textContent=`${new Date(m.correctionAt).toLocaleTimeString()}  ${c.id}  ·  ${m.correction||'correction requested'}`;
   event.classList.remove('flash');void event.offsetWidth;event.classList.add('flash');
  }
 }
 for(const id of scopeHistory.keys())if(!sel.some(c=>c.id===id))scopeHistory.delete(id);
 const lock=$('scope-lock');let status='AWAITING TELEMETRY';
 if(sel.length===1)status='SINGLE SPEAKER';
 else if(sel.length>1){const all=sel.map(c=>mon.measurements?.[c.id]);
  status=all.some(m=>!m?.valid)?'TELEMETRY UNAVAILABLE':all.some(m=>m.muted)?'MUTED TO RESYNC':all.some(m=>m.status==='drifting')?'DRIFT DETECTED':'SOFTWARE SYNC';
 }
 lock.textContent=status;lock.dataset.status=status;
 scheduleScope();
}
function scheduleScope(){if(scopeFramePending||!$('scope-show').checked)return;scopeFramePending=true;requestAnimationFrame(()=>{scopeFramePending=false;drawScope();});}
function drawScope(){
 const canvas=$('sync-canvas');if(!canvas||!scopeCurrent)return;
 const rect=canvas.getBoundingClientRect();if(rect.width<1||(!document.body.classList.contains('graph-open')&&window.matchMedia('(max-width:650px)').matches))return;
 const dpr=Math.min(window.devicePixelRatio||1,2),w=Math.round(rect.width),h=Math.max(170,Math.round(rect.height));
 if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
 const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
 const now=Date.now(),pad=43,compact=w<650,rightPad=compact?15:Math.min(175,Math.max(120,w*0.23)),top=15,bottom=h-40,usable=bottom-top;
 const clients=(scopeCurrent.clients||[]).filter(c=>c.selected);
 const vals=clients.flatMap(c=>(scopeHistory.get(c.id)||[]).filter(p=>p.y!==null).map(p=>Math.abs(p.y)));
 const maxVal=Math.max(0.2,...vals);
 // Signed logarithmic mapping: linear near zero; logarithmic on either side.
 // Unlike a plain log axis, this supports negative drift and an exact zero line.
 const knee=2,linTicks=[0.5,1,2,5,10,20,50,100,150,200,300,500,750,1000,1500,2000,3000,5000];
 const range=scopeScaleMode==='symlog'
   ? (linTicks.find(v=>v>=maxVal*1.1)||Math.ceil(maxVal/1000)*1000)
   : maxVal*1.1;
 $('scope-scale').textContent=`${scopeScaleMode==='symlog'?'SYMMETRIC LOG':'LINEAR'} · ±${Math.round(range*100)/100} ms`;
 const transform=v=>scopeScaleMode==='symlog'?Math.sign(v)*Math.log1p(Math.abs(v)/knee):v;
 const span=transform(range);
 const plotRight=Math.max(pad+20,w-rightPad);
 const px=t=>pad+(t-(now-scopeWindow))/scopeWindow*(plotRight-pad);
 const py=v=>top+(span-transform(v))/(2*span)*usable;
 ctx.lineWidth=1;ctx.font='11px monospace';ctx.textAlign='right';
 const tickValues=scopeScaleMode==='symlog'
   ? [0,0.2,0.5,1,2,5,10,20,50,100,200,500,1000,2000,5000].filter(v=>v<=range)
   : Array.from({length:6},(_,i)=>i*range/5);
 const ticks=[...tickValues.flatMap(v=>v===0?[0]:[-v,v])].sort((a,b)=>a-b);
 const labelMinimum=14;let lastLabeledY=Infinity;
 for(const tick of ticks){
  const y=py(tick);
  ctx.strokeStyle=tick===0?'#0d5850e6':Math.abs(tick)<=50?'#28353eb0':'#28353e80';
  ctx.beginPath();ctx.moveTo(pad,y);ctx.lineTo(plotRight,y);ctx.stroke();
  if(lastLabeledY-y>=labelMinimum){ctx.fillStyle='#22313d';ctx.fillText(String(Math.round(tick*100)/100),pad-5,y+3);lastLabeledY=y;}
 }
 ctx.font='10px monospace';ctx.textAlign='center';
 const divisions=scopeWindow===600000?10:scopeWindow===300000?10:scopeWindow===120000?12:12;
 for(let i=0;i<=divisions;i++){
  const x=pad+(plotRight-pad)*i/divisions;
  ctx.strokeStyle=i%2===0?'#28353e90':'#28353e55';ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();
  if(i%(compact?4:2)===0){ctx.fillStyle='#22313d';const seconds=Math.round((divisions-i)*scopeWindow/divisions/1000);ctx.fillText(seconds===0?'NOW':`-${seconds}s`,x,bottom+17);}
 }

 ctx.save();ctx.setLineDash([6,4]);ctx.strokeStyle='#b00020';ctx.lineWidth=1;
 for(const limit of range>=5?[-5,5]:[]){ctx.beginPath();ctx.moveTo(pad,py(limit));ctx.lineTo(plotRight,py(limit));ctx.stroke();}
 ctx.restore();
 clients.forEach((c,i)=>{const pts=scopeHistory.get(c.id)||[];ctx.strokeStyle=scopeColors[i%scopeColors.length];ctx.lineWidth=2;ctx.beginPath();let begun=false;
  for(const p of pts){if(p.y===null){begun=false;continue;}const x=px(p.x),y=py(p.y);if(!begun){ctx.moveTo(x,y);begun=true;}else ctx.lineTo(x,y);}
  ctx.stroke();
 });
 // Label the most recent trace positions directly, keeping names readable when traces overlap.
 const endpoints=clients.map((c,i)=>{
  const pts=(scopeHistory.get(c.id)||[]).filter(p=>p.y!==null);
  return pts.length?{id:c.id,value:pts[pts.length-1].y,color:scopeColors[i%scopeColors.length],y:py(pts[pts.length-1].y)}:null;
 }).filter(Boolean).sort((a,b)=>a.y-b.y);
 let prev=-Infinity;
 for(const p of endpoints){p.labelY=Math.max(top+8,p.y,prev+14);prev=p.labelY;}
 if(endpoints.length&&endpoints[endpoints.length-1].labelY>bottom-5){
  const shift=endpoints[endpoints.length-1].labelY-(bottom-5);
  for(const p of endpoints)p.labelY-=shift;
 }
 ctx.font='bold 11px monospace';ctx.textAlign='left';
 if(!compact)for(const p of endpoints){
  ctx.strokeStyle=p.color;ctx.globalAlpha=.7;ctx.beginPath();ctx.moveTo(plotRight+2,p.y);ctx.lineTo(plotRight+8,p.labelY);ctx.stroke();ctx.globalAlpha=1;
  ctx.fillStyle=p.color;ctx.fillText(`${p.id} (${p.value>0?'+':''}${p.value.toFixed(1)} ms)`,plotRight+12,p.labelY+4);
 }
 const legend=$('scope-legend');legend.replaceChildren();clients.forEach((c,i)=>{const el=document.createElement('span');el.textContent=`● ${c.id} (${Number.isFinite(scopeCurrent.syncMonitor?.measurements?.[c.id]?.driftMs)?`${scopeCurrent.syncMonitor.measurements[c.id].driftMs>0?'+':''}${scopeCurrent.syncMonitor.measurements[c.id].driftMs} ms`:'—'})` ;el.style.color=scopeColors[i%scopeColors.length];legend.append(el);});
}
let scopeScaleMode='symlog';
$('scope-y-mode').addEventListener('change',e=>{scopeScaleMode=e.target.value;drawScope();});
$('scope-time-window').addEventListener('change',e=>{scopeWindow=Number(e.target.value);$('scope-time-label').textContent=`PAST ${scopeWindow/60000} MINUTE${scopeWindow===60000?'':'S'} · LARGEST ms OFF SCHEDULE PER SECOND · MUTES BEYOND ±5`;drawScope();});
function expandGraph(yes){
 const shell=$('scope-shell');shell.classList.toggle('is-expanded',yes);
 document.body.classList.toggle('graph-open',yes);
 $('graph-expand').setAttribute('aria-label',yes?'Close graph':'Expand graph');
 $('graph-close').focus();
 requestAnimationFrame(drawScope);
}
$('open-graph').addEventListener('click',()=>expandGraph(true));
$('graph-expand').addEventListener('click',()=>expandGraph(true));
$('graph-close').addEventListener('click',()=>{expandGraph(false);$('open-graph').focus();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('scope-shell').classList.contains('is-expanded'))expandGraph(false);});
$('scope-show').addEventListener('change',e=>{$('sync-canvas').hidden=!e.target.checked;if(e.target.checked)drawScope();});
window.addEventListener('resize',scheduleScope);
// Separate low-rate diagnostics poll; not coupled to the audio/correction loop.
let scopePolling=false;
setInterval(async()=>{if(document.hidden||scopePolling||!$('scope-show').checked)return;scopePolling=true;
 try{const r=await fetch('/api/state',{cache:'no-store',signal:AbortSignal.timeout(2200)});if(r.ok)render(await r.json());}catch{}finally{scopePolling=false;}
},1000);

// Events from HOME, the clock and the speakers, newest on top. HOME and each speaker
// have a column. The clock logs little, so it is the last part of the HOME column.
const logEvents=[],logColumns=new Map(),LOG_ROWS=200;
let logAfter=0,logBoot=null,logProblemsOnly=false,logPolling=false,logLoaded=false;
const logTime=at=>{const d=new Date(at),p=(n,w=2)=>String(n).padStart(w,'0');return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${Math.floor(d.getMilliseconds()/100)}`;};
const logShows=e=>!logProblemsOnly||e.level!=='info';
function logElement(tag,className,text=''){const node=document.createElement(tag);node.className=className;node.textContent=text;return node;}
function logColumn(source){
 let column=logColumns.get(source);if(column)return column;
 const box=source==='CLOCK'?logColumn('HOME').box:logElement('div','log-column'),list=logElement('div','log-list');
 list.tabIndex=0;list.setAttribute('aria-label',`${source} events`);
 box.append(logElement('h3','log-source',source),list);
 if(source!=='CLOCK')$('log-columns').append(box);
 column={box,list};logColumns.set(source,column);
 markLogColumns();
 for(const e of logEvents)if(e.source===source&&logShows(e))logPrepend(column,e);
 return column;
}
// A disabled speaker's column is greyed out and placed last, like its row.
function markLogColumns(){
 for(const [source,{box}] of logColumns)if(source!=='CLOCK')box.classList.toggle('is-off',(current||[]).some(c=>c.id===source&&!c.selected));
}
// A column at the top follows new events. A scrolled column stays where it is.
function logPrepend(column,e,isNew=false){
 const list=column.list,following=list.scrollTop<4,height=list.scrollHeight;
 const row=logElement('div',isNew?'log-row log-new':'log-row');row.dataset.level=e.level;
 row.append(logElement('span','log-time',logTime(e.at)),logElement('span','log-text',e.text));
 list.prepend(row);
 while(list.childElementCount>LOG_ROWS)list.lastElementChild.remove();
 if(!following)list.scrollTop+=list.scrollHeight-height;
}
function addLogEvents(events,isNew=false){
 for(const source of ['HOME','CLOCK',...(latestDiagnostics?.clients||[]).map(c=>c.id)])logColumn(source);
 for(const e of events){
  const column=logColumn(e.source);
  logEvents.push(e);
  if(logEvents.filter(x=>x.source===e.source).length>LOG_ROWS)logEvents.splice(logEvents.findIndex(x=>x.source===e.source),1);
  if(logShows(e))logPrepend(column,e,isNew);
 }
}
function resetLogColumns(){logColumns.clear();$('log-columns').replaceChildren();}
async function pollLog(){
 if(logPolling)return;logPolling=true;
 try{
  const r=await fetch(`/api/log?after=${logAfter}`,{cache:'no-store',signal:AbortSignal.timeout(3000)});
  if(!r.ok)return;
  const data=await r.json();
  if(data.boot!==logBoot){const restarted=logBoot!==null;logBoot=data.boot;logEvents.length=0;resetLogColumns();if(restarted){logAfter=0;return;}}
  logAfter=data.last;
  addLogEvents(data.events,logLoaded);logLoaded=true;
 }catch{}finally{logPolling=false;}
}
$('log-problems').onclick=()=>{
 logProblemsOnly=!logProblemsOnly;$('log-problems').setAttribute('aria-pressed',String(logProblemsOnly));
 resetLogColumns();addLogEvents([]);
};
$('log-copy').onclick=async()=>{
 const text=logEvents.filter(logShows).map(e=>`${logTime(e.at)} ${e.source} ${e.level==='info'?'':e.level.toUpperCase()+' '}${e.text}`).join('\n');
 try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);else copyDiagnosticsFallback(text);$('log-copy').textContent='Copied!';}
 catch{$('log-copy').textContent='Copy unavailable';}
 setTimeout(()=>$('log-copy').textContent='Copy all',1400);
};
pollLog();setInterval(pollLog,500);

// What each part runs. A part that does not answer keeps its last report.
async function pollVersions(){
 try{
  const r=await fetch('/api/versions',{cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!r.ok)return;
  const {devices}=await r.json(),old=devices.filter(d=>d.outdated).length;
  $('versions-text').textContent=old?`${old} outdated`:'';
  $('versions-list').replaceChildren(...devices.map(d=>{
   const row=document.createElement('li');row.classList.toggle('is-outdated',Boolean(d.outdated));
   const name=document.createElement('span');name.textContent=d.id;
   const detail=document.createElement('span');
   detail.textContent=d.version?`v${d.version} · ${d.date}${d.outdated?' · outdated':''}`:'unknown';
   if(d.commit)detail.title=`${d.component} ${d.commit}`;
   row.append(name,detail);return row;
  }));
 }catch{}
}
void pollVersions();setInterval(()=>void pollVersions(),30000);
const storeSize=bytes=>bytes>=1024**3?`${+(bytes/1024**3).toFixed(2)} GB`:`${Math.round(bytes/1024**2)} MB`;
async function pollStore(){
 try{
  const r=await fetch('/api/store',{cache:'no-store',signal:AbortSignal.timeout(3000)});
  if(!r.ok)return;
  const data=await r.json();
  $('store').hidden=!data.configured;
  $('store-used').hidden=!!data.error;
  if(data.error){$('store-text').textContent='Unavailable';return;}
  if(!data.configured)return;
  $('store-text').textContent=`${data.songs} ${data.songs===1?'song':'songs'} · ${storeSize(data.usedBytes)} of ${storeSize(data.limitBytes)}`;
  $('store-used').value=data.usedBytes/data.limitBytes;
 }catch{}
}
const songAge=iso=>{const minutes=Math.floor((Date.now()-Date.parse(iso))/60000);return minutes<1?'just now':minutes<60?`${minutes} min ago`:minutes<1440?`${Math.floor(minutes/60)} h ago`:`${Math.floor(minutes/1440)} d ago`;};
let storeShown='';
function songRow(song,mark){
 const row=document.createElement('li');if(mark)row.className='is-marked';
 const play=document.createElement('button');play.type='button';play.onclick=()=>playSong(song);
 let timer=null,held=false,startX=0,startY=0;
 play.addEventListener('pointerdown',event=>{held=false;startX=event.clientX;startY=event.clientY;timer=setTimeout(()=>{held=true;songActions(song);},600);});
 play.addEventListener('pointermove',event=>{if(Math.abs(event.clientX-startX)>10||Math.abs(event.clientY-startY)>10)clearTimeout(timer);});
 for(const event of ['pointerup','pointercancel','pointerleave'])play.addEventListener(event,()=>clearTimeout(timer));
 play.addEventListener('click',event=>{if(held){event.preventDefault();event.stopImmediatePropagation();}},true);
 play.addEventListener('contextmenu',event=>{event.preventDefault();clearTimeout(timer);held=true;songActions(song);});
 const art=document.createElement('img');art.alt='';art.loading='lazy';if(song.artworkUrl)art.src=song.artworkUrl;
 const text=document.createElement('span');
 const title=document.createElement('span');title.className='store-title';title.textContent=song.title||song.videoId;
 if(song.sticky){const pin=document.createElement('span');pin.className='store-mark';pin.textContent='Sticky';title.prepend(pin);}
 if(mark){const badge=document.createElement('span');badge.className='store-mark';badge.textContent=mark;title.prepend(badge);}
 const detail=document.createElement('span');detail.className='subtle';
 detail.textContent=[song.artist,`gain ${Number.isFinite(song.gainDb)?`${song.gainDb>0?'+':''}${Number(song.gainDb.toFixed(1))} dB`:'–'}`,storeSize(song.sizeBytes),`${song.plays} ${song.plays===1?'play':'plays'}`,song.lastPlayedAt?`played ${songAge(song.lastPlayedAt)}`:`added ${songAge(song.addedAt)}`].filter(Boolean).join(' · ');
 text.append(title,detail);play.append(art,text);row.append(play);return row;
}
function songActions(song){
 if(document.querySelector('.song-actions'))return;
 const dialog=document.createElement('dialog');dialog.className='song-actions';
 const heading=document.createElement('strong');heading.textContent=song.title||song.videoId;
 const sticky=document.createElement('button');sticky.type='button';sticky.textContent=song.sticky?'Remove sticky':'Make sticky';
 const remove=document.createElement('button');remove.type='button';remove.textContent='Delete from datastore and archives';
 const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';cancel.onclick=()=>dialog.close();
 const act=async(method,url,body)=>{sticky.disabled=remove.disabled=true;
  try{const response=await fetch(url,{method,headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});
   if(!response.ok){let error;try{error=(await response.json()).error;}catch{}throw Error(error||`HTTP ${response.status}`);}
   dialog.close();storeShown='';await pollStoreSongs();void pollStore();
  }catch(e){$('store-note').hidden=false;$('store-note').textContent=`Could not update song: ${e.message}`;dialog.close();}
 };
 sticky.onclick=()=>act('PUT',`/api/store/songs/${song.videoId}/sticky`,{sticky:!song.sticky});
 remove.onclick=()=>{if(confirm(`Delete ${song.title||song.videoId} from the datastore and its archives?`))void act('DELETE',`/api/store/songs/${song.videoId}`);};
 dialog.append(heading,sticky,remove,cancel);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
}
async function playSong(song){
 const note=$('store-note'),name=song.title||song.videoId;note.hidden=false;note.textContent=`Starting ${name}…`;
 try{
  const r=await fetch('/api/store/play',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({videoId:song.videoId}),signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error((await r.json()).error);
 }catch(e){note.textContent=`Could not play ${name}: ${e.message}`;}
}
// The list's height is dragged, with a finger too, and remembered by the browser.
function setStoreHeight(height){$('store-songs').style.maxHeight=`${Math.max(120,Math.round(height))}px`;}
function saveStoreHeight(){localStorage.setItem('store-height',String(parseInt($('store-songs').style.maxHeight,10)));}
if(Number(localStorage.getItem('store-height')))setStoreHeight(Number(localStorage.getItem('store-height')));
$('store-resize').onpointerdown=event=>{
 const handle=event.currentTarget,start=event.clientY,height=$('store-songs').getBoundingClientRect().height;
 handle.setPointerCapture(event.pointerId);
 handle.onpointermove=move=>setStoreHeight(height+move.clientY-start);
 handle.onpointerup=handle.onpointercancel=()=>{handle.onpointermove=null;saveStoreHeight();};
};
$('store-resize').onkeydown=event=>{
 const step={ArrowUp:-40,ArrowDown:40}[event.key];if(!step)return;
 event.preventDefault();setStoreHeight($('store-songs').getBoundingClientRect().height+step);saveStoreHeight();
};
async function pollStoreSongs(){
 try{
  const r=await fetch('/api/store/songs',{cache:'no-store',signal:AbortSignal.timeout(3000)});
  if(!r.ok)throw Error();
  const data=await r.json();
  storedSongs=new Map(data.songs.map(song=>[song.videoId,song]));if(latestDiagnostics?.playback)renderTrackInfo(latestDiagnostics.playback);
  const mark=song=>song.videoId===data.current?(data.paused?'Paused':'Playing'):song.videoId===data.next?'Next':'';
  // The current and next songs lead; the rest keep the store's order.
  const rank=song=>song.videoId===data.current?0:song.videoId===data.next?1:2;
  const rows=[...data.songs].sort((a,b)=>rank(a)-rank(b)).map(song=>songRow(song,mark(song)));
  const notes=[];
  if(!data.songs.length)notes.push('No songs stored yet.');
  if(data.next&&!data.songs.some(song=>song.videoId===data.next))notes.push('The next song is not stored yet.');
  $('store-note').textContent=notes.join(' ');$('store-note').hidden=!notes.length;
  const shown=rows.map(row=>row.textContent).join('\n');
  if(shown!==storeShown){storeShown=shown;$('store-songs').replaceChildren(...rows);}
 }catch{$('store-note').textContent='Song list unavailable.';$('store-note').hidden=false;}
}
$('store').ontoggle=pollStoreSongs;setInterval(pollStoreSongs,3000);
pollStore();setInterval(pollStore,15000);
