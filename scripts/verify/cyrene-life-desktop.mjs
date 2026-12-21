// Run after the desktop and renderer builds. The test app only talks to a loopback Responses fixture.
import assert from "node:assert/strict";
import { delay, get, edit, isolatedDesktop, respond } from "./cyrene-isolated-desktop.mjs";

const model="test-offline-cyrene",version="0.177.4",record=[];
let hold=false,interrupted=false,paper=false,written=false,timing=false,release;
const parts="♩ = 80\n甲：1 3 0｜2 3 0\n乙：0 5 —｜— 2 —";
let reply="刚把一串音符写到门外，叫《试读限定的风铃》。";
const pending=new Promise(resolve=>{release=resolve;});
async function fixture(input,res,version){
  const source=JSON.stringify([input.input,input.instructions]);
  const desk=source.includes("【此刻独处】");
  record.push({desk,version,stream:input.stream,stored:input.store,
    model:input.model,tools:input.tools?.length??0,included:source.includes("试读限定的风铃")});
  if(desk && hold){
    res.on("close",()=>{interrupted=true;});
    release();return;
  }
  if(desk && written && source.includes("多行谱面核对") && source.includes("只有这行在响") && source.includes("[3,6]"))timing=true;
  const text=desk && written?JSON.stringify({action:"write",title:"两份不同的节拍",text:parts,note:"还想核对什么地方停了",reach:"private"}):
    desk && paper?JSON.stringify({action:"sketch",title:"试读限定的纸",paper:"#ffffff",
    marks:[["oval",2,2,20,20,"#bb8877"],["box",0,0,31,31,"#8855bb"],["line",0,0,31,31,"#ffffee"]]}):
    desk?JSON.stringify({action:"score",title:"试读限定的风铃",bpm:100,melody:"510420",
    note:"第五拍的二没有回到一，先让它停在门外。",reach:"talk"}):reply;
  respond(input,res,text);
}

await isolatedDesktop({fixture,model,version},async ({launch})=>{
  let desktop=await launch(),shared;
  try {
    const {page}=desktop;
    console.log("PASS isolated desktop startup and preload.");
    const defaults=await get(page);
    assert.ok(defaults && !defaults.policy.enabled && !defaults.policy.automatic && !defaults.policy.includeConversations);
    assert.equal(defaults.model,model);
    await page.evaluate(async()=>{
      const api=window.companion,before=await api.get();
      await api.update({type:"preferences",expectedRevision:before.revision,patch:{innerLifeEnabled:true,
        recordHistory:true,relationshipMode:"friend",proactiveLifeEnabled:false,conversationContinuity:"conversation"}});
    });
    const button=name=>page.getByRole("button",{name,exact:true});
    await button("设置").click();
    console.log("Open settings.");
    await button("搜索设置").click();
    await page.getByPlaceholder("搜索设置名称或关键词").fill("独处");
    await page.getByRole("option",{name:"昔涟的独处时间",exact:true}).click();
    const control=page.getByRole("switch",{name:"开启独处时间",exact:true});
    await control.scrollIntoViewIfNeeded();
    await control.click();
    console.log("Enabled private activity.");
    await button("给她一点时间 · 1 次").click();
    await page.getByText("今日 1 / 3 次 · 手记 1 件",{exact:true}).waitFor();
    const preview=await get(page);
    assert.equal(preview.works,undefined);
    assert.equal(preview.last.outcome,"saved");
    await button("查看手记与材料").click();
    await button("播放这版").waitFor();
    const source=(await get(page,true)).works[0];
    await page.locator('textarea[aria-label="添一笔"]').fill("如果把最后一拍留给风呢？");
    await button("添在第 1 版旁边").click();
    await button("打开添笔另稿 1").click();
    await page.getByText("如果把最后一拍留给风呢？",{exact:true}).waitFor();
    const annotated=await get(page,true);
    assert.equal(annotated.works.length,2);
    assert.deepEqual(annotated.works.find(w=>w.id===source.id),source);
    assert.deepEqual(annotated.works.find(w=>w.id!==source.id).responseTo,{workId:source.id,editionId:source.editions[0].id});
    await button("回看《试读限定的风铃》第 1 版").click();
    await button("播放这版").waitFor();
    await button("打开添笔另稿 1").click();
    await button("删除这件").click();
    await page.getByRole("dialog").getByRole("button",{name:/确\s*认/u}).click();
    await page.getByText("今日 1 / 3 次 · 手记 1 件",{exact:true}).waitFor();
    assert.deepEqual((await get(page,true)).works,[source]);
    console.log("PASS owner annotation, pinned source, round trip and independent removal.");
    await button("合上手记").click();
    assert.equal(await button("播放这版").count(),0);
    const opened=await get(page,true);
    assert.equal(opened.works[0].title,"试读限定的风铃");
    assert.equal(opened.works[0].editions[0].creation.melody,"510420");
    console.log("PASS Electron settings, main IPC and Responses. First page stored.");
    hold=true;
    const attempt=edit(page,{type:"step"});
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("desk did not start")),18000);
      pending.then(()=>{clearTimeout(timer);resolve();});
    });
    const ask=()=>page.evaluate(async()=>{
      const session=await window.chatStore.create({mode:"chat",title:"手记验收"});
      const text="你自己最近在忙些什么呀？";
      let off,timer;
      const done=new Promise(resolve=>{
        off=window.agui.onEvent(e=>{if(e.type==="RUN_FINISHED" || e.type==="RUN_ERROR")resolve(e.type);});
        timer=setTimeout(()=>resolve("timeout"),30000);
      });
      try{
        const ack=await window.agui.run({sessionId:session.id,currentUser:{turnId:crypto.randomUUID(),text,visibleContent:text},
          assistantTurnId:crypto.randomUUID()});
        if(!ack.success)throw Error("AGUI failed");
        return {status:await done,conversationId:session.id};
      }finally{off();clearTimeout(timer);}
    });
    const completion=await ask();
    assert.equal(completion.status,"RUN_FINISHED");
    assert.equal((await attempt).outcome,"interrupted");
    assert.equal(interrupted,true);
    assert.ok(record.some(item=>!item.desk && item.included),"new private Chat retrieved her released page");
    assert.equal(record.filter(row=>row.desk).length,2);
    // On a later visit her own work may or may not have come to hand again.
    assert.equal(record.find(row=>row.desk).included,false);
    for(const {included,...envelope} of record.filter(row=>row.desk)){
      assert.deepEqual(envelope,{desk:true,version,stream:true,stored:false,model,tools:0});
    }
    console.log("PASS foreground Chat interrupted the in-flight call and used only the saved page.");
    const inspectRef=()=>page.evaluate(async id=>(await window.chatStore.get(id))?.messages
      .flatMap(m=>m.companionReferences??[]).find(r=>r.kind==="life-page"),completion.conversationId);
    for(let i=0;i<35 && !shared;i++){shared=await inspectRef();if(!shared)await delay(120);}
    assert.ok(shared,"completed reply contains a page link");
    assert.deepEqual(Object.keys(shared).sort(),["conversationId","kind","pageId"]);
    const read=ref=>page.evaluate(ref=>window.companion.getSharedLifePage(ref),ref);
    assert.equal((await read(shared))?.creation.melody,"510420");
    assert.equal(await read({...shared,conversationId:"missing"}),null);
    assert.equal(await read({...shared,title:"forged"}),null);
    console.log("PASS opaque link to a released version with a live session check.");
    const since=record.length;
    reply="《试读限定的风铃》今天只想自己留着，等改完再给你看。";
    const other=await ask();
    assert.equal(other.status,"RUN_FINISHED");
    assert.notEqual(other.conversationId,completion.conversationId);
    assert.ok(record.slice(since).some(item=>!item.desk && item.included),"the same draft was visible to the model");
    const last=await page.evaluate(async id=>(await window.chatStore.get(id)).messages.filter(row=>row.role==="model").at(-1),other.conversationId);
    assert.equal(last?.content,reply);
    assert.ok(!last.companionReferences?.some(ref=>ref.kind==="life-page"));
    console.log("PASS the same work was named but withheld, and no link entered the second chat.");
  }finally{await desktop.app.close();}
  desktop=await launch();
  try{
    const {page}=desktop;
    const view=await get(page,true);
    assert.equal(view.works.length,1);
    assert.equal(view.works[0].editions.length,1);
    assert.equal(view.today,2);
    const read=()=>page.evaluate(ref=>window.companion.getSharedLifePage(ref),shared);
    assert.equal((await read())?.creation.melody,"510420");
    await page.waitForFunction(()=>!!window.chatStore?.openInReactChatWindow);
    assert.equal(await page.evaluate(id=>window.chatStore.openInReactChatWindow(id),shared.conversationId),true);
    const link=page.getByRole("button",{name:"看看这一版",exact:true});
    try{await link.click();}
    catch(error){throw Error("expected release link in "+(await page.locator("body").innerText()).slice(-600),{cause:error});}
    const dialog=page.getByRole("dialog");
    await dialog.getByRole("button",{name:"播放这版",exact:true}).waitFor();
    assert.equal(await dialog.getByText("第五拍的二没有回到一，先让它停在门外。").count(),0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    console.log("PASS reopened reply offers a score without owner notes.");
    const cleared=await edit(page,{type:"clear"});
    assert.equal(cleared.view.today,2);
    assert.equal(await read(),null);
    await link.click();
    await dialog.getByText("这一版现在无法查看。",{exact:true}).waitFor();
    assert.equal(await dialog.getByRole("button",{name:"播放这版"}).count(),0);
    assert.equal((await get(page,true)).works.length,0);
    console.log("PASS restart, exact revision, call accounting and clearing. No owner profile used.");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    hold=false;paper=true;
    const added=await edit(page,{type:"step"});
    assert.equal(added.outcome,"saved");
    assert.equal(added.view.today,3);
    assert.equal((await edit(page,{type:"step"})).error,"budget");
    assert.equal(record.filter(r=>r.desk).length,3);
    assert.equal(await read(),null);
    const button=name=>page.getByRole("button",{name,exact:true});
    await button("设置").click();
    await button("搜索设置").click();
    await page.getByPlaceholder("搜索设置名称或关键词").fill("独处");
    await page.getByRole("option",{name:"昔涟的独处时间",exact:true}).click();
    await button("查看手记与材料").click();
    const art=page.getByRole("img",{name:"3 笔画出的格纸画",exact:true});
    await art.waitFor();
    const inks=await art.locator("path").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("fill")).sort());
    assert.deepEqual(inks,["#8855BB","#FFFFEE","#FFFFFF"]);
    await page.getByText("查看笔画与遮挡",{exact:true}).click();
    await page.getByText(/中有 0 格未被后笔覆盖/u).waitFor();
    assert.equal(await page.getByText(/1024 格异于纸色/u).count(),1);
    assert.equal((await edit(page,{type:"clear"})).view.today,3);
    console.log("PASS sketch occlusion, desktop paths and no call beyond the daily allowance.");
    await button("合上手记").click();
    written=true;
    assert.equal((await edit(page,{type:"configure",patch:{dailyCalls:5}})).error,undefined);
    assert.equal((await edit(page,{type:"step"})).outcome,"saved");
    assert.equal(timing,false);
    const piece=(await get(page,true)).works[0];
    const original=piece.editions[0];
    assert.equal(original.creation?.text,parts);
    await button("查看手记与材料").click();
    await button("一起听").waitFor();
    await button("只听乙").waitFor();
    await page.getByText("第 3、6 拍只有乙。",{exact:true}).waitFor();
    const again=await edit(page,{type:"step",invitation:{workId:piece.id,editionId:original.id}});
    assert.equal(again.outcome,"saved");
    assert.equal(timing,true);
    const afterTiming=(await get(page,true)).works;
    assert.deepEqual(afterTiming.find(work=>work.id===piece.id),piece);
    assert.equal(afterTiming.length,2);
    assert.equal(afterTiming.find(work=>work.id!==piece.id)?.editions[0].creation?.text,parts);
    assert.equal((await edit(page,{type:"clear"})).view.today,5);
    console.log("PASS written parts, exact timing on the next invitation, immutable original.");
  }finally{await desktop.app.close();}
});
