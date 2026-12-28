// Opt-in test on a real Windows desktop. Only interact with our own fixture.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { join } from "node:path";

export async function verify(bin){
  const exe = join(bin,"cyrene-freefall.exe");
  const {SystemRoot,TEMP,TMP}=process.env;
  const opts={windowsHide:true,env:{SystemRoot,TEMP,TMP,windir:SystemRoot}};
  const app=spawn(join(bin,"freefall-fixture.exe"),[],opts);
  const helper=spawn(exe,[],opts);
  const timeout=setTimeout(()=>{helper.kill();app.kill()},25000);
  try{
    const events=createInterface({input:app.stdout})[Symbol.asyncIterator]();
    const replies=createInterface({input:helper.stdout})[Symbol.asyncIterator]();
    const request=async msg=>{
      helper.stdin.write(JSON.stringify(msg)+"\n");
      const {value}=await replies.next();
      if(!value)throw Error("Freefall closed the test connection");
      const reply=JSON.parse(value);
      if(reply.error)throw Error(reply.error);
      return reply;
    };
    assert.equal((await events.next()).value,"ready pid="+app.pid);
    await wait(450);
    const rows=JSON.parse(execFileSync(exe,["--list"],{...opts,encoding:"utf8"}));
    const target=rows.find(t=>t.name==="freefall-fixture.exe" && t.id.startsWith(app.pid+"-"));
    assert.ok(target && app.exitCode===null,"No test target");
    assert.equal(execFileSync(exe,["--capabilities"],{...opts,encoding:"utf8"}).trim(),"cyrene-multiscreen-v1");
    assert.ok((await request({target:"desktop"})).ready);
    const overview=await request({op:"observe"});
    assert.ok(overview.screens.length && overview.screens.every(s=>s.jpeg.startsWith("/9j/")));
    const item=overview.windows.find(w=>w.id===target.id);
    assert.ok(item && overview.screens.some(s=>s.display===item.display),"No visible test target");
    console.log("Visible displays captured locally:",overview.screens.length);
    assert.ok((await request({op:"bind",id:item.id,display:item.display})).ready);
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
    app.kill();
  }
}
