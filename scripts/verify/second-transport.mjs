// Explicit experimental transport. No SDK profile, desktop config or OPENAI_* fallback.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stdin, stdout } from "node:process";

async function readKey() {
  assert(stdin.isTTY && stdin.setRawMode,"Use the hidden terminal prompt");
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdout.write("Bearer token (hidden):\n");
  try {
    return await new Promise((resolve,reject)=>{
      let line="";
      const stop=()=>{stdin.off("data",take);stdin.off("end",cancel);clearTimeout(timer)};
      const cancel=()=>{stop();reject(Error("Cancelled"))};
      const take=chunk=>{
        if (chunk.includes("\x03") || line.length+chunk.length>512) return cancel();
        line+=chunk;
        if (!/[\n\r]/u.test(line)) return;
        stop();
        resolve(line.trim());
      };
      const timer=setTimeout(cancel,120000);
      stdin.on("data",take).once("end",cancel);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

export async function openTransport({endpoint,model,actor,limit,onCall,used=0,existing}){
  const target=new URL(endpoint);
  assert(target.protocol==="https:" && !target.username && !target.password &&
    !target.search && !target.hash && target.pathname==="/v1/responses");
  assert(/^[\w.-]+$/.test(model) && /^[\w.-]+$/.test(actor));
  assert(Number.isInteger(limit) && limit>used && limit<=350);
  stdout.write(JSON.stringify({to:target.href,model,actor,used,limit})+"\n");
  const key=await readKey();
  assert(/^sk-[A-Za-z0-9_-]{28,}$/.test(key),"Invalid input");
  const fingerprint=createHash("sha256").update(key).digest("hex").slice(0,16);
  const identity={url:target.href,model,actor,fingerprint};
  if (existing) assert.deepEqual(identity,existing,"Attempted to switch credentials or endpoint");
  let halted=false;
  async function once(id,messages) {
    if(halted || used>=limit) throw Error("Study stopped or capped");
    used++;
    const item={id,at:new Date().toISOString(),index:used};
    onCall({...item,started:true});
    try {
      const res=await fetch(target,{method:"POST",redirect:"error",signal:AbortSignal.timeout(85000),
        headers:{authorization:"Bearer "+key,"x-openai-actor-authorization":actor,"content-type":"application/json"},
        body:JSON.stringify({model,instructions:messages[0].content,input:messages.slice(1),
          store:false,stream:true,reasoning:{effort:"low"}})});
      item.status=res.status;
      const raw=await res.text();
      if(!res.ok)throw Error("HTTP "+res.status+(/insufficient balance/i.test(raw)?" (balance)":""));
      let r;
      try{
        if(raw.trimStart().startsWith("{"))r=JSON.parse(raw);
        else for(const line of raw.split(/\r?\n/)){
          if(!line.startsWith("data:")||!line.includes("response.completed"))continue;
          const event=JSON.parse(line.slice(5));
          if(event.type==="response.completed")r=event.response;
        }
      }catch{throw Error("Malformed response")}
      if(!r || r.status && r.status!=="completed") throw Error("No completion");
      Object.assign(item,{returned:r.model,input:r.usage?.input_tokens,output:r.usage?.output_tokens,
        cached:r.usage?.input_tokens_details?.cached_tokens});
      if(r.model!==model) throw Error("Response model mismatch");
      const result=r.output?.filter(x=>x.type==="message").flatMap(x=>x.content.map(t=>t.text)).join("").trim();
      if(!result || result.includes(key))throw Error("Unsafe or empty response");
      return result;
    } catch(e) {
      const code=e.cause?.code;
      item.error=code || e.message;
      if(!["UND_ERR_SOCKET","ECONNRESET","UND_ERR_CONNECT_TIMEOUT"].includes(code)) halted=true;
      throw Error(id+" failed: "+item.error);
    } finally {onCall(item)}
  }
  async function request(id,messages) {
    try {return await once(id,messages)}
    catch(e) {
      if (halted || !/(?:UND_ERR_SOCKET|ECONNRESET|UND_ERR_CONNECT_TIMEOUT)$/.test(e.message)) throw e;
      // No response received. A single transport retry consumes the same
      // cumulative request allowance. No retries on provider or model errors.
      await new Promise(resolve=>setTimeout(resolve,2400));
      return once(id,messages);
    }
  }
  return {request,identity};
}
