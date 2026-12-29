// Opt-in test on a real Windows desktop. Only interact with our own fixture.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFile, unlink } from "node:fs/promises";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";

export async function verify(bin){
  const exe = join(bin,"cyrene-freefall.exe");
  const {SystemRoot,TEMP,TMP}=process.env;
  const opts={windowsHide:true,env:{SystemRoot,TEMP,TMP,windir:SystemRoot}};
  const fixture = join(bin,"freefall-fixture.exe");
  const coverPath = join(bin, "fixture-cover-" + randomUUID() + ".exe");
  let app, cover, closed;
  const helper=spawn(exe,[],opts);
  const timeout=setTimeout(()=>{helper.kill();app?.kill();cover?.kill()},25000);
  try{
    const replies=createInterface({input:helper.stdout})[Symbol.asyncIterator]();
    const request=async msg=>{
      helper.stdin.write(JSON.stringify(msg)+"\n");
      const {value}=await replies.next();
      if(!value)throw Error("Freefall closed the test connection");
      const reply=JSON.parse(value);
      if(reply.error)throw Error(reply.error);
      return reply;
    };
    assert.ok((await request({target:"desktop"})).ready);
    // Cargo has just closed its compiler processes. During the foreground
    // transition GetForegroundWindow can be null. Wait for the precondition
    // before creating either fixture. Never force or mock the foreground.
    let ready = false;
    for (let attempt = 0; attempt < 10 && !ready; attempt++) {
      await wait(attempt ? 180 : 500);
      ready = (await request({op:"overview"})).canReveal;
    }
    assert.ok(ready, "A visible, unlocked desktop is required");
    app=spawn(fixture,[],opts);
    const events=createInterface({input:app.stdout})[Symbol.asyncIterator]();
    assert.equal((await events.next()).value,"ready pid="+app.pid);
    await wait(450);
    const rows=JSON.parse(execFileSync(exe,["--list"],{...opts,encoding:"utf8"}));
    const target=rows.find(t=>t.name==="freefall-fixture.exe" && t.id.startsWith(app.pid+"-"));
    assert.ok(target && app.exitCode===null,"No test target");
    assert.equal(execFileSync(exe,["--capabilities"],{...opts,encoding:"utf8"}).trim(),"cyrene-dual-input-v3");
    // Both test windows have identical bounds. Exercise the real compositor:
    // a successful Win32 call alone does not prove the window became visible.
    await copyFile(fixture,coverPath);
    cover=spawn(coverPath,[],opts);
    closed=once(cover,"close");
    const covered=createInterface({input:cover.stdout})[Symbol.asyncIterator]();
    assert.equal((await covered.next()).value,"ready pid="+cover.pid);
    // Ready means the window was created. A cold launch can still be
    // animating, so wait for the actual occlusion before requesting reveal.
    let coverVisible = false, targetVisible = true;
    for (let attempt = 0; attempt < 8; attempt++) {
      await wait(attempt ? 180 : 450);
      const {windows} = await request({op:"observe"});
      coverVisible = windows.some(w=>w.id.startsWith(cover.pid+"-"));
      targetVisible = windows.some(w=>w.id===target.id);
      if (coverVisible && !targetVisible) break;
    }
    assert.ok(coverVisible, "Cover did not reach the desktop");
    assert.ok(!targetVisible, "Underlying fixture remained visible");
    const reveal={op:"reveal_new",executable:fixture,processes:["freefall-fixture.exe"]};
    assert.equal((await request(reveal)).raised,true);
    await wait(450);
    assert.equal((await request(reveal)).raised,false);
    const overview=await request({op:"observe"});
    assert.ok(overview.screens.length && overview.screens.every(s=>s.jpeg.startsWith("/9j/")));
    const item=overview.windows.find(w=>w.id===target.id);
    assert.ok(item && overview.screens.some(s=>s.display===item.display),"No visible test target");
    console.log("New window visible after occlusion, duplicate reveal refused.");
    console.log("Visible displays captured locally:",overview.screens.length);
    cover.kill();
    await closed;
    cover=spawn(coverPath,["--offset"],opts);
    closed=once(cover,"close");
    const partial=createInterface({input:cover.stdout})[Symbol.asyncIterator]();
    assert.equal((await partial.next()).value,"ready pid="+cover.pid);
    await wait(450);
    const lookup=async()=> (await request({op:"observe"})).windows.find(w=>w.id===item.id);
    assert.equal((await lookup())?.covered,true);
    const bind={op:"bind",id:item.id,display:item.display};
    assert.equal((await request(bind)).raised,false);
    assert.equal((await lookup())?.covered,true);
    assert.equal((await request({...bind,reveal:true})).raised,true);
    await wait(450);
    assert.equal((await lookup())?.covered,false);
    console.log("Partially visible window exposed on explicit bind only.");
    const act=async(role,verb)=>{
      const {elements,jpeg,frame,screens,display}=await request({op:"observe"});
      assert.ok(display===item.display && screens.some(s=>s.display===display));
      assert.ok(jpeg?.startsWith("/9j/"));
      assert.ok(!JSON.stringify(elements).includes("fixture-secret"));
      assert.ok(elements.some(e=>e.role==="password" && !e.value));
      const element=elements.find(e=>e.role===role);
      assert.ok(element && app.exitCode===null);
      const line=verb+" #"+element.n+(verb==="type"?' "Cyrene"':"");
      const plan=await request({op:"plan",frame,line});
      assert.equal(plan.points.length,1);
      assert.ok((await request({op:"commit",frame,approved:true})).ok);
      await wait(300);
    };
    await act("field","type");
    assert.ok((await request({op:"overview"})).ready);
    assert.equal((await request(reveal)).raised,false);
    const next=await request({op:"observe"});
    assert.ok(next.frame===0 && next.windows.some(w=>w.id===item.id));
    assert.ok((await request({op:"bind",id:item.id,display:item.display})).ready);
    await act("button","press");
    assert.equal((await events.next()).value,"pressed name=Cyrene");
    await assert.rejects(()=>act("password","type"),/secure_field/);
    console.log("Freefall Windows fixture passed: capture, UIA, private text, button, protected field.");
  }finally{
    clearTimeout(timeout);
    helper.kill();
    app?.kill();
    cover?.kill();
    await closed;
    await unlink(coverPath).catch(()=>{});
  }
}
