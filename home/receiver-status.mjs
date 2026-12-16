// Keep pairing and receiver failures independent while preserving /api/state's
// single error field. A pairing response cannot prove the receiver is running.
import {keepReceiverRunning} from './receiver-restart.mjs';

// "Failed to start YouTubeApp" hides the real reason in the cause chain.
const causeChain=e=>{const out=[];for(let c=e?.cause;c&&out.length<4;c=c.cause)out.push(`${c.name||'Error'}: ${String(c.message||c).slice(0,300)}`);return out.join(' <- ');};

export function createReceiverStatus({receiver,pairing,emit,log,timers,networkProbe,onStarted=()=>{}}){
 let code=null,receiverError=null,pairingError=null;
 receiver.on('error',e=>{receiverError=e.message;emit('error',{error:receiverError});});
 receiver.on('terminate',e=>{code=null;receiverError=e.message;emit('terminated',{error:receiverError});});
 const keeper=keepReceiverRunning({receiver,log,timers,networkProbe,
  onError:e=>{code=null;receiverError=e.message;emit('startup-error',{error:receiverError,cause:causeChain(e)});},
  onStarted:()=>{pairing.start();onStarted();if(receiverError!==null){receiverError=null;emit('receiver-ready');}},
 });
 pairing.on('response',v=>{code=String(v).replace(/\D/g,'').replace(/(.{3})/g,'$1 ').trim();pairingError=null;emit('pairing-ready');});
 pairing.on('error',e=>{pairingError=e.message;emit('pairing-error',{error:pairingError});});
 return {get code(){return code;},get error(){return receiverError||pairingError;},start:()=>keeper.start(),stop:()=>keeper.stop()};
}
