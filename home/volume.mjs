// The phone's volume is the master. Each speaker has a factor, 0 to 100 percent,
// and plays that share of it. Both run from 0 to 1, so the product never passes 1;
// the clamp only guards against a bad phone value.
export const speakerLevel=(master,factor)=>Math.max(0,Math.min(100,Math.round((Number(master)||0)*factor/100)));
