// Queue changes can precede Player.play(): don't attach the previous track's
// position or duration to the new queue entry while stop/loading is emitted.
export function pendingSong(current,requested,playingId){
 if(!current||current.id===playingId)return null;
 return {id:current.id,position:requested?.id===current.id?requested.position:0};
}
