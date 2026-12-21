import { runLifeModel } from "../../src/main/personal-life/model";
import { streamChatWithAiSdk } from "../../src/main/orchestrator/vendors/model-runtime";
import { getAdapterForConfig } from "../../src/main/orchestrator/vendors";
import type { VendorConfig } from "../../src/main/orchestrator/vendors/types";
import { digest, type Request, type Print } from "./cyrene-free";

export interface Call {
  key:string; hash:string; at:number; ms:number; input:number; output:number; cached:number;
  status?:number; served?:string; reason?:string; failure?:string; text?:string;
}
export function checked(ok:unknown, code:string):asserts ok {if(!ok)throw Error("LIFE_"+code);}

export function transport(live:boolean){
  const model=live?process.env.CYRENE_TEST_MODEL:"mock";
  const version=live?process.env.CYRENE_TEST_CODEX:"0.0.0";
  const context=live?Number(process.env.CYRENE_TEST_CONTEXT):1_000_000;
  const baseUrl=live?process.env.CYRENE_TEST_BASE?.replace(/\/$/u,""):"https://invalid.test/v1";
  const apiKey=live?process.env.CYRENE_TEST_RESPONSES_KEY:"mock";
  delete process.env.CYRENE_TEST_RESPONSES_KEY;
  checked(apiKey && baseUrl && version && model && /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/iu.test(version) &&
    /^[A-Za-z0-9_.-]{1,80}$/u.test(model) && Number.isSafeInteger(context) && context>=8192,"SETTINGS");
  const url=new URL(baseUrl);
  checked(url.protocol==="https:" && !url.username && !url.password && !url.search && !url.hash,"BASE");
  const config:VendorConfig={provider:"OpenAI",baseUrl,model,apiKey,contextWindowTokens:context,
    explicitTransport:"responses",responsesClient:{mode:"codex",version}};
  const adapter=getAdapterForConfig(config);
  const fetchPhysical=globalThis.fetch;
  let active:Call|undefined;
  const sanitize=(text:string)=>!live || !text.includes(apiKey) && !/sk-[a-zA-Z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{16,}/iu.test(text);
  globalThis.fetch=async (input,init={})=>{
    const target=typeof input==="string"?input:input instanceof URL?input.href:input.url;
    checked(live && active && target===baseUrl+"/responses" && init.method?.toUpperCase()==="POST","ROUTE");
    const h=new Headers(init.headers), body=JSON.parse(String(init.body));
    checked(h.get("version")===version && h.get("authorization")==="Bearer "+apiKey && body.stream===true &&
      body.model===model && body.store===false && !body.tools?.length && sanitize(String(init.body)),"ENVELOPE");
    const res=await fetchPhysical(input,{...init,redirect:"error"});
    active.status=res.status;
    if(res.ok){
      const stream=await res.clone().text();
      active.served=stream.match(/"model"\s*:\s*"([a-z0-9_.-]{1,80})"/iu)?.[1];
      checked(active.served===model && /"response\.completed"/u.test(stream),"INCOMPLETE");
    }
    return res;
  };

  function caller(calls:Call[],save:()=>void,print:Print) {
    // A process may have exited between dispatch and the receipt. Never invent a reply or
    // grant an extra solitary action. Preserve the unconfirmed request in reported usage.
    for(const old of calls)if(!old.text && !old.failure){
      old.failure=old.key.endsWith("/desk")?"LOSS":"INTERRUPTED";
    }
    const request:Request=async (key,body)=>{
      const hash=digest({key,model,version,context,body});
      const previous=calls.find(c=>c.key===key && c.text);
      if(previous?.text) {checked(previous.hash===hash,"REPLAY");return previous.text;}
      checked(!active,"SERIAL");
      const activity=key.endsWith("/desk");
      const cachedFailure=calls.find(c=>c.key===key && c.failure==="LOSS");
      if(activity && cachedFailure) {checked(cachedFailure.hash===hash,"REPLAY");throw Error("LIFE_LOSS");}
      for(let attempt=0;attempt<(activity?1:3);attempt++){
        const row:Call={key,hash,at:Date.now(),ms:0,input:0,output:0,cached:0};
        calls.push(row);
        save();
        try{
          active=row;
          let result:string;
          if(!live){
            const putAway=key.endsWith("/partner") && String(body.messages[0]?.content).includes("〔停〕") &&
              (key==="1/0/partner" || key.endsWith("/2/partner"));
            result=activity?JSON.stringify({action:"write",title:"冰块",note:"把最后一行折回来",text:"落在掌心的水珠",reach:"talk"})
              :putAway?"〔停〕":key.endsWith("/partner")?"你最近在忙什么呀？":key.endsWith("/plan")?'{"decision":"drop"}':"我写了冰块。";
          } else if(activity){
            result=await runLifeModel(config,body.messages,AbortSignal.timeout(95_000),(_model,usage)=>{
              row.input=usage?.input??0;row.output=usage?.output??0;row.cached=usage?.cachedInput??0;
            });
          } else {
            const r=await streamChatWithAiSdk({adapter,config,request:{...body,model:config.model,stream:true},timeoutMs:100_000});
            row.reason=r.finishReason;row.input=r.usage?.input??0;row.output=r.usage?.output??0;row.cached=r.usage?.cachedInput??0;
            checked(!r.refusal && !r.toolCalls?.length && !["length","tool_calls","content_filter","error"].includes(r.finishReason),"RESPONSE");
            result=r.text;
          }
          checked(sanitize(result) && result.trim() && result.length<=18000,"TEXT");
          row.ms=Date.now()-row.at;
          row.text=result.trim();
          save();
          return row.text;
        }catch(error){
          if(row.text)throw error;
          const reason=error instanceof Error && /^LIFE_[A-Z]+$/u.test(error.message)?error.message:"LIFE_TRANSPORT";
          row.ms=Date.now()-row.at;
          row.failure=activity?"LOSS":reason;
          save();print({key,attempt,status:row.status,failure:row.failure});
          if (activity || attempt>=2 || [400,401,402,403].includes(row.status??0) ||
              reason!=="LIFE_TRANSPORT" && reason!=="LIFE_INCOMPLETE")throw Error(reason);
          await new Promise(r=>setTimeout(r,(attempt+1)*4500));
        }finally{active=undefined;}
      }
      throw Error("LIFE_PROVIDER");
    };
    return request;
  }
  return {model,version,context,caller,sanitize,close:()=>{ globalThis.fetch=fetchPhysical; }};
}
