import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect,it} from "vitest";
import {PersonalLife} from "./service";
import {LifeStore,blankDesk,validPolicy,type DeskData} from "./store";
import {applyDecision,parseDecision,prepareActivity} from "./activity";
import {currentImpression,pressPlan,readPress} from "./press";
import {projectDesk,statusOf} from "./projection";
import {authorizedDesk} from "./evidence";
import {describePage,deskPrompt} from "./chat";
import {editDesk} from "./commands";
import {pressFacts,pressedPages,pressCommitments,printableTelling} from "../../shared/little-press";

const day=86_400_000, start=Date.parse("2026-04-01T05:00:00Z"), timeZone="Asia/Shanghai";
const access={valid:new Set<string>(),current:()=>true};
const settings=(at:number)=>({at,soul:"昔涟",timeZone});
const fresh=()=>{
  const d=blankDesk();
  Object.assign(d.policy,{enabled:true,automatic:true});
  d.steps=6;d.offset=0;d.last={at:start-day,outcome:"rest"};return d;
};
const review={action:"review",thought:"没有把等到的那封信收进来。",verdict:"mixed",echo:"心里有一点儿甜，还有一点儿酸。",
  line:"没想到主角在最后还冲着我眨了眨眼睛。",reach:"talk"};
const settle={action:"settle",sources:[1,3],line:"没有声响时，心里反倒慢慢地亮了起来。",doubt:[2]};
const write=(pick:number,i:number)=>({action:"write",pick,text:"给老树旁边的围栏系上第"+i+"枚小铜铃。"});
function take(d:DeskData,n:number,raw:object,bind:"thread"|"loose"="thread"){
  const at=start+n*day;
  const plan=prepareActivity(d,access,settings(at));
  expect(plan.press).toBeDefined();
  const dec=parseDecision(JSON.stringify(raw),plan);
  expect(dec).toBeDefined();
  const outcome=applyDecision(d,plan,dec!,at,undefined,()=>bind);
  expect(outcome).toBe("action" in raw && raw.action==="rest"?"rest":"saved");
  d.steps+=5;d.last={at,outcome};
  return plan;
}
function issue(d:DeskData,n:number,reviewRow:object=review){
  const base=n*20;
  for(let i=0;i<3;i++)take(d,base+i*4,write(i%2+1,i));
  take(d,base+12,reviewRow);
}
it("uses real opportunities on different days and seals only the pages actually written",()=>{
  const d=fresh(),at=start;
  const first=prepareActivity(d,access,settings(at));
  expect(first.press?.kind).toBe("write");
  for(const raw of [{...write(1,1),cost:1},{...write(1,1),binding:"thread"},write(3,0),
    {action:"write",pick:1,text:"太短"},{action:"wonder",note:"偷换"},{action:"review"}])
    expect(parseDecision(JSON.stringify(raw),first)).toBeUndefined();
  take(d,0,write(1,0));
  expect(pressPlan(d,start+day-1)).toBeUndefined();
  const next=take(d,4,write(2,1));
  expect(next.press?.input).toContain("第0枚");
  expect(next.press?.input).not.toContain("麻雀");
  expect(d.press!.issues[0].edition).toBeUndefined();
  take(d,8,write(1,2),"loose");
  const i=d.press!.issues[0];
  expect(i.edition?.printed).toEqual([0]);
  expect(pressedPages(i.visits,"thread")).toEqual([0,1,2]);
  expect(pressFacts(i)).toMatchObject({written:3,returns:2,finished:1});
  expect(pressFacts(i).passed.map(t=>t.title)).toHaveLength(3);
  expect(pressPlan(d,start+9*day)).toBeUndefined();
  expect(pressPlan(d,start+10*day)?.kind).toBe("review");
  expect(applyDecision(d,first,parseDecision(JSON.stringify(write(1,4)),first)!,start+10*day)).toEqual("unchanged");
});
it("can walk away from sunk time, lose a topic and run out of room without a fictitious ending",()=>{
  const d=fresh();
  take(d,0,write(1,0));
  take(d,2,write(1,1));
  const p=take(d,4,{action:"rest"});
  expect(p.press?.input).not.toContain("楼梯");
  const i=d.press!.issues[0];
  expect(i.edition?.printed).toEqual([0]);
  expect(pressedPages(i.visits,"loose")).toEqual([0,1]);
  expect(pressFacts(i).works[0]).toMatchObject({spent:1,complete:false});
  expect(pressFacts(i).returns).toBe(0);
  expect(pressCommitments([i])).toMatchObject({returns:0,started:1,finished:0,paid:[]});
  expect(i.visits[2].text).toBeUndefined();
  take(d,8,{action:"rest"});
  expect(pressPlan(d,start+10*day)?.number).toBe(2);
  expect(currentImpression(d.press,start+10*day)).toBeUndefined();
});
it("requires separate delayed judgements, tolerates a singleton doubt and leaves the slate unchanged",()=>{
  const d=fresh();
  issue(d,0);issue(d,1);issue(d,2);
  const p=pressPlan(d,start+56*day)!;
  expect(p.kind).toBe("settle");
  expect(p.input).not.toContain("约稿编号");
  for(const change of [{sources:[2,2]},{sources:[1,2]},{doubt:[1,2]},{doubt:9},
    {line:"我更喜欢下次连着写完三次。"}, {line:"以后应该优先选择第二个选项。"}])
    expect(readPress(p,{...settle,...change})).toBeUndefined();
  take(d,56,settle);
  expect(d.press!.insights.at(-1)?.doubt).toBe(2);
  const now=start+60*day;
  const learned=JSON.parse(pressPlan(d,now)!.input);
  expect(learned.此刻心情).toEqual(settle.line);
  delete learned.此刻心情;
  const blank=fresh();blank.offset=7;
  expect(learned).toEqual(JSON.parse(pressPlan(blank,now)!.input));
  expect(currentImpression(d.press,start+147*day)).toBeUndefined();
  const lost=structuredClone(d);lost.press!.issues.shift();
  expect(currentImpression(lost.press,now)).toBeUndefined();
  issue(d,3);issue(d,4);
  const newer=pressPlan(d,start+96*day)!;
  expect(newer.input).not.toContain(settle.line);
  take(d,96,{action:"rest"});
  expect(currentImpression(d.press,start+100*day)).toBeUndefined();
});
it("withholds private text and implicit preferences, pauses cleanly, and honours manual priority",()=>{
  const d=fresh();
  issue(d,0,{...review,line:write(1,0).text});
  expect(projectDesk(d).items).toHaveLength(0);
  issue(d,1,{...review,private:true});
  expect(projectDesk(d).items).toHaveLength(0);
  issue(d,2);take(d,56,settle);
  const history=pressCommitments(d.press!.issues);
  expect(history).toMatchObject({uncertain:2,returns:3,started:2,finished:2});
  const body=structuredClone(d);
  body.press!.issues.at(-1)!.review!.telling!.line="写到末尾我也偷偷屈膝盖，自己都笑了。";
  expect(projectDesk(body).items).toHaveLength(0);
  expect(printableTelling("童话里的小熊弯下腰看着蜂蜜。")).toBe(true);
  const data=projectDesk(d);
  expect(data.items[0].cue.press?.written).toBe(3);
  const disclosed=JSON.stringify(data);
  for(const privateLine of [settle.line,review.thought,review.echo,write(1,1).text])expect(disclosed).not.toContain(privateLine);
  expect(disclosed).toContain(review.line);
  expect(JSON.stringify(statusOf(d))).not.toContain(review.line);
  const now=start+60*day;
  expect(prepareActivity(d,access,{...settings(now),manual:true}).press).toBeUndefined();
  for(const key of ["enabled","automatic","learnFromChoices","littlePress"] as const){
    const disabled=structuredClone(d);disabled.policy[key]=false;
    expect(pressPlan(disabled,now)).toBeUndefined();
    expect(projectDesk(disabled).items).toHaveLength(0);
    expect(disabled.press!.issues).toHaveLength(3);
  }
  expect(validPolicy({...d.policy,littlePress:1})).toBe(false);
  editDesk(d,{type:"clear_press",revision:0},now);
  expect(d.press).toBeUndefined();
  expect(projectDesk(d).items).toHaveLength(0);
});

it("spends one automatic call per turn, survives reopen, and discards revoked in-flight choices",async()=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"little-press-"));
  try {
    const file=path.join(folder,"book.db"),store=new LifeStore(file);
    let now=start, sent=0;
    const host=new PersonalLife(store,{
      runtime:()=>({now,timeZone,idleMs:800000,privacy:true,memory:true,busy:false,epoch:"fixed",locked:false,battery:false,model:"test"}),
      evidence:async()=>access,soul:()=>"昔涟",binding:()=>"thread",
      generate:async()=>{
        sent++;
        if(sent===5) store.update(row=>{delete row.press;delete row.inFlight;return true});
        return JSON.stringify(sent===4?review:write(1,sent));
      }
    });
    store.update(row=>{Object.assign(row,fresh());return true});
    for(let i=0;i<4;i++){
      now=start+i*4*day;
      store.update(row=>{row.steps=6+i*5;return true});
      expect((await host.tick())?.outcome).toBe("saved");
      expect((await host.tick())?.error).toBe("waiting");
      expect(new LifeStore(file).read().press!.issues[0].visits.length).toBe(Math.min(i+1,3));
    }
    expect(sent).toBe(4);
    expect((await host.view()).press).toBeUndefined();
    expect((await host.view(true)).press?.issues[0].review?.telling?.line).toBe(review.line);
    const req={scope:"owner" as const,channel:"desktop" as const,now,conversationId:"owner",memory:true};
    const desk=(await authorizedDesk(store,req,[],{},[]))!;
    const cue=desk.items[0];
    expect(describePage(cue,now,timeZone)).toContain(review.line);
    const ask=(text:string)=>deskPrompt({desk,conversation:"owner",text,now,timeZone,invited:false,replies:[],turns:[],otherCue:false});
    expect(ask("你最近自己在忙什么呀？")).toContain(review.line);
    expect(ask("如果咱们一起开家店呢？")).toBe("");
    expect(ask("别聊这个了。")).toBe("");
    expect(await authorizedDesk(store,{...req,scope:"group"},[],{},[])).toBeUndefined();
    store.update(row=>{row.steps=26;return true});
    now+=4*day;
    expect((await host.tick())?.outcome).toBe("interrupted");
    expect(desk.current()).toBe(false);
    expect(store.read().press).toBeUndefined();
    expect(store.read().attempts.at(-1)?.at).toBe(now);
  } finally {fs.rmSync(folder,{recursive:true,force:true})}
});

it("separates the cost of an actual return from the plot, never infers a taste from a single repeated strategy",()=>{
  const d=fresh();
  for(let n=0;n<3;n++)issue(d,n);
  take(d,56,settle);
  d.steps=78;
  const at=start+58*day;
  const plan=prepareActivity(d,access,settings(at));
  expect(plan.press).toMatchObject({kind:"settle",weigh:true});
  expect(plan.press!.input).toContain("实际用了几回");
  for (const line of [review.thought,settle.line,review.line,write(1,1).text,"漏印","线装","楼梯"]) {
    expect(plan.press!.input).not.toContain(line);
  }
  const newLine="许多寻常小事都有了着落，心里就亮堂了。";
  const decision=parseDecision(JSON.stringify({...settle,line:newLine}),plan)!;
  expect(applyDecision(d,plan,decision,at)).toBe("saved");
  expect(currentImpression(d.press,at+day)).toBe(newLine);
  expect(JSON.stringify(projectDesk(d))).not.toContain(newLine);
  expect(prepareActivity(d,access,settings(at+2*day)).press).toBeUndefined();
  const copy=structuredClone(d);
  delete copy.press!.valuations;
  for (const i of copy.press!.issues) for(const [n,v] of i.visits.entries()) v.start=n;
  expect(prepareActivity(copy,access,settings(at)).press).toBeUndefined();
  d.steps=81;
  expect(JSON.parse(prepareActivity(d,access,settings(at+2*day)).press!.input).此刻心情).toEqual(newLine);
  expect(currentImpression(d.press,at+91*day)).toBeUndefined();
});

it("can reflect at the normal three-calls-per-day cadence without peeking at an open issue",()=>{
  const d=fresh();
  let firstExpense:number|undefined, reviewed=false;
  for(let turn=0;turn<180;turn++){
    const at=start+Math.floor(turn/3)*day+turn%3*2*3600_000;
    const plan=prepareActivity(d,access,settings(at));
    const p=plan.press;
    if (p) {
      const active=d.press?.issues.at(-1);
      if(p.kind==="settle" && p.weigh) {
        firstExpense??=turn;
        if (active && !active.edition) {
          reviewed=true;
          expect(p.rows.map(i=>i.number)).not.toContain(active.number);
          expect(p.input).not.toContain(active.visits[0].text);
        }
      }
      const raw=p.kind==="write"?write(p.start!=null?p.offered.indexOf(p.follow!)+1:
        (p.offered.findIndex(t=>t.cost>1)+1||1),turn):
        p.kind==="review"?review:{...settle,sources:p.rows.map(i=>i.number),doubt:p.number};
      const decision=parseDecision(JSON.stringify(raw),plan);
      expect(decision).toBeDefined();
      expect(applyDecision(d,plan,decision!,at)).toBe("saved");
    }
    d.steps++;d.last={outcome:"saved",at};
  }
  expect(firstExpense).toBeDefined();
  expect(reviewed).toBe(true);
  expect(d.press?.valuations?.length).toBeGreaterThan(0);
  for(const issue of d.press!.issues){
    expect(issue.visits.length).toBeLessThanOrEqual(3);
    for(let j=1;j<issue.visits.length;j++)expect(issue.visits[j].at-issue.visits[j-1].at).toBeGreaterThanOrEqual(day);
  }
});
