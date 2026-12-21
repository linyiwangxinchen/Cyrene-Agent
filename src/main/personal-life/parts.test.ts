import { expect, it } from "vitest";
import { partFacts, scoreNotes, writtenScore } from "../../shared/life-score";
import { describePage } from "./chat";
import { presentWork } from "./activity";
import { blankDesk, type StoredWork } from "./store";

const text="速度：♩=75，3/4，6拍\n左手：2 3 0｜3 5 0\n另一行：— 1 —｜— 2 —\n记号：横线表示延续。";
it("reads even parts without changing the original page or assigning an instrument",()=>{
  const score=writtenScore(text)!;
  expect(score).toEqual({bpm:75,beats:6,parts:[{name:"左手",line:"230350"},{name:"另一行",line:"-1--2-"}]});
  expect(scoreNotes(score).filter(n=>n.part===1)).toEqual([{part:1,start:1,pitch:1,length:3},{part:1,start:4,pitch:2,length:2}]);
  expect(partFacts(score)).toMatchObject({同时有多行在响:[2,4,5],全部静默:[],各行:[
    {只有这行在响:[1],起首没有前音的横线数:0},{只有这行在响:[3,6],起首没有前音的横线数:1}]});
  const silence=writtenScore("90 BPM\n上: -10-0-\n中: 10--00\n下: 131-0-")!;
  expect(partFacts(silence).全部静默).toEqual([5,6]);
  expect(scoreNotes(silence).map(n=>n.length)).toEqual([1,1,1,1,2]);
});

it("leaves ambiguous speed, extra or unfinished rows and ordinary prose as writing",()=>{
  for(const input of [text.replace("75","250"),text.replace("75","x"),text.replace("6拍","5拍"),
    text.replace("左手","另一行"),text.replace("2 3","8 3"),text.replace("3 5 0","3 5"),text+"\n新：1 * 2",
    "BPM=60\n甲:1 2 3\n乙:1 2 3\n丙: 1 2 4\n丁: 0 3 1\n戊: 1 3 5",
    "每分钟60拍\nx:101\nx:232","上:1234\n下:4567",text+"\n速度：88","一条河分成两条。\n钟声：70\n日期：123",
    "速度：90\n甲:"+"1".repeat(65)+"\n乙:"+"2".repeat(65),"BPM=80\n甲:1-0\n乙:---"])
    expect(writtenScore(input)).toBeUndefined();
});

it("offers facts on the original writing only when that text is in scope",()=>{
  const d=blankDesk(),work:StoredWork={id:"w",origin:"self",title:"重叠",createdAt:10,changedAt:10,state:"open",sources:[],
    editions:[{id:"p",at:10,kind:"write",by:"her",reach:"talk",note:"想知道哪里停了",creation:{type:"text",text}}]};
  d.works.push(work);
  const initial=structuredClone(work);
  const visible=JSON.stringify(presentWork(d,work,0,true,"Asia/Shanghai"));
  expect(visible).toContain('"只有这行在响":[3,6]');
  expect(work).toEqual(initial);
  const cue={id:"p",at:10,kind:"write" as const,offer:false,self:true,note:"哪里停了",creation:work.editions[0].creation};
  expect(describePage(cue,15)).toContain("多行谱面核对");
  expect(describePage({...cue,creation:undefined},15)).not.toContain("多行谱面核对");
  const long={...cue,creation:{type:"text" as const,text:"字".repeat(380)+"\n"+text+"\n"+"字".repeat(210)}};
  expect(describePage(long,15)).not.toContain("多行谱面核对");
  expect(describePage(long,15,"Asia/Shanghai",true)).toContain("多行谱面核对");
});
