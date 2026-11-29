// M34: synchronization strategy boundary. No dependency on audio output API.
export const FAMILY=Object.freeze({CHROMIUM:'chromium',NATIVE:'native-audio'});
export const CHROMIUM_STRATEGY=Object.freeze({family:FAMILY.CHROMIUM,owner:'home',correctionCommands:['rateAdjust','seek'],clock:'client-wall-offset'});
export const NATIVE_STRATEGY=Object.freeze({family:FAMILY.NATIVE,owner:'client',correctionCommands:[],clock:'home-monotonic',fixedDelayOwner:'home'});
export function strategyFor(capabilities){
 const family=capabilities?.family||FAMILY.CHROMIUM; // existing receivers have no capabilities
 if(family===FAMILY.CHROMIUM)return CHROMIUM_STRATEGY;
 if(family===FAMILY.NATIVE){
   if(capabilities?.synchronization?.strategy!=='client-managed')throw Error('Native client must own drift corrections');
   return NATIVE_STRATEGY;
 }
 throw Error(`Unsupported playback family: ${family}`);
}
export function mayHomeCorrect(capabilities,action){
 if(!['rateAdjust','seek'].includes(action))return true;
 return strategyFor(capabilities).owner==='home';
}
export function correctionFor(capabilities,command){
 if(!mayHomeCorrect(capabilities,command))return {action:'skip',reason:'native-client-managed'};
 return {action:'send',command};
}
