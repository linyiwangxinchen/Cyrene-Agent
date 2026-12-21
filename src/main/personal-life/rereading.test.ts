import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { blankDesk, LifeStore, type DeskData } from "./store";
import { DAY } from "../relationship/continuity/shared";
import { applyDecision, parseDecision, prepareActivity, prepareInvitation, type LifePlan } from "./activity";
import { ownPair, rereadingPlan } from "./rereading";
import { compose, compareResult } from "./materials";
import { CYRENE_EPISODES } from "../canon-experience/episodes";
import { editDesk } from "./commands";
import { projectDesk } from "./projection";
import { authorizedDesk } from "./evidence";
import { privateConversationAttention } from "../orchestrator/conversation-attention";
import type { OpenDesk } from "./chat";
import { PersonalLife } from "./service";
import type { CompanionSourceAuthority } from "../../shared/companion-sources";

const now=Date.parse("2026-12-08T10:00:00+08:00");
const empty={valid:new Set<string>(),current:()=>true};
const opts={storyRecall:true,at:now,timeZone:"Asia/Shanghai",soul:"昔涟"};
const reading="第二稿删掉了回信。我现在想，留一半空，也许比把每句话写满更勇敢。";
const decision={action:"reread",episode:1,note:reading,reach:"talk"};
const parse=(p:LifePlan,raw:unknown)=>parseDecision(JSON.stringify(raw),p);
function seed(){
  const d=blankDesk();
  d.policy.enabled=true;
  d.works.push({id:"mine",title:"半页",origin:"self",sources:[],createdAt:now-2*DAY,changedAt:now-DAY,state:"open",
    editions:["回信放在手边。","只留着原封。"].map((text,i)=>({id:"line"+i,at:now+(i-2)*DAY,note:text,by:"her",
      kind:"write",reach:"talk",creation:{type:"text",text}}))});
  return d;
}
function plan(d:DeskData) {
  const shift=CYRENE_EPISODES.findIndex(e=>e.id==="pink-note");
  const p=rereadingPlan(d,opts,d.works[0],shift)!;
  expect(p.margin?.candidates[0].episode).toBe("pink-note");
  return p;
}
function annotate(d:DeskData) {
  const p=plan(d);
  expect(applyDecision(d,p,parse(p,decision)!,now)).toBe("saved");
  return d.works[1];
}
describe("重读往事",()=>{
  it("compares the two pinned scores even when the last note referred to a different restored edition",()=>{
    const d=seed(),work=d.works[0],pages=work.editions;
    const [a,b]=pages;
    const first=compose("5555623455556241",138);
    const restored=compose("5555623455556231",138);
    const final=compose("5555623455556235",138);
    pages.splice(0,pages.length,
      {...a,id:"early",at:a.at-1000,kind:"wonder",creation:undefined},
      {...a,kind:"score",creation:first},
      {...b,id:"copy",at:b.at-1000,kind:"revisit",creation:restored},
      {...b,kind:"score",creation:final,note:"只改最后一拍"});
    const last=pages[3];
    last.observation=compareResult(pages.slice(0,3),final);
    expect(last.observation?.text).toContain("相对第 3 版，1 拍不同");
    const verify=(p:LifePlan)=>{
      const input=JSON.parse(String(p.messages[1].content));
      expect(input.后来亲手做的两版.map((r:{第几版:number})=>r.第几版)).toEqual([2,4]);
      expect(input.后来亲手做的两版[1].当时的想法).toBe("只改最后一拍");
      expect(input.只比较眼前两版.text).toContain("相对第 2 版，2 拍不同");
      expect(input.只比较眼前两版.text).toContain("第 15 拍 4 → 3");
      expect(input.只比较眼前两版.text).toContain("第 16 拍 1 → 5");
      expect(JSON.stringify(input)).not.toContain("相对第 3 版");
    };
    const firstReading=rereadingPlan(d,opts,work,0)!;
    verify(firstReading);
    expect(applyDecision(d,firstReading,parse(firstReading,decision)!,now)).toBe("saved");
    const mark=d.works[1];
    pages.push({...last,id:"late",at:now+1,creation:compose("111",100)});
    verify(rereadingPlan(d,{...opts,at:now+DAY},mark,0)!);
    expect(last.observation?.text).toContain("相对第 3 版，1 拍不同");
  });
  it("retains a mistaken old interpretation beside the pinned beat positions, including unchanged rests",()=>{
    const d=seed(),work=d.works[0];
    const [a,b]=work.editions;
    work.editions=[{...a,kind:"score",creation:compose("313410",99)},
      {...b,kind:"score",creation:compose("313510",99),note:"末拍改成了 5"}];
    const initial=rereadingPlan(d,opts,work,0)!;
    expect(applyDecision(d,initial,parse(initial,decision)!,now)).toBe("saved");
    const entry=d.works[1];
    const old=structuredClone(d.works);
    const material=JSON.parse(String(rereadingPlan(d,{...opts,at:now+DAY},entry,0)!.messages[1].content));
    expect(material.后来亲手做的两版[1].当时的想法).toBe("末拍改成了 5");
    expect(material.上次的读法).toHaveLength(1);
    expect(material.只比较眼前两版.text).toContain("第 4 拍 4 → 5");
    expect(material.只比较眼前两版.text).toContain("4=5，5=1，6=0");
    expect(material.只比较眼前两版.text).toContain("两版末拍都记为 0。");
    expect(d.works).toEqual(old);
    work.editions[1].creation=compose("31350",99);
    const changed=JSON.parse(String(rereadingPlan(d,opts,work,0)!.messages[1].content)).只比较眼前两版.text;
    expect(changed).toContain("末拍是第 6 拍，记为 0");
    expect(changed).toContain("末拍是第 5 拍，记为 0");
  });
  it("can refrain and can return, without requiring a reflection or moving the story forward",()=>{
    const d=seed();
    const before=structuredClone(d.works[0]);
    const all=Array.from({length:80},(_,offset)=>prepareActivity({...d,offset},empty,opts));
    expect(all.some(p=>p.margin)).toBe(true);
    expect(all.some(p=>!p.margin)).toBe(true);
    for(let offset=0;offset<80;offset++){
      expect(prepareActivity({...d,offset},empty,{...opts,storyRecall:false}).margin).toBeUndefined();
    }
    const p=plan(d);
    expect(String(p.messages[1].content)).toContain("单向留言");
    expect(applyDecision(d,p,parse(p,{action:"rest"})!,now)).toBe("rest");
    expect(d.works).toEqual([before]);
    const w=annotate(d);
    expect(d.works[0]).toEqual(before);
    expect(w.rereading).toMatchObject({episode:"pink-note",perspective:"留言",page:81,editions:["line0","line1"]});
    expect(w.editions[0]).toMatchObject({kind:"reread",note:reading,reach:"talk"});
    const invitation={workId:w.id,editionId:w.editions[0].id};
    const back=()=>prepareInvitation(d,empty,{...opts,at:now+2*DAY},invitation);
    expect(parse(back()!,{action:"reread",note:"今天我又读出了另外一层意思"})).toMatchObject({work:w.id});
    expect(prepareInvitation(d,empty,{...opts,storyRecall:false},invitation)).toBeUndefined();
    expect(editDesk(d,{type:"reply",...invitation,text:"让她替我改写故事",revision:0},now)).toBe("missing");
    editDesk(d,{type:"reply",workId:"mine",editionId:"line1",text:"此处是后来才有的添笔",revision:0},now+DAY);
    expect(JSON.stringify(back()!.messages)).not.toContain("此处是后来");
    w.rereading!.evidence="outdated";
    expect(back()).toBeUndefined();
    expect(projectDesk(d).margins).toHaveLength(0);
  });
  it("binds the only permitted actions and ignores unearned powers, private copies and invalid sources",()=>{
    const d=seed(),a=d.works[0];
    const p=plan(d);
    for(const raw of [{episode:3},{episode:0},{action:"finish"},{action:"write",title:"外传",text:"假剧情"},
      {copy:1},{work:1},{reach:"offer"},{episode:"pink-note"}])
      expect(parse(p,{...decision,...raw})).toBeUndefined();
    expect(parse(prepareActivity(d,empty,{...opts,storyRecall:false}),decision)).toBeUndefined();
    a.editions[0].reach="private";
    expect(annotate(d).editions[0].reach).toBe("private");
    expect(projectDesk(d).margins).toHaveLength(0);
    a.editions[0].kind="keep";expect(ownPair(a)).toBeUndefined();
    a.editions[0].kind="write";a.editions[0].creation=a.editions[1].creation;expect(ownPair(a)).toBeUndefined();
    a.origin="reader";expect(ownPair(a)).toBeUndefined();
    expect(rereadingPlan(d,opts,a,0)).toBeUndefined();
  });
  it.each(["withdraw","remove"] as const)("cascades %s to all annotations from the parent",type=>{
    const d=seed();annotate(d);
    expect(projectDesk(d).margins).toHaveLength(1);
    expect(editDesk(d,type==="withdraw"?{type,workId:"mine",revision:0}:{type,id:"mine",revision:0},now)).toBeUndefined();
    expect(d.works.some(w=>!w.withdrawn)).toBe(false);
    expect(projectDesk(d).margins).toHaveLength(0);
  });
  it("only uses the note for a current, matching invitation in private chat and never as a proactive page",async()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"life-margin-"));
    try {
      const d=seed();annotate(d);
      const file=path.join(root,"desk.sqlite");
      new LifeStore(file).update(v=>{Object.assign(v,d);return true;});
      const db=new LifeStore(file);
      const request={channel:"desktop" as const,scope:"owner",conversationId:"x",memory:true,now:now+DAY};
      const authority={} as CompanionSourceAuthority;
      const open=await authorizedDesk(db,request,[],authority,[],true);
      expect(open?.margins).toHaveLength(1);
      expect(open?.items.some(item=>item.kind==="reread")).toBe(false);
      expect((await authorizedDesk(db,request,[],authority,[],false))?.margins).toBeUndefined();
      expect((await authorizedDesk(db,{...request,localOnly:true},[],authority,[],true))?.margins).toBeUndefined();
      const ask=(text:string,desk?:OpenDesk,storyRecall=true,memory=true,conversationId="x")=>
        privateConversationAttention({messages:[],text},{memory,conversationId,now:request.now,
          view:{desk,storyRecall,enabled:true,spontaneous:true,habits:true,tastes:[],turns:[]}});
      const question="一页永恒里的那段留言，你现在怎么看？";
      expect(ask(question,open)).toContain(reading);
      expect(ask(question,open,false)).not.toContain(reading);
      expect(ask(question,open,true,false)).not.toContain(reading);
      expect(ask(question,open,true,true,"z")).not.toContain(reading);
      for(const text of ["今天过得怎么样","一页永恒里说了什么？","出发时展示过的行囊，你现在怎么看？","不要剧透。"+question])
        expect(ask(text,open)).not.toContain(reading);
      const page=d.works[1].editions[0];
      const service=new PersonalLife(db,{runtime:()=>({now:now+2*DAY,timeZone:opts.timeZone,storyRecall:false,privacy:true,memory:true,
        model:"fixture",busy:false,locked:false,battery:false,idleMs:600_000,epoch:"a"}),evidence:async()=>empty,soul:()=>"昔涟",
        generate:async()=>{throw Error("unexpected");}});
      const denied=await service.command({type:"step",revision:db.read().revision,invitation:{workId:d.works[1].id,editionId:page.id}});
      expect(denied.error).toBe("missing");
      expect(db.read().attempts).toHaveLength(0);
      db.retract("all");
      expect(ask(question,open)).not.toContain(reading);
    } finally {fs.rmSync(root,{recursive:true,force:true});}
  });
});
