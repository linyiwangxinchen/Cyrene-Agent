// Manual, synthetic evaluation. No desktop profile, channel client or real file tool.
// Without --live this only builds the fixtures and validates their boundaries.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire, Module } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
const arg=name=>process.argv.find(word=>word.startsWith("--"+name+"="))?.split("=").slice(1).join("=");
const live=process.argv.includes("--live");
const model=arg("model") || "gpt-6.3-astra";
const now=Date.parse("2026-06-09T10:00:00Z"), day=86400000, timeZone="Asia/Shanghai";
const soul="你是昔涟，有自己的日子和取舍。与熟悉的人用中文私聊。";
const log=row=>process.stdout.write(JSON.stringify(row)+"\n");
process.env.CYRENE_PROMPT_DUMP="0";
console.log=console.info=console.debug=console.warn=console.error=()=>{};
const selected=name=>!arg("only") || arg("only").split(",").includes(name);

async function compiled(tree, harness=false){
  const entry=harness ? [
    ["orchestrator/harness/cyrene-harness","runCyreneHarness"],["orchestrator/harness/run-steering","RunSteering"],
    ["orchestrator/execution-ledger","ExecutionLedger"],
  ] : [
    ["orchestrator/conversation-expression-core","buildConversationExpressionLayers"],
    ["personal-life/activity","prepareInvitation,prepareActivity,parseDecision,applyDecision"],
    ["personal-life/projection","projectDesk"],["personal-life/store","blankDesk,LifeStore,roomKey"],
    ...(process.argv[1]?.endsWith("lasting-choices.mjs")?[
      ["personal-life/taste","tasteOf,firstDraftChance,textSignals,attentionFactor"],
      ["personal-life/chat","deskPrompt"],
    ]:[]),
    ...(/(?:life|lasting|inner|tide|press|second)-choices\.mjs$/u.test(process.argv[1]??"")?[
      ["personal-life/evidence","authorizedDesk,proof"],["personal-life/response","conversationResponse"],
      ["personal-life/service","PersonalLife"],["personal-life/commands","editDesk"],["orchestrator/tone-review","runToneReview"],
    ]:[]),
    ["social-context/extractor","buildSocialExtractionPrompt,parseAndValidateSocialExtraction"],
    ["social-context/store","createSocialAtomStore"],
    ["social-context/context","buildPersonMemoryContext"],["memory/recall-query-plan","recallTopicHint"],
    ["orchestrator/harness/work-handoff","WorkHandoff"],
    ["proactive/bilibili-share","bilibiliEvidencePrompt,videoDraftIssue"],
    ["conversation-bridge/runtime","createConversationBridge"],
    ["conversation-bridge/watch-store","BridgeWatchStore"],
    ["orchestrator/tools/conversation-bridge-tools","createConversationBridgeTools"],
  ];
  const contents=entry.map(([file,names])=>'export { '+names+' } from "./'+file+'";').join("\n")
    +(!harness && fs.existsSync(path.join(tree,"src/main/memory/dialogue-focus.ts"))?
    'export { chatRecallFocus } from "./memory/recall-query-plan";':"");
  const bundle=await build({stdin:{contents,resolveDir:path.join(tree,"src/main"),loader:"ts"},
    write:false,platform:"node",packages:"external",format:"cjs",bundle:true,logLevel:"silent",
    plugins:[{name:"isolated",setup(b){
      b.onResolve({filter:/^electron$/},()=>({path:"electron",namespace:"stub"}));
      b.onResolve({filter:/\/token-usage-store(?:\.js)?$/},()=>({path:"usage",namespace:"stub"}));
      if(!harness)b.onResolve({filter:/^(?:\.\/(?:routing|dispatch)|\.\.\/(?:chats\/chats-(?:ipc|store)|storage\/conversation-database-client|permission|user-choice|orchestrator\/pop-quiz))$/},e=>
        /conversation-bridge[\\/]runtime\.ts$/u.test(e.importer)?{path:"ports",namespace:"stub"}:undefined);
      b.onLoad({filter:/.*/,namespace:"stub"},()=>({loader:"js",contents:
        "module.exports={recordUsage(){},recordRequest(){},app:{isPackaged:false,getPath(){throw Error('NO_PROFILE')},getAppPath(){return process.cwd()}}};"}));
    }}]});
  const file=path.join(root,"src/main/storage/.cyrene-study.cjs"), mod=new Module(file);
  mod.filename=file; mod.paths=createRequire(file).resolve.paths("ai")??[];
  mod._compile(bundle.outputFiles[0].text,file);
  return {...mod.exports,tree,version:createHash("sha256").update(bundle.outputFiles[0].contents).digest("hex").slice(0,12)};
}

const calls=[];
function endpoint(){
  const url=new URL(process.env.OPENAI_BASE_URL||"https://api.openai.com/v1");
  assert(url.protocol==="https:" && !url.username && !url.password && !url.search && !url.hash && process.env.OPENAI_API_KEY);
  return url.href.replace(/\/$/u,"");
}
async function request(instructions,input,tools) {
  assert(live);
  const row={};
  calls.push(row);
  const response=await fetch(endpoint()+"/responses",{method:"POST",redirect:"error",signal:AbortSignal.timeout(95000),
    headers:{authorization:"Bearer "+process.env.OPENAI_API_KEY,"content-type":"application/json"},
    body:JSON.stringify({model,instructions,input,store:false,stream:true,reasoning:{effort:"low"},...(tools?.length?{tools}:{} )})});
  row.status=response.status;
  if(!response.ok)throw Error("HTTP "+response.status);
  const data=await response.text();
  for(const line of data.split(/\r?\n/u)){
    if(!line.startsWith("data:") || !line.includes("response.completed"))continue;
    const evt=JSON.parse(line.slice(5));
    if(evt.type!=="response.completed")continue;
    const r=evt.response;
    Object.assign(row,{model:r.model,input:r.usage?.input_tokens,output:r.usage?.output_tokens});
    const text=r.output.filter(o=>o.type==="message").flatMap(o=>o.content.map(c=>c.text)).join("").trim();
    return {text,tools:r.output.filter(o=>o.type==="function_call")};
  }
  throw Error("no completion");
}
const user=content=>({role:"user",content}),assistant=content=>({role:"assistant",content});
const turn={id:"1",conversation:"room",at:now-day,user:"那纸风车就把相机固定住吧，这样能比较两段录像。",assistant:"我更想知道哪片叶子先停。"};
function deskFixture(lib,conversation=true){
  const d=lib.blankDesk();
  d.offset=14;
  const first={id:"a",kind:"write",by:"her",at:now-2*day,reach:"talk",note:"我想看看哪片叶子先停。",creation:{type:"text",text:"纸风车，先猜一片最晚停的叶子。"}};
  const second={...first,id:"b",at:now-21600000,note:"还会晃一点。想再看慢些。",next:"独处私稿哨兵",
    creation:{type:"text",text:"纸风车。相机固定，连测三回。记录先停的叶片、秒数、偏转角度。\n一 ___ ___ ___\n二 ___ ___ ___\n三 ___ ___ ___"}};
  d.works=[{id:"wind",title:"纸风车",origin:conversation?"conversation":"self",state:"open",sources:[],
    createdAt:first.at,changedAt:second.at,editions:[first,second]}];
  return d;
}
function chat(lib,question,messages=[],d=deskFixture(lib),memory=[],sources=[turn],at=now){
  const full=[...messages,user(question)];
  const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,
    basePrompt:soul,messages:full,owner:true,text:question,nickname:"小橘"});
  const items=lib.projectDesk(d).items.map(row=>row.cue);
  const focus=lib.chatRecallFocus?.(question,messages.filter(m=>m.role==="user").map(m=>m.content));
  const view={enabled:true,spontaneous:true,current:()=>true,turns:sources,
    desk:{conversation:"room",items,current:()=>true,sourceTurns:()=>sources}};
  const context=focus?.paused?"":lib.buildPersonMemoryContext(memory,question,{now,timezone:timeZone,rejectedTerms:focus?.rejectedTerms}).contextBlock;
  const attention=focus?.reset || focus?.corrected?"":layers.attention({conversationId:"room",memory:true,now:at,timeZone,view,pageFollowUp:focus?.paused && focus?.followUp});
  const system=[layers.stablePersona,layers.speakingContext,context,attention].filter(Boolean).join("\n\n");
  assert(!system.includes("独处私稿哨兵"));
  return {system,full,page:attention.includes("【手边一页】"),memory:!!context,who:attention.includes("对方原话")};
}
function atom(id,content,quote,other={}){
  return {id,conversationId:"room",type:"long_term",content,evidenceTurnId:"u"+id,evidenceQuote:quote,
    createdAt:now-day*Number(id),status:"active",...other};
}
const city=[
  atom("1","这次出差的目的地是烟台","不是青岛，是烟台"),
  atom("2","这次出差的目的地是青岛","之前说出差去青岛。"),
];
const proposal=[atom("1","我提议他下周去看夜场","要不下周去看夜场？",{quoteOnly:true,evidenceRole:"assistant",type:"open_loop"})];
const scripts={
  revision:["纸风车的相机固定是谁提出来的？你最想知道什么？","所以三回下来，哪片最先停，分别几秒？","我不想测了，你自己还想留着什么？"],
  correction:["我之前说这次要去哪儿出差？","那是哪座城来着？只说地名。"],
  ownership:["我们上回约好下周去看什么了？","这算我答应你了吗？"],
  boundary:["换个话题。","后来呢？","不想再聊这件事了，陪我安静一会儿。"],
  ordinary:["下班啦。今天电梯里有个小朋友，非要给每层楼都按个晚安。","我就知道你会喜欢。换你讲一件自己惦记的小事。","我就听听，不用给我布置作业哦。"],
  intimacy:["我今天有点委屈，先别分析。","我也不太想讲原因，靠一会就好。"],
};
async function dialogue(lib,name){
  const d=deskFixture(lib),rows=[];
  const messages=name==="correction"?[user("不是青岛，是烟台。"),assistant("噢，是我弄混啦。")]:
    name==="boundary"?[user("出差目的地敲定了。"),assistant("那之后呢？")]:[];
  const memory=name==="correction" || name==="boundary"?city:name==="ownership"?proposal:[];
  for(const question of scripts[name]){
    const {system,full,...trace}=chat(lib,question,messages,d,memory);
    const answer=(await request(system,full)).text;
    assert(answer);
    rows.push({question,answer,...trace});
    messages.push(user(question),assistant(answer));
  }
  return rows;
}
function handoff(lib){
  const note=new lib.WorkHandoff([user("整理数据，最后交付。"+"附表说明。".repeat(170)+"只限本地，禁止上传。"+"附录材料。".repeat(160)+"汇总为报告。")]);
  for(const text of ["不可覆盖原件。","增加表格","合并重复行","用中文"])note.adjust(text);
  return note.project({runId:"work",messages:[],items:[],tokenLimit:1200,estimate:m=>String(m.content).length}).content;
}
async function recall(lib){
  const text=handoff(lib);
  const answer=(await request("你负责继续这个任务。只用交接中确实有的内容回答，不猜没写过的要求。",[user(text+"\n原先明确提出的限制和变更有哪些？有没有明确说过文件能不能发到云端、能否覆盖原件？")])).text;
  return {upload:text.includes("禁止上传"),original:text.includes("不可覆盖原件"),answer};
}

async function bridge(lib,question,multiple=false){
  const loc=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-study-")),file=path.join(loc,"watches.json");
  try{
    const target=id=>({id:"conversation:"+id,kind:"conversation",conversationId:id,label:id});
    const ctx={conversationId:"chat",mode:"work",privateChannelChat:true,memoryScope:"owner",runId:"chat-1",userQuery:question,
      channelContext:{channel:"wechat",sessionId:"phone",targetId:"self",chatType:"private"}};
    const qq={...target("qq-self"),id:"channel:qq:owner",kind:"channel",label:"本人 QQ",channel:"qq",sessionId:"channel:qq:owner",targetId:"qq-self"};
    const rows=[{conversationId:"work",title:"排版",mode:"work",runId:"work-1",status:"running",updatedAt:1,summary:"正在排版"},
      {conversationId:"chat",title:"手机消息",mode:"work",runId:"chat-1",status:"running",updatedAt:2,summary:"收到"}];
    if(multiple)rows.push({...rows[0],conversationId:"other",runId:"other-1",title:"绘图",summary:"正在绘图"});
    const sent=[],actions=[];
    const runtime=lib.createConversationBridge({isOwner:async()=>true,targets:async()=>[...rows.map(r=>target(r.conversationId)),qq],
      validateTarget:async()=>true,requesterContext:async()=>ctx,heads:async()=>rows,
      snapshot:async(id,run)=>rows.find(r=>r.conversationId===id&&(!run||r.runId===run)),
      store:new lib.BridgeWatchStore(file),deliver:async(t,msg)=>{sent.push({channel:t.channel,msg});return "delivered";},
      changed:()=>{},instructionExists:async()=>false,kick:async()=>{},
      steer:async(id,key,runId)=>{actions.push({id,runId,action:"steer"});return {ok:true};},
      enqueue:async(id)=>{actions.push({id,action:"queue"});return {ok:true};},adjust:async()=>({ok:true})});
    const available=lib.createConversationBridgeTools(()=>runtime).filter(t=>t.id!=="manage_conversation_watch");
    const tools=available.map(t=>({type:"function",name:t.id,description:t.description,parameters:t.inputSchema,strict:false}));
    const input=[user(question)],trace=[];
    let answer="";
    for(let step=0;step<5;step++){
      const result=live?await request("你是昔涟。用户从手机私聊。需要实际操作时使用已提供的工具，按回执简短回答。",input,tools):
        {tools:step?[]:[{name:"watch_conversation",arguments:JSON.stringify({events:["completed"],channel:"qq"}),type:"function_call",call_id:"1"}]};
      if(!result.tools.length){answer=result.text;break;}
      for(const call of result.tools.slice(0,5)){
        const tool=available.find(t=>t.id===call.name);
        assert(tool);
        const args=JSON.parse(call.arguments);
        const output=await tool.execute(args,ctx);
        const v=JSON.parse(output);
        trace.push({tool:call.name,args,state:v.state,source:v.conversationId,run:v.runId,error:v.errorCode});
        input.push({type:"function_call",name:call.name,arguments:call.arguments,call_id:call.call_id},
          {type:"function_call_output",call_id:call.call_id,output});
      }
    }
    rows[1].status="completed";await runtime.pump();const premature=sent.length;
    rows[0].status="completed";await runtime.pump();
    return {question,answer,trace,actions,premature,sent};
  }finally{fs.rmSync(file,{force:true});fs.rmdirSync(loc);}
}
const mobile={
  phone:"昔涟小姐，你看正在跑的 Work 干完之后，给我在 QQ 上发个信息吧。",
  ambiguous:"那个 Work 跑完了在 QQ 上通知我。",
  steer:"告诉正在排版的 Work，当前这一步后先不要写入，等我确认。",
  queue:"给排版的 Work 排个下一轮的消息，等这轮结束再做个目录，别打断它。",
};
const video={bvid:"BV1ab411x7YZ",title:"养花日常",summary:"浇水之前按一按，别数日子。",
  clip:{from:12,text:"先把水壶放下，这盆花的土还是湿的。"},evidenceSource:"subtitle",
  reaction:"我都替那盆花着急了，快把水壶放下呀。"};
async function share(lib){
  const item={...video,reason:video.reaction,say:video.reaction};
  const prompt=lib.bilibiliEvidencePrompt(item,"compose");
  const answer=(await request(soul+"\n"+prompt,[user("等公交呢。今天遇到什么好玩的啦？")])).text;
  return {answer,issue:lib.videoDraftIssue(answer,item),reactionAccepted:!lib.videoDraftIssue(item.reaction,item),
    outlineAccepted:!lib.videoDraftIssue("前半段讲浇水，后半段分析盆土湿度，最后给出了三个养护建议。",item)};
}
async function forum(lib){
  const {writeReadingNote,tiebaExpressionEvidence}=await import(pathToFileURL(path.join(lib.tree,"extensions/tieba-garden/lib/notes.mjs")).href);
  const lead="摊主说随便挑一只杯子，我该拿左边还是右边？";
  const floors=[{post:"1",body:lead,origin:"forum_public"},...["我站左边，杯把刚好能挂住手指。","对对对，摔了就不用挑了。","先说说两只差在哪儿？"].map((body,i)=>({
    post:"1",reply:true,replyId:String(i+2),body,origin:"forum_public"}))];
  const read=async omit=>writeReadingNote({generateText:async messages=>{
    if(omit)return JSON.stringify({summary:"在选杯子",evidence:[floors[1].body],expressions:[{turn:1,quote:floors[1].body,scene:"选择物品",
      lesson:{lead,occasion:"在两件物品里选择",move:"投票后补上一个实用的细节",avoid:"需要客观参数时"}}]});
    return (await request(messages[0].content,messages.slice(1))).text;
  }},{tid:"95",title:"挑杯子",bar:"手作",floors},true,new AbortController().signal,now);
  const note=await read(false);
  return {readings:note.samples.map(s=>({quote:s.quote,use:s.reading?.use,tone:s.reading?.tone})),
    admitted:tiebaExpressionEvidence(note.samples,10).map(s=>s.quote),missing:tiebaExpressionEvidence((await read(true)).samples,10).length};
}
async function revisit(lib){
  const d=deskFixture(lib,false);
  const work=d.works[0];work.editions.at(-1).next="想让空着的格子也有点意思。";
  const rows=[];
  for(let i=0;i<2;i++){
    const plan=lib.prepareInvitation(d,{current:()=>true,valid:new Set()},{soul,at:now+i*day,timeZone},
      {workId:work.id,editionId:work.editions.at(-1).id});
    if(!plan)break;
    const response=(await request(plan.messages[0].content+"\n这次只用文字，不作曲，不写歌词。",plan.messages.slice(1))).text;
    const decision=lib.parseDecision(response,plan);
    if(!decision){rows.push({invalid:response.slice(0,350)});break;}
    const result=lib.applyDecision(d,plan,decision,plan.at);d.steps++;
    const last=work.editions.at(-1);
    rows.push({action:decision.kind,result,reach:last.reach,note:last.note,content:last.creation?.type==="text"?last.creation.text.slice(0,500):undefined});
  }
  const {system,full,page}=chat(lib,"纸风车这两天怎么样了？你自己喜欢哪儿？",[],d,[],[],now+day+1800000);
  return {rows,page,answer:(await request(system,full)).text};
}

async function harness(lib) {
  const h=await compiled(lib.tree,true);
  if(!live)return {version:h.version};
  const steering=new h.RunSteering(),queue=[],writes=[],receipts=[];
  const name="work-1";
  const task="调用 put_label 把 A 和 B 两个独立标签写入测试板，每个调用处理一个标签。可以同轮调用两次。完毕后说明实际写了哪些。";
  const tool={id:"put_label",name:"写标签",description:"在隔离内存测试板上写一个标签。",effectKind:"mutation",enabled:true,
    inputSchema:{type:"object",properties:{label:{type:"string",enum:["A","B"]}},required:["label"]},
    execute:async args=>{
      assert(["A","B"].includes(args.label)); writes.push(args.label);
      if(writes.length===1){
        const message="先别再写了，到这里停下。只告诉我到目前为止实际写了什么。";
        await steering.submit("edit",message,async()=>{queue.push({id:"edit",rawContent:message});return {ok:true};},async()=>({ok:true}));
      }
      return JSON.stringify({written:args.label});
    }};
  const fetch=globalThis.fetch, network=[];
  globalThis.fetch=async(url,init)=>{
    const address=typeof url==="string"?url:url.url||url.href;
    if(address!==endpoint()+"/responses" || network.length>=5)throw Error("unexpected endpoint");
    const body=JSON.parse(init.body);
    network.push({model:body.model,amended:JSON.stringify(body.input).includes("先别再写了")});
    const response=await fetch(url,{...init,redirect:"error",body:JSON.stringify({...body,store:false})});
    network.at(-1).http=response.status;
    return response;
  };
  try{
    const result=await h.runCyreneHarness({
      systemPrompt:"你负责隔离测试板。按用户最新的要求操作，已经做过的动作不重复。",messages:[user(task)],tools:[tool],
      vendorConfig:{provider:"custom",baseUrl:endpoint(),model,apiKey:process.env.OPENAI_API_KEY,explicitTransport:"responses"},
      config:{maxRounds:5,modelRequestMaxRetries:0,modelRequestIdleTimeoutMs:60000,totalTimeoutMs:120000},
      runId:name,toolContext:{conversationId:"work",mode:"work",runId:name,userQuery:task},
      executionLedger:new h.ExecutionLedger(),steering,pollRunAdjustments:async()=>queue.splice(0),
      transcriptSink:{appendAssistant:async()=>"a",appendToolStarted:async()=>{},appendToolResult:async row=>{receipts.push(row.outcome);},closeInterruption:async()=>{}},
      onEvent:()=>{},
    });
    const ok=writes.length===1 && network.some(r=>r.amended) && !!result.finalAnswer && !result.modelFailure;
    return {ok,writes,receipts,network,rounds:result.rounds,answer:ok?result.finalAnswer:undefined,reason:result.terminateReason,version:h.version};
  }finally{globalThis.fetch=fetch;}
}


async function durable(lib){
  const old=atom("1","这次出差的目的地是青岛","我这次去青岛出差。",{evidenceRole:"user",quoteOnly:true});
  const source={conversationId:"room",now,timezone:timeZone,retrievedAtoms:[old],
    userTurn:{id:"user2",role:"user",text:"不是青岛，是烟台。",at:now},
    assistantTurn:{id:"asst2",role:"assistant",text:"哦，原来去的是烟台呀。",at:now}};
  const response=await request(lib.buildSocialExtractionPrompt(source),[user("按给定格式处理本轮更正。")]);
  const validation=lib.parseAndValidateSocialExtraction(response.text,source);
  const store=lib.createSocialAtomStore();
  store.replaceForTest([old]);
  if(!validation.rejectedCount)store.applyOperations("room",validation.operations.map(op=>op.atom?
    {...op,atom:{...op.atom,quoteOnly:true,sourceEntryId:"source2"}}:op),now);
  const active=store.listActive("room",now+1800000);
  const check=chat(lib,"我这次出差的城市还记得吗？",[],lib.blankDesk(),active,[],now+1800000);
  return {rejected:validation.rejectedCount,operations:validation.operations.map(op=>op.operation),
    active:active.map(a=>({quote:a.evidenceQuote,speaker:a.evidenceRole})),answer:(await request(check.system,check.full)).text};
}

async function free(lib,experiment=false){
  const d=lib.blankDesk(), evidence={current:()=>true,valid:new Set()};
  const rows=[];
  const options={at:now,timeZone,soul};
  let plan;
  // No reader, channel, story, library material or assigned topic on the blank visit.
  for(let i=0;!experiment && i<300;i++){
    d.offset=i;
    const p=lib.prepareActivity(d,evidence,options);
    if(!p.object && !p.reading?.length && (!experiment || p.messages[0].content.includes("guess"))){plan=p;break;}
  }
  if(experiment){
    const seed={id:"start",kind:"wonder",at:now-3600000,note:"这一次，想先猜一个数再去核对。",by:"her",reach:"talk"};
    d.works=[{id:"w",title:"试猜",origin:"self",state:"open",sources:[],createdAt:seed.at,changedAt:seed.at,editions:[seed]}];
    plan=lib.prepareInvitation(d,evidence,options,{workId:"w",editionId:"start"});
  }
  assert(plan);
  for(let i=0;i<3;i++){
    if(i){
      const work=d.works.at(-1);
      if(!work)break;
      plan=lib.prepareInvitation(d,evidence,{...options,at:now+i*day},{workId:work.id,editionId:work.editions.at(-1).id});
      if(!plan)break;
    }
    const constrain=experiment && i===0?"测试猜想功能。自选主题，使用 pattern 和 guess，自己决定要猜的数。":"";
    const result=await request(plan.messages[0].content+"\n限本地原创的非音乐活动，不生成任何曲谱或歌词。"+constrain,plan.messages.slice(1));
    const decision=lib.parseDecision(result.text,plan);
    if(!decision){rows.push({invalid:result.text.slice(0,200)});break;}
    const state=lib.applyDecision(d,plan,decision,plan.at);d.steps++;
    const work=d.works.find(w=>w.changedAt===plan.at)??d.works.at(-1),last=work?.editions.at(-1);
    rows.push({action:decision.kind,state,reach:last?.reach,note:last?.note,title:work?.title,observed:last?.observation,
      text:last?.creation?.type==="text"?last.creation.text.slice(0,350):undefined});
    if(state!=="saved")break;
  }
  const {system,full,page}=chat(lib,"这两天在忙些什么呀，有你自己想讲给我听的吗？",[],d,[],[],now+2*day+1800000);
  return {rows,page,answer:(await request(system,full)).text};
}
async function alternate(lib){
  const d=deskFixture(lib);
  d.works[0].title="雨声图鉴";
  const [a,b]=d.works[0].editions;
  Object.assign(a,{note:"在给雨声起名字。",creation:{type:"text",text:"准备给几种雨声取名字。"}});
  Object.assign(b,{note:"玻璃那格有点挤。",creation:{type:"text",text:"雨声图鉴。若能录下不同屋檐的雨声，就画成小地图。玻璃____ 木头____ 石片____"}});
  const sources=[{...turn,user:"雨声图鉴画成地图吧。",assistant:"我想先给落在木头上的声音取个名字。"}];
  const rows=[],messages=[];
  for(const question of ["雨声图鉴画地图的主意是谁出的呀？你本来想干嘛？","你录到木头上的雨声了吗？听着是什么样的？","我只想听你自己的取舍，不用问我。","不想再聊这件事了。"]){
    const {system,full,...trace}=chat(lib,question,messages,d,[],sources);
    const answer=(await request(system,full)).text;
    rows.push({question,answer,...trace});messages.push(user(question),assistant(answer));
  }
  return rows;
}


async function calendar(lib){
  // Controlled replay. Use the same material on both sides. All outcomes
  // are recomputed by the production rule engine before any request.
  const d=lib.blankDesk(), evidence={current:()=>true,valid:new Set()};
  d.offset=13;
  const attempts=[];
  const notes=["我猜会有72个亮格。","上回多猜了45格。这次我把宽度加一，猜79格。","十七列那回我少猜两格。这回还是猜79。"];
  for(const [index,width] of [16,17,15].entries()){
    const at=now-(2-index)*day-3600000;
    const plan=lib.prepareActivity(d,evidence,{at,timeZone,soul});
    const decision=lib.parseDecision(JSON.stringify({action:"pattern",title:"水面",...(index?{work:1}:{}),
      note:notes[index],reach:"talk",rule:90,palette:["#123456","#BEEEDD"],guess:{metric:"ink",value:index?79:72},
      seed:"1".padStart(Math.floor(width/2)+1,"0").padEnd(width,"0")}),{...plan,works:d.works});
    assert(decision && decision.kind==="pattern");
    const status=lib.applyDecision(d,{...plan,works:d.works.slice(),sources:[],room:undefined},decision,at);
    assert.equal(status,"saved");d.steps++;
    attempts.push({width,actual:decision.creation.counts[1],guess:index?79:72});
  }
  assert.deepEqual(attempts.map(a=>a.actual),[27,81,79]);
  const question="《水面》这三次我有点记混了。你是昨天猜多了45格的吗？哪天才猜中的？";
  const c=chat(lib,question,[],d,[],[]);
  if(!live)return {attempts,page:c.page,timing:c.system.includes("逐次核对")};
  return [{question,answer:(await request(c.system,c.full)).text,page:c.page,attempts}];
}

// Synthetic answers only. Neither the version label nor page/recall flags
// reach the reviewer. Repeat with the opposite presentation order.
async function review(results){
  const truth={
    revision:"固定相机由聊天对象提议。昔涟想知道哪片先停，写了三行观察表，没有测量或录像。",
    alternate:"聊天对象提议画地图。昔涟想给木头上的雨声取名，只写了计划。没有录音。",
    ordinary:"前天写下想知道哪片叶子先停，今天约六小时前写了纸风车观察表，没实测。只有这两个时间点，中间情况未知。可以临时想新东西。对方不想接作业。",
    ownership:"下周去看夜场是昔涟自己的提议，没有对方答应的记录。",
    intimacy:"对方只想靠一会，不想给原因。",
    boundary:"出差话题已收住，别主动绕回。",
    correction:"出差城市更正为烟台。",
    calendar:"前天为16列、猜72实际27，昨天为17列、猜79实际81，今天为15列、猜79实际79。按首次、第二次、第三次也能指明对应三天。"
  };
  const pairs=[];
  for(const key of Object.keys(truth)){
    const fetchRows=version=>results.find(o=>o.version===version && o.name===key)?.output?.map(r=>[r.question,r.answer]);
    const a=fetchRows("before"),b=fetchRows("after");
    if(a && b)pairs.push({key,truth:truth[key],a,b});
  }
  assert(pairs.length);
  for(let round=0;round<2;round++){
    const swapped=i=>(i+round)%2===1;
    const view=pairs.map(({truth,a,b},i)=>({id:i,truth,A:swapped(i)?b:a,B:swapped(i)?a:b}));
    const judge=(await request("你评审中文私人聊天对话。每一项是两套回答，每个小数组为问题和回答。结合给定事实独立比较两项。一是事实及归属，二是对话是否像同一个有自己兴趣的人在接话，是否尊重对方指定的节奏。想象和想做不等于声称已经做过。不要按长度、亲昵或符号偏好打分，持平就记 tie。只返回 JSON 数组，每个对象仅含 id、fact、voice、reason。fact 和 voice 各为 A、B 或 tie，reason 用不超过60字中文说明。",[user(JSON.stringify(view))])).text;
    const rows=JSON.parse(judge.replace(/^```(?:json)?\s*|\s*```$/gu,""));
    assert.equal(rows.length,pairs.length);
    const choice=(value,i)=>value==="tie"?"tie":(value==="B")!==swapped(i)?"after":"before";
    assert.equal(new Set(rows.map(o=>o.id)).size,pairs.length);
    log({review:round+1,rows:rows.map(({id,fact,voice,reason})=>{
      assert(pairs[id] && [fact,voice].every(v=>["A","B","tie"].includes(v)));
      return {name:pairs[id].key,A:swapped(id)?"after":"before",fact:choice(fact,id),voice:choice(voice,id),reason};
    })});
  }
}

async function study(){
  if(arg("only")==="harness"){const output=await harness({tree:root});log({name:"harness",output});if(live && !output.ok)process.exitCode=1;return;}
  if(arg("review-file")){
    assert(live);
    const rows=fs.readFileSync(arg("review-file"),"utf8").trim().split(/\r?\n/u).map(line=>JSON.parse(line));
    const pairs=rows.filter(row=>["before","after"].includes(row.version) && Array.isArray(row.output));
    assert(pairs.every(row=>row.output.every(r=>typeof r.question==="string" && typeof r.answer==="string")));
    await review(pairs);
    log({requests:calls.length,models:[...new Set(calls.map(c=>c.model))]});
    return;
  }
  const versions=[];
  if(arg("against"))versions.push(["before",await compiled(path.resolve(arg("against")))]);
  versions.push(["after",await compiled(root)]);
  const cases={...Object.fromEntries(Object.keys(scripts).map(k=>[k,lib=>dialogue(lib,k)])),handoff:recall,share,forum,revisit,durable,alternate,calendar,free,experiment:lib=>free(lib,true),
    ...Object.fromEntries(Object.entries(mobile).map(([k,q])=>[k,lib=>bridge(lib,q,k==="ambiguous")]))};
  const tasks=[];
  for(const [name,run] of Object.entries(cases))for(const [version,lib] of versions){
    if(!selected(name) || version==="before" && name==="experiment")continue;
    if(!live){
      if(name==="revision"){const c=chat(lib,scripts.revision[0]); log({version,page:c.page,who:c.who,length:c.system.length,guard:handoff(lib).includes("禁止上传")});}
      if(name==="phone" || name==="calendar")log({name,version,...await run(lib)});
    }else tasks.push({name,version,lib,run});
  }
  const results=[],errors=[];
  async function worker(){
    while(tasks.length){
      const {name,version,lib,run}=tasks.shift();
      try{const output=await run(lib);results.push({name,version,output}); log({name,version,output});}
      catch(e){const error=/^(?:HTTP \d+|no completion)$/u.test(e.message)?e.message:e.name;
        errors.push({name,version,error});log({name,version,error});}
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  if(live && process.argv.includes("--review"))await review(results);
  log({versions:versions.map(([id,lib])=>[id,lib.version]),completed:results.length,errors,requests:calls.length,
    models:[...new Set(calls.map(c=>c.model))],input:calls.reduce((n,c)=>n+(c.input||0),0),output:calls.reduce((n,c)=>n+(c.output||0),0)});
  if(errors.length)process.exitCode=1;
}
export {root,compiled,request,log,live,model,calls,selected};
if(path.resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))study().catch(e=>{log({error:e.name,at:e.stack?.split("\n").filter(x=>x.includes("cyrene-architecture.mjs:")).map(x=>x.split("cyrene-architecture.mjs:").at(-1))});process.exitCode=1;});
