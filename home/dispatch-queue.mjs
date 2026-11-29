// Runs playback commands one at a time. A task that throws goes to onError and
// never rejects the returned promise: most callers do not await it, and an
// unhandled rejection would end the HOME process.
export function createDispatchQueue(){
  let tail=Promise.resolve();
  return (task,onError)=>{tail=tail.then(task).catch(onError);return tail;};
}
