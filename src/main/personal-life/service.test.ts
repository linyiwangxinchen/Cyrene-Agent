import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PersonalLife, type LifeHost } from "./service";
import { LifeCapacityError, LifeStore, MAX_WORKS, MAX_EDITIONS, MINUTE, ATTEMPT_TTL } from "./store";
import { awake, inspect, localClock, type LifeRuntime } from "./policy";
import type { LifePolicy } from "../../shared/personal-life";

const roots:string[]=[];
const start=Date.parse("2026-01-01T10:00:00+08:00");
const day=86_400_000;
const answer=JSON.stringify({action:"write",title:"第一张",note:"还想再读一遍",text:"没寄出的纸条",reach:"talk"});
const noEvidence=async()=>({valid:new Set<string>(),current:()=>true});
const live:LifeRuntime={now:start,timeZone:"Asia/Shanghai",privacy:true,memory:true,idleMs:6*MINUTE,
  busy:false,locked:false,battery:false,epoch:"profile-a",model:"example"};
function harness(file?:string) {
  if(!file) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"life-service-"));
    roots.push(dir);file=path.join(dir,"life.sqlite");
  }
  const db=new LifeStore(file);
  const state={...live};
  const host:LifeHost={runtime:()=>({...state}),evidence:vi.fn(noEvidence),soul:()=>"昔涟",
    generate:vi.fn(async()=>answer),changed:vi.fn()};
  const service=new PersonalLife(db,host);
  const configure=(patch:Partial<LifePolicy>={enabled:true,automatic:true})=>service.command({type:"configure",revision:db.read().revision,patch});
  const step=()=>service.command({type:"step",revision:db.read().revision});
  return {db,host,service,configure,step,state};
}
afterEach(()=>{
  vi.useRealTimers();vi.restoreAllMocks();
  for(const dir of roots.splice(0)){
    if(path.dirname(dir)!==os.tmpdir() || !path.basename(dir).startsWith("life-service-") || fs.lstatSync(dir).isSymbolicLink())throw Error("unsafe path");
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

describe("独处权限与时间",()=>{
  it("单独的模型选择跨重启保存，手动和自动独处共用选择，失效时不消耗额度", async()=>{
    const a=harness();
    const selection={profileId:"economy",modelId:"small"};
    const resolve:LifeHost["runtime"]=selected=>({...a.state,model:selected==null?live.model:selected.modelId});
    a.host.runtime=resolve;
    expect((await a.configure({enabled:true,automatic:true,modelSelection:{}})).view.manualBlocked).toBe("no_model");
    expect((await a.service.tick())?.error).toBe("no_model");
    expect((await a.step()).view.today).toBe(0);
    expect(a.host.generate).not.toHaveBeenCalled();
    expect((await a.configure({modelSelection:selection})).view.model).toBe("small");
    expect((await a.step()).outcome).toBe("saved");
    expect(vi.mocked(a.host.generate).mock.calls[0][3]).toEqual(selection);
    const b=harness(a.db.file);
    b.state.now+=day;
    b.host.runtime=selected=>({...b.state,model:selected?.modelId});
    expect((await b.service.tick())?.view.today).toBe(1);
    expect(vi.mocked(b.host.generate).mock.calls[0][3]).toEqual(selection);
    b.host.runtime=selected=>({...b.state,model:selected==null?live.model:undefined});
    expect((await b.step()).error).toBe("no_model");
    expect((await b.service.tick())?.view.today).toBe(1);
    expect(b.host.generate).toHaveBeenCalledTimes(1);
    expect((await b.configure({modelSelection:null})).view.model).toBe(live.model);
  });
  it("拒绝在独处设置里夹带连接信息或在请求中途换模型",async()=>{
    const a=harness();
    await a.configure();
    for(const invalid of [{modelId:"alone"},{profileId:"id",apiKey:"hidden"},{profileId:"a",modelId:42},[],new Date()]){
      expect((await a.configure({modelSelection:invalid as never})).error).toBe("invalid");
    }
    let error;
    a.host.generate=vi.fn(async()=>{
      error=(await a.configure({modelSelection:{profileId:"another"}})).error;
      return answer;
    });
    expect((await a.step()).outcome).toBe("saved");
    expect(error).toBe("busy");
    expect(a.db.controls()?.modelSelection).toBeUndefined();
  });
  it("does not pay for a visit that has nowhere to write, and never evicts old work",async()=>{
    const a=harness();await a.configure();await a.step();
    const full=a.db.update(d=>{
      const source=d.works[0];
      d.works=Array.from({length:MAX_WORKS},(_,i)=>({...source,id:"w"+i,withdrawn:true,
        editions:[{...source.editions[0],id:"p"+i,reach:"private"}]}));
      d.works[0].withdrawn=false;
      d.works[0].editions=Array.from({length:MAX_EDITIONS},(_,i)=>({...source.editions[0],id:"full"+i}));
      return true;
    })!;
    a.state.now+=day;
    expect((await a.service.view()).manualBlocked).toBe("capacity");
    expect((await a.service.tick())?.error).toBe("capacity");
    expect((await a.step()).error).toBe("capacity");
    expect(a.host.generate).toHaveBeenCalledTimes(1);
    expect(a.db.read()).toEqual(full);
    const current=await a.service.command({type:"remove",revision:full.revision,id:"w2"});
    expect(current.view.manualBlocked).toBeUndefined();
    expect((await a.step()).outcome).toBe("saved");
    expect(a.db.read().works[0]).toEqual(full.works[0]);
  });
  it("at the work limit, still accepts a revision but not a new reading",async()=>{
    const a=harness();await a.configure();await a.step();
    const d=a.db.update(d=>{
      d.readings=[{id:"offered",title:"开头",text:"很久以前",at:start}];
      const w=d.works[0];
      while(d.works.length<MAX_WORKS)d.works.push({...w,id:"w"+d.works.length,withdrawn:true,
        editions:[{...w.editions[0],id:"p"+d.works.length,reach:"private"}]});
      return true;
    })!;
    expect((await a.service.command({type:"step",revision:d.revision,invitation:{readingId:"offered"}})).error).toBe("capacity");
    vi.mocked(a.host.generate).mockResolvedValueOnce('{"action":"finish","work":1}');
    const invitation={workId:d.works[0].id,editionId:d.works[0].editions[0].id};
    expect((await a.service.command({type:"step",revision:d.revision,invitation})).outcome).toBe("saved");
    expect(a.db.read().works[0].state).toBe("finished");
    expect(a.host.generate).toHaveBeenCalledTimes(2);
  });
  it("stops automatic visits if the last edition exceeded the byte limit",async()=>{
    const a=harness();await a.configure();await a.step();
    a.host.generate=vi.fn(async()=>{
      vi.spyOn(a.db,"update").mockImplementationOnce(()=>{throw new LifeCapacityError();});
      return answer;
    });
    const result=await a.step();
    expect(result).toMatchObject({outcome:"capacity",error:"capacity",view:{today:2,policy:{automatic:false}}});
    expect(a.db.read().works).toHaveLength(1);
    a.state.now+=day;
    await a.service.tick();
    expect(a.host.generate).toHaveBeenCalledTimes(1);
  });
  it("drops the foreground cache on a remote withdrawal and rechecks authority without another document parse",async()=>{
    const a=harness();await a.configure();await a.step();
    const other=harness(a.db.file);
    const read=vi.spyOn(a.db,"read");
    const before=a.db.chatIndex();
    expect(before?.items).toHaveLength(1);
    expect(a.db.chatIndex()).toBe(before);
    expect((await a.service.view()).workCount).toBe(1);
    expect((await a.service.tick())?.error).toBe("waiting");
    expect(read).toHaveBeenCalledTimes(1);
    const b=other.db.read();
    await other.service.command({type:"withdraw",workId:b.works[0].id,revision:b.revision});
    expect(a.db.isCurrent(before!.revision)).toBe(false);
    expect(a.db.chatIndex()?.items).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    await other.configure({enabled:false});
    expect(a.db.chatIndex()).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("polls only controls when disabled and never publishes a control from a rolled back write",async()=>{
    const {service,db,configure,host}=harness();
    await configure({enabled:true,automatic:false,includeConversations:true});
    expect(db.acceptsConversation()).toBe(true);
    const read=vi.spyOn(db,"read");
    expect(await service.tick()).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(host.generate).not.toHaveBeenCalled();
    const initial=db.controls();
    expect(()=>db.update(d=>{d.policy.automatic=true;throw Error("rollback");})).toThrow("rollback");
    expect(db.controls()).toEqual(initial);
    await configure({enabled:false});
    expect(db.acceptsConversation()).toBe(false);
    expect(db.controls()?.enabled).toBe(false);
  });
  it("lets the owner bring back a particular page with automatic visits disabled",async()=>{
    const {service,host,configure,step,db,state}=harness();
    await configure({enabled:true,automatic:false,dailyCalls:12});
    await step();
    const initial=db.read().works[0];
    const invite={workId:initial.id,editionId:initial.editions[0].id};
    state.now+=MINUTE;
    await service.command({type:"reply",revision:db.read().revision,...invite,text:"我想让她今天把纸条寄出去"});
    const branch=db.read().works[1];
    const note=branch.editions[0];
    vi.mocked(host.generate).mockResolvedValueOnce(JSON.stringify({action:"write",work:1,
      text:"她把纸条放回去。",note:"我还是愿意留到明天。",reach:"talk"}));
    const visit=()=>service.command({type:"step",invitation:{workId:branch.id,editionId:note.id},revision:db.read().revision});
    const receipt=await visit();
    expect(receipt.outcome).toBe("saved");
    expect(receipt.view.policy.automatic).toBe(false);
    const scene=JSON.parse(String(vi.mocked(host.generate).mock.calls.at(-1)![0][1].content));
    expect(scene.手边刚打开.对方递来的是第几版).toBe(1);
    expect(scene.手边刚打开.旁边另存的原稿).toMatchObject({第几版:1,当时的想法:"还想再读一遍"});
    expect(scene.手边刚打开.版本节选.map((e:{note:string})=>e.note)).toEqual([note.note]);
    expect(scene.同一私聊节选).toBeUndefined();
    const work=db.read().works[1];
    expect(db.read().works[0]).toEqual(initial);
    expect(work.editions[1]).toMatchObject({by:"her",basedOn:note.id,note:"我还是愿意留到明天。"});
    expect(await service.tick()).toBeUndefined();
    await service.command({type:"withdraw",workId:work.id,revision:db.read().revision});
    expect((await visit()).error).toBe("missing");
    expect(host.generate).toHaveBeenCalledTimes(2);
  });
  it("never trusts an invitation body, mixes sources or spends a call on a missing reference",async()=>{
    const {service,host,configure,db}=harness();
    await configure({enabled:true,automatic:false});
    await service.command({type:"add_reading",revision:db.read().revision,title:"折痕",text:"水波在纸上的倒影。"});
    const id=db.read().readings[0].id;
    const visit=(invitation:unknown)=>service.command({type:"step",invitation:invitation as never,revision:db.read().revision});
    for(const invalid of [{},{readingId:"foreign"},{workId:id,editionId:id},{readingId:id,workId:id},null]){
      expect((await visit(invalid)).error).toBe("missing");
    }
    expect(host.generate).not.toHaveBeenCalled();
    vi.mocked(host.generate).mockResolvedValueOnce('{"action":"rest"}');
    expect((await visit({readingId:id,text:"伪造的原文"})).outcome).toBe("rest");
    const content=String(vi.mocked(host.generate).mock.calls[0][0][1].content);
    expect(content).toContain("折痕");
    expect(content).not.toContain("伪造的原文");
    expect(content).not.toContain("水波");
    expect(db.read().works).toEqual([]);
    expect(db.read().attempts).toHaveLength(1);
  });
  it("default is silent, never opens a desk, calls a provider or fetches a turn",async()=>{
    const {service,host,step,db}=harness();
    expect(await service.tick()).toBeUndefined();
    expect((await service.view()).policy).toMatchObject({enabled:false,automatic:false,includeConversations:false});
    expect((await step()).error).toBe("disabled");
    expect(host.generate).not.toHaveBeenCalled();
    expect(host.evidence).not.toHaveBeenCalled();
    expect(db.exists()).toBe(false);
  });
  it.each([
    [{memory:false},"memory"],[{privacy:false},"privacy"],[{busy:true},"busy"],[{locked:true},"locked"],
    [{battery:true},"battery"],[{model:undefined},"no_model"],[{idleMs:299999},"waiting"],[{now:start+13*60*MINUTE},"quiet"],
  ] as const)("defers before reading any material %j",async(patch,reason)=>{
    const {host,state,configure,service,db}=harness();
    await configure({enabled:true,automatic:true,includeConversations:true});
    Object.assign(state,patch);
    expect((await service.tick())?.error).toBe(reason);
    expect(db.read().attempts).toHaveLength(0);
    expect(host.evidence).not.toHaveBeenCalled();
    expect(host.generate).not.toHaveBeenCalled();
  });
  it("supports windows over midnight, local dates, hour 0 and a repeated DST hour",()=>{
    const p={...harness().db.read().policy,startHour:22,endHour:3};
    expect([21,22,23,0,2,3,11].map(t=>awake(p,t))).toEqual([false,true,true,true,true,false,false]);
    expect(localClock({...live,now:Date.parse("2025-12-31T16:00:00Z")})).toEqual({day:"2026-01-01",hour:0});
    const zone="America/New_York";
    expect(["05","06"].map(h=>localClock({now:Date.parse("2026-11-01T"+h+":30:00Z"),timeZone:zone})))
      .toEqual([{day:"2026-11-01",hour:1},{day:"2026-11-01",hour:1}]);
  });
  it("only spends on a deliberate visit in manual mode, including rest and provider failure",async()=>{
    const {host,state,db,step,configure,service}=harness();
    await configure({enabled:true,dailyCalls:2});
    expect(await service.tick()).toBeUndefined();
    vi.mocked(host.generate).mockResolvedValueOnce('{"action":"rest"}').mockRejectedValueOnce(Error("offline"));
    expect((await step()).outcome).toBe("rest");
    expect((await step()).outcome).toBe("failed");
    expect((await step()).error).toBe("budget");
    expect(db.read().works).toHaveLength(0);
    expect(host.changed).toHaveBeenCalledTimes(1);
    await service.command({type:"clear",revision:db.read().revision});
    expect((await step()).error).toBe("budget");
    state.now+=day;
    expect((await step()).outcome).toBe("saved");
    expect((await service.view()).today).toBe(1);
    expect(host.changed).toHaveBeenLastCalledWith({at:state.now,outcome:"saved",revision:db.read().revision});
  });
  it("a whole season closed creates exactly one new opportunity and no backfill",async()=>{
    const a=harness();
    await a.configure();
    await a.service.tick();
    const b=harness(a.db.file);
    b.state.now+=90*day;
    expect((await b.service.tick())?.outcome).toBe("saved");
    expect((await b.service.tick())?.error).toBe("waiting");
    expect(b.host.generate).toHaveBeenCalledTimes(1);
    expect(b.db.read().steps).toBe(2);
    b.state.now-=day;
    expect((await b.step()).error).toBe("waiting");
  });
  it("starts and stops once, giving foreground activity and sleep priority",async()=>{
    vi.useFakeTimers();
    const a=harness();
    await a.configure();
    a.service.start();a.service.start();
    await vi.advanceTimersByTimeAsync(MINUTE-1);
    expect(a.host.generate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(a.host.generate).toHaveBeenCalledTimes(1);
    a.state.now+=day;a.service.stop();
    await vi.advanceTimersByTimeAsync(MINUTE*5);
    expect(a.host.generate).toHaveBeenCalledTimes(1);
  });
});

describe("版本、抢占和原子提交",()=>{
  it("opens no content implicitly and rejects stale edits without restoring removed content",async()=>{
    const {service,configure,step,db}=harness();
    await configure();await step();
    const closed=await service.view(), open=await service.view(true);
    expect(JSON.stringify(closed)).not.toContain("纸条");
    expect(open.works![0].editions[0].creation).toEqual({type:"text",text:"没寄出的纸条"});
    const w=open.works![0];
    expect(await service.command({type:"remove",revision:closed.revision,id:w.id})).toMatchObject({view:{workCount:0}});
    expect((await service.command({type:"reply",revision:closed.revision,workId:w.id,editionId:w.editions[0].id,text:"我在"})).error).toBe("stale");
    expect(db.read().works).toHaveLength(0);
  });
  it("one billing reservation survives concurrent windows and an unresponsive provider",async()=>{
    const a=harness();await a.configure();
    const b=harness(a.db.file);
    let signal:AbortSignal|undefined;
    a.host.generate=vi.fn(async(_m,s)=>{signal=s;return new Promise<string>(()=>{});});
    const running=a.step();
    await vi.waitFor(()=>expect(signal).toBeDefined());
    expect((await b.step()).error).toBe("busy");
    const v=await a.service.view();
    expect(v).toMatchObject({running:true,today:1,workCount:0});
    expect((await a.service.command({type:"stop",revision:v.revision})).error).toBeUndefined();
    expect(signal?.aborted).toBe(true);
    expect((await running).outcome).toBe("interrupted");
    expect(b.host.generate).not.toHaveBeenCalled();
    expect(a.db.read().works).toHaveLength(0);
    expect(a.db.read().attempts).toHaveLength(1);
  });
  it("concurrent cold starts share a single lease",async()=>{
    const a=harness();await a.configure();
    const b=harness(a.db.file);
    const results=await Promise.all([a.service.tick(),b.service.tick()]);
    expect(results.filter(r=>r?.outcome==="saved")).toHaveLength(1);
    expect(a.db.read().attempts).toHaveLength(1);
  });
  it("settings or foreground work can interrupt even before the evidence lookup finishes",async()=>{
    const a=harness();await a.configure({enabled:true,automatic:true,includeConversations:true});
    a.host.evidence=vi.fn(async()=>{a.service.interrupt();return noEvidence();});
    expect((await a.service.tick())?.error).toBe("stale");
    expect(a.db.read().attempts).toHaveLength(0);
    expect(a.host.generate).not.toHaveBeenCalled();
  });
  it.each([{busy:true},{locked:true},{memory:false},{privacy:false},{model:"different"},{epoch:"b"},{battery:true},
    {idleMs:0},{timeZone:"UTC"},{now:start-1},{now:start+ATTEMPT_TTL}])("does not commit after runtime changes %j",async patch=>{
    const a=harness();await a.configure();
    a.host.generate=vi.fn(async()=>{Object.assign(a.state,patch);return answer;});
    expect((await a.service.tick())?.outcome).toBe("interrupted");
    expect(a.db.read().works).toHaveLength(0);
    expect(a.db.read().attempts).toHaveLength(1);
    expect(a.host.changed).not.toHaveBeenCalled();
  });
  it("a revocation by a second handle wins over late model output",async()=>{
    const a=harness();await a.configure();const b=harness(a.db.file);
    a.host.generate=vi.fn(async()=>{await b.configure({enabled:false});return answer;});
    expect((await a.step()).outcome).toBe("interrupted");
    expect(a.db.read().policy.enabled).toBe(false);
    expect(a.db.read().works).toHaveLength(0);
  });
  it("does not convert malformed or empty responses to experiences",async()=>{
    const a=harness();await a.configure();
    vi.mocked(a.host.generate).mockResolvedValueOnce("今天完成了").mockResolvedValueOnce("")
      .mockResolvedValueOnce('{"action":"launch","url":"file:///local"}');
    for(let i=0;i<3;i++)expect((await a.step()).outcome).toBe("invalid");
    expect(a.db.read().works).toHaveLength(0);
    expect(a.host.changed).not.toHaveBeenCalled();
  });
  it("a failed save leaves the earlier version on disk and no phantom notification",async()=>{
    const a=harness();await a.configure();await a.step();
    vi.mocked(a.host.changed!).mockClear();
    a.host.generate=vi.fn(async()=>{
      vi.spyOn(a.db,"update").mockImplementationOnce(()=>{throw Error("write error");});
      return answer;
    });
    expect((await a.step()).outcome).toBe("failed");
    expect(harness(a.db.file).db.read().works).toHaveLength(1);
    expect(a.host.changed).not.toHaveBeenCalled();
  });
  it("releases an abandoned lease after its deadline without refunding it",async()=>{
    const a=harness();await a.configure();
    a.db.update(d=>{d.inFlight={at:start,id:"old"};d.attempts.push({day:"2026-01-01",at:start});return true;});
    expect((await a.step()).error).toBe("busy");
    a.state.now+=ATTEMPT_TTL;
    expect(inspect(a.db.read(),a.state,true).last?.outcome).toBe("interrupted");
    expect((await a.step()).view).toMatchObject({today:2,workCount:1});
  });
  it("never overwrites a future database, and rolls back a transform that throws",async()=>{
    const {db,configure}=harness();await configure();const initial=db.read();
    expect(()=>db.update(d=>{d.works=[];d.policy.enabled=false;throw Error("interrupt");})).toThrow();
    expect(db.read()).toEqual(initial);
    const f=new DatabaseSync(db.file);f.exec("PRAGMA user_version=77");f.close();
    const bytes=fs.readFileSync(db.file);
    expect(()=>db.read()).toThrow("PERSONAL_LIFE_VERSION");
    expect(()=>db.update(()=>true)).toThrow();
    expect(db.isCurrent(initial.revision)).toBe(false);
    expect(db.acceptsConversation()).toBe(false);
    expect(fs.readFileSync(db.file)).toEqual(bytes);
  });
  it.each([{dailyCalls:25},{intervalMinutes:14},{automatic:1},{startHour:24},{endHour:-1},{dailyCalls:1.2},
    {includeConversations:"yes"},{endpoint:"local"}])("rejects invalid configuration %j",async patch=>{
    const a=harness();
    expect((await a.configure(patch as Partial<LifePolicy>)).error).toBe("invalid");
    expect(a.db.read().revision).toBe(0);
  });
});
