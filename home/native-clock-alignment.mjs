// M42: coordinator wall-time to receiver-local wall-time mapping for START commands.
// This mapping is used only to request a future native HOME start; PLL uses HOME monotonic clock.
export class ClockCalibrationError extends Error {}
export async function calibrateClock(base,{fetcher=fetch,clock=()=>Date.now(),samples=7,maxRttMs=200,maxAgeMs=2000}={}) {
 if(!Number.isInteger(samples)||samples<3||samples>31)throw new ClockCalibrationError('Invalid sample count');
 const candidates=[];
 for(let i=0;i<samples;i++){
  const t0=clock();
  const response=await fetcher(new URL('/clock',base),{signal:AbortSignal.timeout(3000)});
  const t3=clock();
  if(!response.ok)continue;
  const {receivedAt:t1,sentAt:t2}=await response.json();
  if(![t0,t1,t2,t3].every(Number.isFinite)||t2<t1||t3<t0)continue;
  const rtt=(t3-t0)-(t2-t1);
  if(rtt<0||rtt>maxRttMs)continue;
  // receiver minus coordinator clock offset; use lowest network-delay sample.
  candidates.push({offsetMs:((t1-t0)+(t2-t3))/2,rttMs:rtt,sampledAtMs:t3});
 }
 if(!candidates.length)throw new ClockCalibrationError('No usable /clock samples');
 candidates.sort((a,b)=>a.rttMs-b.rttMs);
 const best=candidates[0];
 return Object.freeze({...best,uncertaintyMs:best.rttMs/2,maxAgeMs});
}
export function clientStartAt(homeAtMs,calibration,{clock=()=>Date.now(),minLeadMs=1200,maxUncertaintyMs=35}={}){
 const now=clock();
 if(!Number.isFinite(homeAtMs)||!calibration||!Number.isFinite(calibration.offsetMs))throw new ClockCalibrationError('Invalid mapping');
 if(now-calibration.sampledAtMs>calibration.maxAgeMs||now<calibration.sampledAtMs-100)throw new ClockCalibrationError('Stale calibration');
 if(calibration.uncertaintyMs>maxUncertaintyMs)throw new ClockCalibrationError('Clock uncertainty too high');
 if(homeAtMs-now<minLeadMs)throw new ClockCalibrationError('Insufficient start lead');
 return homeAtMs+calibration.offsetMs;
}
