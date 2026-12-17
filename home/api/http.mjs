// What every route shares: the headers, the JSON answer, the check for a request
// from another site's page, and the request body.
export const headers={'cache-control':'no-store','x-content-type-options':'nosniff'};
export const isSongId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{11}$/.test(id);

// A browser may only change things from HOME's own page, over HTTP or through
// the HTTPS proxy.
const foreignOrigin=req=>Boolean(req.headers.origin)&&![`http://${req.headers.host}`,`https://${req.headers.host}`].includes(req.headers.origin);

export function errorCauses(error){
  const causes=[];let current=error;
  while(current&&causes.length<4){
    causes.push({name:String(current.name||'Error'),message:String(current.message||current).slice(0,2000),
      ...(current.code?{code:String(current.code)}:{}),...(current.stack?{stack:String(current.stack).slice(0,6000)}:{})});
    current=current.cause;
  }
  return causes;
}

export function createHttp({eventLog}){
  let requestFailureId=0;
  function logRequestFailure(req,status,message,error){
    const id=++requestFailureId,method=req.method||'?',path=(req.url||'?').split('?')[0].slice(0,200),causes=errorCauses(error);
    console.error('HOME request failure:',JSON.stringify({id,method,path,status,message,causes}));
    eventLog.add('HOME',`request #${id} ${method} ${path} failed (${status}): ${message}`,'error');
  }
  const json=(res,status,obj,error)=>{
    if(status>=400)logRequestFailure(res.req,status,obj?.error||'Request failed',error);
    return res.writeHead(status,{...headers,'content-type':'application/json'}).end(JSON.stringify(obj));
  };
  // Answers 403 and returns true when the request comes from another site's page.
  const denyForeign=(req,res)=>{if(!foreignOrigin(req))return false;json(res,403,{error:'Origin mismatch'});return true;};
  async function body(req){let text='';for await(const part of req){text+=part;if(text.length>8192)throw Error('Too large');}
    try{return JSON.parse(text);}catch{throw new SyntaxError('Invalid JSON body');}}
  return {json,denyForeign,body};
}
