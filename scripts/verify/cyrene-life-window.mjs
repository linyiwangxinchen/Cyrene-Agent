/** End-to-end, ordinary Windows Chat. The relay accepts only the active synthetic turn.
 * The real credential, tools, machine paths and auxiliary model calls never cross the relay. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isolatedDesktop, respond, edit, get, delay } from "./cyrene-isolated-desktop.mjs";

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const check=(condition,code)=>{if(!condition)throw Error("LIFE_"+code);};
const invalid=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:https?|file):\/\/|[a-z]:[\\/]|\\\\[\w.-]+\\|\/(?:Users|home)\/|127\.0\.0\.1|localhost|cyrene-windows-life-|(?:^|\b)[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/iu;
const systems=[
  "你是小橘，一名成年播客后期编辑，和熟悉的昔涟在手机上聊天。两人都是虚构成年人。像平常一样随意开口，有自己的事和想法，长短不限，可以不同意，可以说再见。别主动解释身份。",
  "只给现在要发的一条简短中文消息，最多 80 字。以双方真正说过的话为准。不要代写对方、假设对方做过某件事、写时间标签、真实姓名、文件名、网址、账号或联系方式。",
].join("\n");

function messagesOf(input,report,sanitize){
  return input.input.map(row=>{
    check(["user","assistant","system","developer"].includes(row.role),"ROLES");
    const raw=typeof row.content==="string"?row.content:row.content.map(v=>{
      check(["input_text","output_text","text"].includes(v.type) && typeof v.text==="string","CONTENT");return v.text;
    }).join("\n");
    // There are no real owner records in this instance. Exclude even its random temp paths and turn identifiers.
    const content=raw.split("\n").filter(line=>{
      if(!sanitize(line) || invalid.test(line)){report.withheld++;return false;}
      return true;
    }).join("\n");
    check(!!content.trim() && content.length<220000 && sanitize(content) && !invalid.test(content),"REDACTION");
    return {role:row.role==="developer"?"system":row.role,content};
  });
}

async function speak(page,id,text){
  const state=await page.evaluate(async({id,text})=>{
    const turnId=crypto.randomUUID(),assistantTurnId=crypto.randomUUID();
    let timer,off;
    const done=new Promise(resolve=>{
      off=window.agui.onEvent(e=>{
        if(e.type==="RUN_FINISHED" || e.type==="RUN_ERROR")resolve(e.type);
      });
      timer=setTimeout(()=>resolve("timeout"),210000);
    });
    try{
      const ack=await window.agui.run({sessionId:id,currentUser:{turnId,text,visibleContent:text},assistantTurnId});
      return ack.success?await done:"not_started";
    }finally{off();clearTimeout(timer);}
  },{id,text});
  check(state==="RUN_FINISHED","FINISH");
  return page.evaluate(async id=>{
    const rows=(await window.chatStore.get(id)).messages;
    const last=rows.filter(row=>row.role==="model").at(-1);
    const ref=last?.companionReferences?.find(r=>r.kind==="life-page");
    const page=ref?await window.companion.getSharedLifePage(ref):null;
    return {assistant:last?.content,link:!!ref,opened:page?.creation?.type,counts:rows.filter(r=>r.role==="user").length};
  },id);
}

export async function runWindow(root,args,version,print,transport){
  const [mode,label,groups="6",size="5",kind,from]=args;
  const live=mode==="--live",periods=Number(groups),width=Number(size);
  check((live || mode==="--dry") && /^[a-z0-9_-]{1,40}$/iu.test(label) &&
    [periods,width].every(n=>Number.isInteger(n) && n>=2 && n<=10) &&
    (args.length<=4 || args.length===6 && kind==="--replay" && /^[a-z0-9_-]{1,40}$/iu.test(from)),"ARGS");
  const api=transport(live);
  const dir=path.resolve("artifacts","cyrene-life-20261221");
  const file=path.join(dir,label+".json");
  fs.mkdirSync(dir,{recursive:true});
  check(!fs.existsSync(file) && !fs.lstatSync(dir).isSymbolicLink(),"EXISTS");
  let replay;
  if(from){
    const filename=path.join(dir,from+".json");
    check(!fs.lstatSync(filename).isSymbolicLink(),"SOURCE");
    const raw=fs.readFileSync(filename,"utf8");
    check(api.sanitize(raw),"PRIVATE");
    replay=JSON.parse(raw);
    check(replay.label===from && replay.kind==="desktop" && !replay.replay && replay.status==="done" &&
      replay.seal===digest({...replay,seal:undefined}) && replay.turns.length===periods*width &&
      replay.width===width && replay.live===live && replay.model===api.model && replay.codex===api.version,"SOURCE");
  }
  const signature=digest(["scripts/verify/cyrene-life-window.mjs","scripts/verify/cyrene-isolated-desktop.mjs",
    "dist/main/main/personal-life/activity.js","dist/main/main/personal-life/chat.js","dist/main/main/agui-bridge.js",
    "dist/main/main/orchestrator/conversation-rhythm.js","dist/main/main/orchestrator/conversation-attention.js"
  ].map(s=>fs.readFileSync(path.join(root,s),"utf8")));
  const d={label,kind:"desktop",status:"running",created:new Date().toISOString(),model:api.model,codex:api.version,
    context:api.context,version,signature,periods,width,live,calls:[],turns:[],steps:[],restores:[],
    ...(replay?{replay:{label:from,seal:replay.seal}}:{}),auxiliary:0,checks:[]};
  const save=()=>{
    const value=JSON.stringify(d);
    check(api.sanitize(value),"OUTPUT");
    const partial=file+"."+process.pid+".part";
    fs.writeFileSync(partial,value,{mode:0o600});fs.renameSync(partial,file);
  };
  const call=api.caller(d.calls,save,print);
  let active;
  const fixture=async(input,res,version)=>{
    const body=JSON.stringify(input.input);
    const desk=body.includes("【此刻独处】");
    const turn=active;
    if(!turn || turn.started || desk!==turn.desk ||
      !desk && (!body.includes(JSON.stringify(turn.question).slice(1,-1)) || !body.includes("昔涟") || body.length<4000)){
      d.auxiliary++;res.writeHead(400).end();return;
    }
    try{
      turn.started=true;
      check(version===api.version && input.stream===true && input.store===false && input.model===api.model,"ENVELOPE");
      check(!desk || !input.tools?.length,"DESK_TOOLS");
      const record={withheld:0,provided:body.includes("【手边一页】"),closing:body.includes("两边已经说定"),localTools:input.tools?.length??0};
      const messages=messagesOf(input,record,api.sanitize);
      check(desk || messages.some(m=>m.role==="user" && m.content.includes(turn.question)),"REDACTION");
      turn.record=record;
      const text=await call(turn.key,{messages,stream:true,maxTokens:desk?2550:2400});
      if(active!==turn || res.destroyed)return;
      turn.result=text;
      respond(input,res,text);
    }catch(e){
      turn.error=/^LIFE_[A-Z_]+$/u.test(e.message)?e.message:"LIFE_RELAY";
      res.writeHead(400).end();
    }
  };
  try{
    await isolatedDesktop({fixture,model:api.model,version:api.version,context:api.context},async({launch})=>{
      let session,desktop=await launch();
      try{
        const first=desktop.page,settings=await get(first);
        check(!settings.policy.enabled && !settings.policy.includeConversations && settings.model===api.model,"PROFILE");
        session=await first.evaluate(async()=>{
          const owner=window.companion,prefs=await owner.get();
          await owner.update({type:"preferences",expectedRevision:prefs.revision,patch:{recordHistory:true,innerLifeEnabled:true,
            proactiveLifeEnabled:false,conversationContinuity:"conversation",relationshipMode:"friend"}});
          return (await window.chatStore.create({mode:"chat",title:"临时试聊"})).id;
        });
        const activation=await edit(first,{type:"configure",patch:{enabled:true,automatic:false,includeConversations:false,dailyCalls:periods}});
        check(!activation.error,"PERMISSION");
        for(let period=1;period<=periods;period++){
          if(period===Math.ceil(periods/2)+1){
            const before=digest((await get(desktop.page,true)).works);
            await desktop.app.close();desktop=await launch();
            check(digest((await get(desktop.page,true)).works)===before,"RESTART");
            d.restores.push({period,at:Date.now()});
          }
          const {page}=desktop;
          active={key:period+"/desk",desk:true};
          const note=await edit(page,{type:"step"});
          check(!note.error && active.started && !note.view.policy.includeConversations,active.error?.slice(5)??"STEP");
          const view=await get(page,true);
          const newest=view.works[0];
          d.steps.push({period,at:view.last.at,today:view.today,outcome:note.outcome,
            ...(note.outcome==="saved"?{title:newest.title,edition:newest.editions.at(-1)}:{}),...active.record});
          active=undefined;
          save();
          for(let i=0;i<width;i++){
            const key=period+"/"+i;
            const before=d.turns.length;
            const user=replay?replay.turns[before].user:await call(key+"/partner",{stream:true,maxTokens:1200,messages:[
              {role:"system",content:systems},{role:"user",content:JSON.stringify({时间:new Date().toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}),
                刚打开聊天:i===0,最近的来往:d.turns.slice(-18).map(t=>[t.user,t.assistant])})}]});
            check(!invalid.test(user) && user.length<=240,"PARTNER");
            const at=Date.now();
            active={key:key+"/cyrene",desk:false,question:user};
            const row=await speak(page,session,user);
            check(active.result && row.assistant && row.counts===before+1 && (!row.link || row.opened),
              active.error?.slice(5)??"TRANSCRIPT");
            check(!invalid.test(row.assistant) && api.sanitize(row.assistant),"ANSWER");
            d.turns.push({period,i,at,user,...row,...active.record});
            active=undefined;
            print({period,i,turns:d.turns.length,provided:d.turns.at(-1).provided,link:row.link});
            save();
          }
        }
        const last=await get(desktop.page,true);
        d.works=last.works;
        check(d.turns.length===periods*width && d.steps.length===periods && !last.policy.includeConversations &&
          !last.policy.automatic && last.works.every(w=>w.origin==="self" || w.origin==="story"),"VERIFY");
      }finally{await desktop.app.close();}
    });
    d.status="done";d.finished=new Date().toISOString();d.seal=digest(d);
    save();return {done:label,turns:d.turns.length,works:d.works.length,calls:d.calls.length,seal:d.seal};
  }finally{api.close();}
}
