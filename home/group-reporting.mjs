// A reporting reference is a convenience for HOME's single position display,
// never a clock or playback authority. Any fresh participating speaker may
// become the reference; keep it stable until its reports go stale.
export function selectReference(current,incoming,reports,selected,epoch,now,maxAge=3500){
 const prior=reports[current]?.last;
 const fresh=selected.some(c=>c.id===current) && prior?.epoch===epoch &&
   now-prior.receivedAt>=0 && now-prior.receivedAt<maxAge && prior.event!=='ended';
 return fresh?current:incoming;
}
