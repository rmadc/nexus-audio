// The clock server's current time. HOME schedules every start on it, so all
// speakers get the same number and none of them converts it.
import dgram from 'node:dgram';

// One NCLK1 exchange: the server's offset from this process's clock, and the round trip.
function sample(host,port,timeoutMs){
  return new Promise((resolve,reject)=>{
    const socket=dgram.createSocket('udp4'),t1=process.hrtime.bigint();
    const finish=(error,value)=>{clearTimeout(timer);try{socket.close();}catch{}error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Error(`no clock reply in ${timeoutMs} ms`)),timeoutMs);
    socket.on('error',e=>finish(e));
    socket.on('message',data=>{
      const t4=process.hrtime.bigint();
      const parts=data.toString().trim().split(/\s+/);
      if(parts[0]!=='NCLK1'||parts[1]!=='1'||parts[2]!==String(t1)||parts.length!==5)return;
      const t2=BigInt(parts[3]),t3=BigInt(parts[4]);
      finish(null,{offsetNs:((t2-t1)+(t3-t4))/2n,rttNs:(t4-t1)-(t3-t2)});
    });
    socket.send(`NCLK1 1 ${t1}`,port,host,e=>{if(e)finish(e);});
  });
}

export async function readClockNs(host,port,{samples=3,timeoutMs=500}={}){
  const results=await Promise.allSettled(Array.from({length:samples},()=>sample(host,port,timeoutMs)));
  const good=results.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>Number(a.rttNs-b.rttNs));
  if(!good.length)throw Error(`Clock server unavailable: ${results[0].reason.message}`);
  return process.hrtime.bigint()+good[0].offsetNs;
}
