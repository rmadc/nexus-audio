// How much of a song a speaker holds in memory, one setting for all of them, in
// whole minutes: the current song behind and ahead of where it plays, and the
// next song loaded ahead of time.
export const DEFAULT_WINDOW=Object.freeze({behind:1,ahead:5,next:1});
export const WINDOW_LIMITS=Object.freeze({behind:[1,30],ahead:[1,60],next:[1,60]});

export function parseWindow(value){
 const window={};
 for(const [name,[least,most]] of Object.entries(WINDOW_LIMITS)){
  const minutes=value?.[name];
  if(!Number.isInteger(minutes)||minutes<least||minutes>most)throw Error(`Invalid window: ${name} is ${least} to ${most} minutes`);
  window[name]=minutes;
 }
 return window;
}

// What a speaker command carries about the window.
export function windowArgs(window,action){
 const ms=minutes=>minutes*60000;
 if(action==='prepare')return {window:{behindMs:ms(window.behind),aheadMs:ms(window.ahead)}};
 if(action==='preload')return {window:{behindMs:ms(window.behind),aheadMs:ms(window.next)}};
 if(action==='startAt')return {window:{aheadMs:ms(window.ahead)}};
 return {};
}
