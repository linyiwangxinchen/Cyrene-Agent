// npm/pnpm run verify:cyrene-continuity after build:web. All traffic stays on
// loopback. Use only a newly created profile, synthetic exchanges and a mock
// model. This exercises the production shared core and the compiled settings UI.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname,"../..");
const require = createRequire(import.meta.url);
const data = await mkdtemp(path.join(os.tmpdir(),"cyrene-isolated-continuity-"));
const workspace = path.join(data,"workspace"); await mkdir(workspace);
process.env.CYRENE_DATA_DIR=data;
process.env.CYRENE_APP_ROOT=root;
process.env.CYRENE_PROMPT_DUMP="0";
process.chdir(root);
const { createWebServer } = require(path.join(root,"dist/server/server/index.js"));
const requests=[],events=[],results=[];
const credentials={username:"sandbox",password:randomUUID()};
let reply="收到。";
const fixtureModel=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(Buffer.from(chunk));
  let body;
  try { body=JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {res.writeHead(400);res.end();return;}
  requests.push(body.messages??[]);
  const material=JSON.stringify(body.messages??[]);
  const content=material.includes("sessionSummary") && material.includes("workspaceSummary") ?
    JSON.stringify({sessionSummary:"本地对话。",workspaceSummary:"临时工作区。"}) : reply;
  if (!body.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 } })); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish_reason = null, usage) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`);
  chunk({ role: 'assistant' });
  { chunk({ content }); chunk({}, 'stop'); }
  res.write(`data: ${JSON.stringify({ id: 'fixture', model: body.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 } })}\n\ndata: [DONE]\n\n`); res.end();
});
await new Promise(resolve => fixtureModel.listen(0, '127.0.0.1', resolve));
const modelUrl = `http://127.0.0.1:${fixtureModel.address().port}/v1`;

const temporary={version:1,sessions:[],recentProjects:[workspace],settings:{
  general:{uiTheme:"charcoal-pink",uiThemeRadius:true,chatToneReviewEnabled:false,chatToolsEnabled:false,stickerEnabled:false,
    momentsEnabled:false,cyreneMomentsPostingEnabled:false,cyreneMomentsReactionsEnabled:false,momentsCharacterReactionsEnabled:false,
    proactiveChatMode:"off",plugins:{}},
  config:{memoryMode:"summary",runtimeSync:"off"},
  modelProfiles:[{id:"local",provider:"ChatGPT（OpenAI）",displayName:"Local test",apiKey:"local-only",
    baseUrl:modelUrl,explicitTransport:"openai",model:"fixture-model",models:["fixture-model"]}],defaultModelProfileId:"local",
}};
await writeFile(path.join(data,"web-data.json"),JSON.stringify(temporary));
await writeFile(path.join(data,"web-features.json"),JSON.stringify({profile:{nickname:"小橘",timezone:"Asia/Shanghai"},
  channels:{wechat:{enabled:false},feishu:{enabled:false},qq:{enabled:false},qqbot:{enabled:false}},
  memory:{l0:{},l1:{},l2:[],reflections:[]},schedules:[],knowledge:{enabled:false,collections:[]},
  moments:{posts:[],comments:[],reactions:[]},enabledPlugins:{}}));
const options={dataDir:data,secureCookies:false,setupToken:randomUUID(),sharedCore:true,
  staticRoot:path.join(root,"dist/renderer"),promptRoot:path.join(root,"prompts"),
  logger:{info(){},warn(){},error(){}}};
let handle = createWebServer(options);
await new Promise(resolve => handle.server.listen(0, '127.0.0.1', resolve));
let base = `http://127.0.0.1:${handle.server.address().port}`;
let cookie = '', clientToken = '', socket;
async function http(route, method = 'GET', body, headers = {}) {
  const response = await fetch(base + route, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text(); let value; try { value = JSON.parse(text); } catch { value = text; } return { response, value };
}
async function invoke(channel, ...args) { const { response, value } = await http('/api/core/invoke', 'POST', { channel, args }, { 'X-Cyrene-Client': clientToken }); if (!response.ok) throw new Error(`${channel}: ${JSON.stringify(value)}`); return value; }
async function send(channel, ...args) { const result = await http('/api/core/send', 'POST', { channel, args }, { 'X-Cyrene-Client': clientToken }); assert.equal(result.response.status, 200); }

const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(predicate, label, timeout = 15000) { const deadline = Date.now() + timeout; while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await delay(30); } }
async function run(session, text) {
  const turnId = `user-${randomUUID()}`;
  const prior = events.length;
  const ack = await invoke('agui:run', { sessionId: session.id, currentUser: { turnId, text, visibleContent: text }, assistantTurnId: `assistant-${randomUUID()}`, styleId: 'default' });
  assert.equal(ack.success, true, JSON.stringify(ack));
  await waitFor(() => events.slice(prior).some(event => event.channel === 'agui:event' && ['RUN_FINISHED', 'RUN_ERROR'].includes(event.args[0]?.type) && event.args[0]?.runId === ack.runId), 'agent terminal', 45000);
  const stream = events.slice(prior).filter(event => event.channel === 'agui:event' && event.args[0]?.runId === ack.runId).map(event => event.args[0]);
  const error = stream.find(event => event.type === 'RUN_ERROR'); assert.equal(error, undefined, JSON.stringify(error));
  const finished = stream.find(event => event.type === 'RUN_FINISHED');
  assert.equal(finished?.result?.status, 'success', JSON.stringify(finished));
  await send('agui:run-persisted', { runId: ack.runId, sessionId: session.id });
}
let browser;
async function auth(first=false) {
  if (first) {
    const init=await http("/api/auth/bootstrap","POST",credentials,{"X-Cyrene-Setup-Token":options.setupToken});
    assert.ok(init.response.ok);
  }
  const login=await http("/api/auth/login","POST",credentials);
  assert.equal(login.response.status,200);
  cookie=login.response.headers.get("set-cookie").split(";")[0];
  socket=new WebSocket(base.replace("http:","ws:")+"/ws",{headers:{Cookie:cookie}});
  socket.on("message",raw=>{
    const e=JSON.parse(String(raw));
    if(e.type==="ready")clientToken=e.clientToken;
    if(e.type==="CORE_EVENT")events.push(e);
  });
  await waitFor(()=>clientToken,"websocket");
  await handle.startChannels(); // All actual channels are disabled in the generated test profile.
}
const snapshot=()=>invoke("companion:get");
async function preferences(patch) {
  const before=await snapshot();
  await invoke("companion:update",{type:"preferences",patch,expectedRevision:before.revision});
  const after=await snapshot();
  for(const [k,v] of Object.entries(patch))assert.equal(after.relationship[k],v);
}
async function restart(){
  socket.close();
  await handle.close();socket=undefined;clientToken="";cookie="";
  handle=createWebServer(options);
  await new Promise(resolve=>handle.server.listen(0,"127.0.0.1",resolve));
  base="http://127.0.0.1:"+handle.server.address().port;
  await auth();
  console.log("restarted");
}
async function checkTurn(session,user,response,expectation={}) {
  const start=requests.length;
  reply=response;
  await run(session,user);
  const q=requests.slice(start).find(row=>JSON.stringify(row).includes(user));
  assert.ok(q,"No model request for "+user);
  const context=JSON.stringify(q);
  const seen={
    story:context.includes("【昔涟的往事】"),taste:context.includes("两人聊到"),vote:context.includes("【我当时投的那一票】"),
    draft:context.includes("【一起写到这里】"),reaction:context.includes("【聊起过的作品】"),
    call:context.includes("【一起定下的接话】"),idea:context.includes("【我当时的主意】"),
    reveal:context.includes("【等他自己说】"),
    sharedName:context.includes("【我们一起做的事】"),
    personalIdea:context.includes("【我自己起过的念头】"),
    life:context.includes("【手边一页】"),
  };
  results.push({user,...seen});
  console.log(user,Object.keys(seen).filter(key=>seen[key]).join(",")||"-");
  for(const [key,value] of Object.entries(expectation))assert.equal(seen[key],value,user+" "+key);
  return context;
}
async function settings() {
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1300,height:960},locale:"zh-CN"});
 await context.route("**/*",route=>route.request().url().startsWith(base+"/")?route.continue():route.abort());
 const page=await context.newPage();
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 page.setDefaultTimeout(15000);
 const button=name=>page.getByRole('button',{name,exact:true});
 const target=id=>page.locator('[data-settings-search-id="companionContinuity.'+id+'"]');
 async function search(word,title,id) {
   await button("搜索设置").click();
   await page.getByPlaceholder("搜索设置名称或关键词").fill(word);
   await page.getByRole("option",{name:title,exact:true}).click();
   await target(id).waitFor();
   await page.waitForFunction(id=>document.querySelector('[data-settings-search-id="companionContinuity.'+id+'"]')?.classList.contains("cy-settings-search-highlight"),id,{timeout:2500});
   await target(id).scrollIntoViewIfNeeded();
 }
 try {
   await page.goto(base+"/web/");
   await page.getByLabel("账号",{exact:true}).fill(credentials.username);
   await page.getByLabel("密码",{exact:true}).fill(credentials.password);
   await button("登录").click();
   await button("查看免责声明").click();
   await button("接受并继续").click();
   await button("设置").click();
   await search("原著","私聊时回想原著经历","story");
   const story=target("story").getByRole("switch");
   assert.equal(await story.getAttribute("aria-checked"),"true");
   await story.click();
   await page.getByRole("tab",{name:"能力与权限"}).click();
   await search("共同记忆","延续相处中的小事","scope");
   assert.equal(await story.getAttribute("aria-checked"),"false");
   assert.equal((await snapshot()).relationship.storyRecall,true);
   await target("scope").locator(".ant-select").click();
   await page.getByText("同一渠道、同一人的私聊",{exact:true}).last().click();
   await page.getByText(/新记录的内容/).waitFor();
   await page.locator(".ant-select-dropdown:visible").waitFor({state:"hidden"});
   await button("保存相处偏好").click();
   await page.getByText("已保存，下次回应会使用当前设置。",{exact:true}).first().waitFor();
   const saved=await snapshot();
   assert.equal(saved.relationship.storyRecall,false);
   assert.equal(saved.relationship.conversationContinuity,"recipient");
   assert.equal(saved.relationship.proactiveLifeEnabled,false);
   await search("虚拟生活","昔涟的独处时间","life");
   assert.equal(await target("life").getByRole("switch",{name:"开启独处时间"}).getAttribute("aria-checked"),"false");
   await page.setViewportSize({width:390,height:844});
   await button("设置导航").click();
   await search("共同记忆","延续相处中的小事","scope");
   await page.waitForFunction(()=>!document.querySelector('.cy-settings-page.is-mobile-nav-open'));
   const fit=await target("scope").evaluate(el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,
     width:innerWidth,scroll:document.body.scrollWidth,select:el.querySelector(".ant-select").getBoundingClientRect().right}));
   console.log("mobile",fit);
   assert.ok(fit.left>=0&&fit.right<=fit.width+1&&fit.scroll<=fit.width+1&&fit.select<=fit.width+1);
   assert.deepEqual(errors,[]);
 } finally {await browser.close();browser=undefined;}
}
try {
 await auth(true);
 const initial=(await snapshot()).relationship;
 console.log("defaults",initial.storyRecall,initial.conversationContinuity,initial.recordHistory,initial.relationshipMode);
 assert.equal(initial.conversationContinuity,"conversation");
 assert.equal(initial.storyRecall,true);
 assert.equal(initial.proactiveLifeEnabled,false);
 assert.equal(initial.recordHistory,true);
 const newChat=title=>invoke("chats:create",{title,mode:"chat"});
 const one=await newChat("手边的奶茶");
 const ask="你以前喜欢桂花乌龙茶吗？",story="昔涟，想听你讲讲那次从村子准备出发的事。";
 await checkTurn(one,"奶茶还是桂花乌龙茶，你选。","人家更喜欢桂花乌龙茶呀。",{taste:false});
 await restart();
 await checkTurn(one,ask,"那股桂花香，小橘也想试试吗？",{vote:true});
 await checkTurn(one,story,"那回，行李还没收好，开拓者就想偷看呢。",{story:true});
 await settings();
 await restart();
 const saved=await snapshot();
 assert.equal(saved.relationship.storyRecall,false);
 assert.equal(saved.relationship.conversationContinuity,"recipient");
 const two=await newChat("趁热喝");
 await checkTurn(two,ask,"你猜？",{taste:false,vote:false});
 await checkTurn(two,story,"想听哪段呀？",{story:false});
 await checkTurn(two,"你想试试摄影吗？","我想学摄影！",{story:false});
 const three=await newChat("喜欢的事");
 await checkTurn(three,"你以前喜欢摄影吗？","还挺想试一试的。",{taste:true});
 // Delete only the synthetic source session just created in this process.
 // Scope stays wide until the following check, so a disappearing cue is
 // evidence of invalidation rather than a side effect of switching it off.
 assert.equal(await invoke("chats:delete",two.id),true);
 const afterDeletion=await newChat("撤去出处");
 await checkTurn(afterDeletion,"你以前喜欢摄影吗？","这会儿想拿起来看看。",{taste:false});
 await preferences({conversationContinuity:"off"});
 await checkTurn(three,"你以前喜欢摄影吗？","不知道耶。",{taste:false});
 await checkTurn(three,"我借你试试钢琴，你觉得呢？","我最近对钢琴感兴趣。",{taste:false});
 await preferences({storyRecall:true,conversationContinuity:"conversation"});
 await checkTurn(three,"你以前喜欢钢琴吗？","现在想试试呀。",{taste:false});
 await checkTurn(three,story,"开拓者一早便来找我。",{story:true});
 // Use real writes, real persistence and a fresh worker. A keyword in the
 // visible transcript is not enough: require the cue in the model request.
 const project=await newChat("一起写童话");
 await checkTurn(project,"我们来写个童话。我先写第一句，小蜗牛借了根桅杆。你接。","樱桃把落在地上的叶子送给它当船帆。");
 await checkTurn(project,"小蜗牛捧着叶子：“等春天来了，咱们一起出海吧。”","樱桃认真地点点头：“我去叫醒春天。”");
 const choice=await newChat("她自己最想学的事");
 await checkTurn(choice,"挑件你自己真心想学的东西讲给我听吧。","我想学捏陶。想做一只只装两颗糖的小碗。");
 const naming=await newChat("给她想出来的名字留位置");
 await checkTurn(naming,"我想把一张写满了字的纸做成一盏小灯。","那我给这盏小灯挑个名字：**一页晚风**。灯光要淡。");
 await checkTurn(naming,"一页晚风挺好，灯光只要够看清几个字就行。","嗯，让字自己慢慢亮起来。");
 const ink=await newChat("最想试的第一步");
 await checkTurn(ink,"你想学什么？","我想学木版年画。想看看两种颜色叠在一起会怎样。");
 await checkTurn(ink,"你为什么挑这个？","我偏偏喜欢那点颜色没对齐的边。");
 const friends=await newChat("私聊里的半句暗号");
 await checkTurn(friends,"下次我说松鼠进窝，就表示我收工啦。你会接我哪半句？你来挑。","那我想回：“来，抱抱我家小松鼠♪”");
 await checkTurn(friends,"好，那就这么定了。","说定啦。");
 const songs=await newChat("一首歌的结尾");
 await checkTurn(songs,"安利你一首歌《水珠搬家》。","想听听它的调子。");
 await checkTurn(songs,"我最喜欢结尾那几下鼓点，有点像踩水坑。","好像会溅到我呀。");
 const secret=await newChat("等我自己揭晓");
 await checkTurn(secret,"我给你留了件好玩的事，先别问。等我自己揭晓。","我等你想说的时候再听。");
 await restart();
 await checkTurn(project,"那只小蜗牛我交给你啦。给我们的故事收个尾吧。","春天就在那面帆上打了个哈欠。",{draft:true});
 await checkTurn(choice,"你上回说自己想学的是什么来着？","想学捏陶呀。",{idea:true});
 const nameQuestion="还记得那盏灯的名字吗？";
 await checkTurn(naming,nameQuestion,"叫一页晚风，当时我给你起的。",{sharedName:true});
 await checkTurn(ink,"你还想学木版年画吗？","有点想试试看呀。",{personalIdea:true});
 await checkTurn(friends,"松鼠进窝！","来，抱抱我家小松鼠♪",{call:true});
 const q="我上次安利给你的歌，最喜欢哪一段来着？";
 await checkTurn(songs,q,"你说是最后几下鼓点。",{reaction:true});
 await checkTurn(secret,"还记得要等我自己揭晓的那件事吗？现在可以告诉你了。","嗯，等着呢。",{reveal:true});
 const elsewhere=await newChat("再打开另一段私聊");
 await preferences({conversationContinuity:"recipient"});
 const separate=await checkTurn(elsewhere,nameQuestion,"你说的是哪一盏呀？",{sharedName:false});
 assert.doesNotMatch(separate,/一页晚风/u);
 await preferences({conversationContinuity:"conversation"});
 await checkTurn(naming,"这个名字不用了，请你忘掉它。","好。");
 const isolated=await checkTurn(elsewhere,q,"我还没想起来。",{reaction:false});
 assert.doesNotMatch(isolated,/水珠搬家|踩水坑/u);
 await checkTurn(songs,"那首歌还有刚才的感想别记，也别提。","好。");
 await restart();
 await checkTurn(songs,q,"这次我说不上来。",{reaction:false});
 await checkTurn(naming,nameQuestion,"我没留下来。",{sharedName:false});
 assert.equal((await snapshot()).relationship.proactiveLifeEnabled,false);
 assert.equal((await invoke("settings:get-general")).proactiveChatMode,"off");
 // An actual standalone page, no delivery consent, no private turn import and no mock context.
 const life=open=>invoke("companion:life:get",open);
 const change=async command=>invoke("companion:life:change",{revision:(await life(false)).revision,...command});
 assert.equal((await life(false)).policy.enabled,false);
 await preferences({relationshipMode:"friend",innerLifeEnabled:true});
 assert.equal((await change({type:"configure",patch:{enabled:true}})).view.policy.automatic,false);
 reply=JSON.stringify({action:"write",title:"橘子石拱桥",note:"我想让影子比桥面更宽",text:"桥的另一边没有陆地。",reach:"talk"});
 assert.equal((await change({type:"step"})).outcome,"saved");
 const stored=(await life(true)).works[0];
 assert.equal(stored.title,"橘子石拱桥");
 assert.equal((await life(false)).works,undefined);
 await restart();
 assert.deepEqual((await life(true)).works[0],stored);
 const own=await newChat("手边的一页");
 const context=await checkTurn(own,"这几天你自己在忙些什么呀？","试写过一段小短文。",{life:true});
 assert.match(context,/橘子石拱桥/u);
 await checkTurn(own,"今天我只想安静待会儿。","好。",{life:false});
 const mark=await change({type:"reply",workId:stored.id,editionId:stored.editions[0].id,text:"我想给桥添一条船。"});
 assert.equal(mark.error,undefined);
 const annotated=(await life(true)).works;
 assert.equal(annotated.length,2);
 const branch=annotated.find(w=>w.id!==stored.id);
 assert.deepEqual(branch.responseTo,{workId:stored.id,editionId:stored.editions[0].id});
 const addition=branch.editions[0];
 assert.equal(addition.by,"owner");
 reply=JSON.stringify({action:"revisit",work:1,note:"我还是想把水面留空。",reach:"private"});
 assert.equal((await change({type:"step",invitation:{workId:stored.id,editionId:addition.id}})).error,"missing");
 assert.equal((await change({type:"step",invitation:{workId:branch.id,editionId:addition.id}})).outcome,"saved");
 const after=(await life(true)).works;
 assert.deepEqual(after.find(w=>w.id===stored.id),stored);
 assert.equal(after.find(w=>w.id===branch.id).editions[1].basedOn,addition.id);
 const again=await newChat("未公开的一页");
 const quiet=await checkTurn(again,"你自己最近在忙些什么？","嗯，今天想慢一点。",{life:true});
 assert.match(quiet,/橘子石拱桥/u);
 assert.doesNotMatch(quiet,/水面留空|给桥添一条船/u);
 assert.equal((await change({type:"remove",id:branch.id})).view.workCount,1);
 assert.deepEqual((await life(true)).works,[stored]);
 assert.equal((await change({type:"clear"})).view.workCount,0);
 assert.equal((await life(true)).today,2);
 assert.equal((await invoke("settings:get-general")).proactiveChatMode,"off");
 console.log("PASS personal desk, restart, chat, invitation, privacy and deletion");
 console.log("PASS",results.length,"turns",requests.length,"requests");
} finally {
 if(browser)await browser.close();
 socket?.close();
 if(handle.server.listening)await handle.close();
 fixtureModel.closeAllConnections();
 await new Promise(resolve=>fixtureModel.close(resolve));
 const temp=path.resolve(os.tmpdir());
 if(path.dirname(path.resolve(data))===temp && /^cyrene-isolated-continuity-[a-zA-Z0-9]+$/.test(path.basename(data))) {
   await rm(data,{force:true,recursive:true,maxRetries:3});
 }
}
