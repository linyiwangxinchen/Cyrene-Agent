import {describe,expect,it} from "vitest";
import {type PressBook,type PressIssue, type PressTask, type PressVisit} from "../../shared/little-press";
import {pressPlan,readPress,finishPress} from "./press";
import {innerTrust,sparkAt,trustAt} from "./press-judgment";
import {blankDesk} from "./store";
import {projectDesk} from "./projection";

const day=86400000,at=(n:number)=>Date.UTC(2026,0,1)+day*n;
const draft:PressTask={title:"灰雀",seed:"雨过天晴，灰雀躲在最后一片叶子下。",cost:3};
const other:PressTask={title:"小鱼",seed:"雨过天晴，一条小鱼第一次听到钟声。",cost:1};
const spark={words:"一片叶子",guess:"stay" as const,side:"continue" as const};
function issue(n:number,redo=false):PressIssue{
  const t=(n-1)*20;
  const v=(k:number):PressVisit=>({at:at(t+k*3),choice:0,offered:[draft,other],start:0,
    text:["小鸟啄破绿色的屋檐。","雨珠落了一地。","树叶外是明晃晃的天光。"][k],...(k?{spark}:{} )});
  return {number:n,visits:[v(0),v(1),v(2)],edition:{binding:"loose",printed:[0]},
    review:{at:at(t+10),verdict:"mixed",thought:"有一点可惜。",
      turns:[{slot:2,answer:redo?"change":"again",concern:"missed",note:"可惜没有钟声。",feeling:"stay"},
        {slot:3,answer:"change",concern:"making",note:"写太快了。",feeling:"fade"}]}};
}
function book(n=3):PressBook{return {issues:Array.from({length:n},(_,j)=>issue(j+1)),insights:[]};}
function ready(reverse=false){
  const d=blankDesk();d.offset=Number(reverse);Object.assign(d.policy,{enabled:true,automatic:true});
  const active=issue(4);delete active.review;delete active.edition;active.visits.splice(1);
  const b=book();b.issues.push(active);d.press=b;
  return d;
}

describe("judging a first impression",()=>{
  it("uses one judgement per issue, derives distinct estimates from separate delayed answers",()=>{
    const b=book();b.issues[0]=issue(1,true);b.issues[1]=issue(2,true);b.issues[2]=issue(3,true);
    expect(trustAt(b,at(52))).toEqual({
      continue:{hits:0,percent:20,sources:[1,2,3]},stay:{
        feeling:{hits:3,percent:80,sources:[1,2,3]},worth:{hits:0,percent:20,sources:[1,2,3]}}});
    for(const i of b.issues){
      i.edition={binding:"thread",printed:[0,1,2]};i.review!.verdict="keep";
      i.visits[1].trust=trustAt(book(),at(52));i.visits[1].hope="是天气好吧。";
    }
    expect(innerTrust(trustAt(b,at(52)))?.把今天给后文?.隔些天仍愿意的可能).toBe(20);
    expect(innerTrust(trustAt(book(),at(52)))?.把今天给后文?.隔些天仍愿意的可能).toBe(80);
    for(const i of b.issues)for(const v of i.visits)delete v.spark;
    expect(trustAt(b,at(52))).toEqual({continue:{hits:0,percent:20,sources:[1,2,3]}});
  });
  it("can still miss an unchosen phrase without learning a fictitious payoff",()=>{
    const b=book();
    for(const i of b.issues){
      i.visits[1]={...i.visits[1],choice:1,start:1,spark:{...spark,guess:"fade"}};
      i.visits[2]={...i.visits[2],choice:null,start:undefined,spark:undefined};
    }
    expect(trustAt(b,at(52))).toEqual({switch:{hits:3,percent:80,sources:[1,2,3]},
      fade:{feeling:{hits:3,percent:80,sources:[1,2,3]}}});
    for(const i of b.issues)i.review!.turns![0].feeling="unsure";
    expect(trustAt(b,at(52))?.fade).toBeUndefined();
  });
  it("excludes duplicate issues, very early, skipped, ambiguous, future and stale judgements",()=>{
    const b=book(2);
    expect(trustAt(b,at(30))).toBeUndefined();
    expect(trustAt(b,at(121))).toBeUndefined();
    expect(trustAt(b,at(31))?.stay?.feeling?.percent).toBe(75);
    for(const change of [(i:PressIssue)=>{i.review!.at=i.visits[2].at+day},(i:PressIssue)=>{i.number=1},
      (i:PressIssue)=>{i.review!.verdict="pass"},(i:PressIssue)=>{delete i.edition},
      (i:PressIssue)=>{i.review!.turns=[]},(i:PressIssue)=>{i.visits.pop()}]){
      const c=structuredClone(b);change(c.issues[1]);expect(trustAt(c,at(34))).toBeUndefined();
    }
    const c=book(15);
    for(let n=4;n<=15;n++)c.issues[n-1]=issue(n,true);
    expect(trustAt(c,at(296))?.continue).toMatchObject({hits:0,percent:7,sources:Array.from({length:12},(_,j)=>j+4)});
  });
  it("requires an unambiguous phrase from the original material, never a draft written today",()=>{
    const first=ready().press!.issues.at(-1)!;
    for(const words of ["雨过天晴","只在今天写过","最后。","一","不存在"])
      expect(sparkAt(first,draft,other,0,{words,guess:"stay"})).toBeUndefined();
    expect(sparkAt(first,draft,other,0,{words:"钟声",guess:"stay",side:"continue"})?.side).toBe("switch");
    expect(sparkAt(first,draft,other,0,{words:"钟声。",guess:"fade"})).toEqual({words:"钟声",guess:"fade",side:"switch"});
    expect(sparkAt(first,draft,other,0,{words:"天晴，灰雀",guess:"fade"})).toBeUndefined();
    expect(sparkAt(first,draft,other,0,{words:"绿色的屋檐",guess:"unsure"})?.side).toBe("continue");
    expect(sparkAt(first,draft,other,0,{words:"钟声",guess:"sure"})).toBeUndefined();
  });
  it("resolves the same exact name on either side and allows a choice against the feeling",()=>{
    for(const reverse of [false,true]){
      const d=ready(reverse),p=pressPlan(d,at(64))!;
      if(p.kind!=="write")throw Error("Missing fork");
      const title=p.offered.find(t=>t!==p.follow)!.title;
      expect(p.input).not.toMatch(/编号|私签|保留|可惜没有钟声|期号|散页/);
      const raw={action:"write",pick:title,spark,text:"这次我听见了一串轻快的声音。"};
      expect(readPress(p,{...raw,pick:"别的题"})).toBeUndefined();
      const dec=readPress(p,raw)!;
      expect(readPress(p,{...raw,stay:78,fade:8,unsure:14})).toEqual(dec);
      expect(readPress(p,{...raw,预感:{把今天给后文:80,初看以为会长久:80}})).toEqual(dec);
      expect(readPress(p,{...raw,预感:{把今天给后文:81}})).toBeUndefined();
      expect(readPress(p,{...raw,预感:{把今天给新题:80}})).toBeUndefined();
      expect(readPress(p,{...raw,预感:{把今天给后文:80,别的字段:1}})).toBeUndefined();
      for(const bad of [-1,101,0.3,"true",true,{guess:"stay"}])
        expect(readPress(p,{...raw,stay:bad})).toBeUndefined();
      expect(readPress(p,{...raw,other:12})).toBeUndefined();
      const stale=structuredClone(d);
      stale.press!.issues[0].review!.turns![0].answer="change";
      expect(finishPress(stale,p,dec,at(64),at(64))).toBe("unchanged");
      expect(finishPress(d,p,dec,at(64),at(64))).toBe("saved");
      const active=d.press!.issues.at(-1)!;
      expect(active.visits[1]).toMatchObject({start:1,choice:reverse?0:1,spark,trust:{continue:{hits:3}}});
      const next=pressPlan(d,at(68))!;
      expect(finishPress(d,next,{kind:"rest"},at(68),at(68),()=>"all")).toBe("rest");
      const r=pressPlan(d,at(72))!;
      expect(r.input).toContain("第一眼心动的字");
      expect(r.input).not.toMatch(/stay|fade|把握|信任/);
      const review=readPress(r,{action:"review",thought:"这回很奇怪。",verdict:"keep",
        turns:[{slot:2,answer:"again",concern:"missed",note:"还好这段留下来了。",feeling:"fade"}],
        line:"那一片叶子让我心里亮了一下。",reach:"talk"})!;
      expect(finishPress(d,r,review,at(72),at(72))).toBe("saved");
      expect(active.review?.turns?.[0].feeling).toBe("fade");
      expect(active.review?.telling).toBeUndefined();
      expect(projectDesk(d).items).toHaveLength(0);
    }
  });
});
