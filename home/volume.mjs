// The phone's volume is the master. Each speaker plays a percentage of it, so it
// gets quieter with the phone and is silent only when the phone is at 0.
export const speakerLevel=(master,scale)=>Math.max(0,Math.min(100,Math.round((Number(master)||0)*scale/100)));
// Settings written before the percentage held points added to the phone's volume.
// At a phone volume of 100 both give the same level.
export const scaleFromOffset=offset=>Number.isInteger(offset)?Math.max(0,Math.min(200,100+offset)):100;
