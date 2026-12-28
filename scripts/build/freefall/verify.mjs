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
    assert.ok((await request({target:target.id})).ready);
    const act=async(role,verb)=>{
      const {elements,jpeg,frame}=await request({op:"observe"});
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
