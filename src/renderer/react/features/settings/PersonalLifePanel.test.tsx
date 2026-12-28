// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_LIFE_POLICY, LIFE_LIMITS, type LifeDeskCommand, type LifeDeskResult, type LifeDeskView, type LifeWork } from "../../../../shared/personal-life";
import { PersonalLifePanel } from "./PersonalLifePanel";

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{observe(){}unobserve(){}disconnect(){}}});
let root:Root;
let panel:HTMLElement;
let work:LifeWork;
let view:LifeDeskView;
const get=vi.fn<(open?:boolean)=>Promise<LifeDeskView>>();
const change=vi.fn<(cmd:LifeDeskCommand)=>Promise<LifeDeskResult>>();
const show=async(revision=1)=>act(async()=>root.render(createElement(PersonalLifePanel,{revision})));
const byName=(label:string)=>panel.querySelector<HTMLButtonElement>('button[aria-label="'+label+'"]')!;
function button(name:string){
  const b=[...panel.querySelectorAll("button")].find(b=>b.textContent?.replace(/\s/g,"")===name.replace(/\s/g,""));
  if(!b)throw Error("missing "+name);
  return b;
}
async function click(name:string|HTMLElement){await act(async()=>{(typeof name==="string"?button(name):name).click();});}
async function fill(value:string){
  const input=panel.querySelector<HTMLTextAreaElement>('textarea[aria-label="添一笔"]')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set?.call(input,value);
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
}
beforeEach(()=>{
  vi.resetAllMocks();
  Object.assign(window,{matchMedia:()=>({matches:false,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}}),
    companion:{getPersonalLife:get,changePersonalLife:change}});
  const style=window.getComputedStyle.bind(window);
  vi.spyOn(window,"getComputedStyle").mockImplementation(el=>style(el));
  panel=document.createElement("div");document.body.append(panel);root=createRoot(panel);
  const at=Date.now();
  work={id:"one",title:"日落以前",state:"open",createdAt:at,changedAt:at,origin:"self",editions:[
    {id:"a",by:"her",at,kind:"write",reach:"private",note:"第一页的疑问",creation:{type:"text",text:"原稿写在这里。"}},
    {id:"b",by:"her",at,kind:"write",reach:"talk",note:"第二页的疑问",creation:{type:"text",text:"改过的版本。"}},
  ]};
  view={revision:12,policy:{...DEFAULT_LIFE_POLICY,enabled:true},today:1,running:false,workCount:1,readingCount:0,model:"fixture"};
  get.mockImplementation(async open=>open?{...view,works:[work],readings:[]}:{...view});
  change.mockImplementation(async()=>({view}));
});
afterEach(async()=>{
  await act(async()=>root.unmount());
  delete window.settings;
  document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();
});

it("独处可单独选纯文字档案、切换具体模型，再恢复默认聊天模型",async()=>{
  const listModelProfiles=vi.fn(async()=>({profiles:[
    {id:"light",provider:"独处服务",model:"small",models:["medium","small"],textOnlyModels:["small"],explicitTransport:"responses"},
    {id:"other",provider:"另一个服务",model:"text",textOnlyModels:["text"],explicitTransport:"anthropic"},
  ]}));
  window.settings={listModelProfiles} as never;
  change.mockImplementation(async cmd=>{
    if(cmd.type==="configure"){
      const selected=cmd.patch.modelSelection;
      view={...view,policy:{...view.policy,...cmd.patch},model:selected==null?"fixture":selected.modelId};
    }
    return {view};
  });
  await show();
  expect(listModelProfiles).not.toHaveBeenCalled();
  await click("指定模型");
  expect(listModelProfiles).toHaveBeenCalledWith("selection");
  expect(panel.textContent).toContain("不会改用聊天模型");
  const choose=async(name:string,value:string)=>act(async()=>{
    const control=panel.querySelector<HTMLSelectElement>('select[aria-label="'+name+'"]')!;
    expect(control.disabled).toBe(false);
    control.value=value;
    control.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await choose("模型档案","light");
  expect(view.policy.modelSelection).toEqual({profileId:"light",modelId:"small"});
  expect(panel.textContent).toContain("「small」");
  await choose("具体模型","medium");
  expect(view.policy.modelSelection).toEqual({profileId:"light",modelId:"medium"});
  await choose("模型档案","other");
  expect(view.policy.modelSelection).toEqual({profileId:"other",modelId:"text"});
  await click("跟随默认聊天模型");
  expect(view.policy.modelSelection).toBeNull();
  expect(panel.textContent).toContain("「fixture」");
  expect(panel.querySelector('select[aria-label="模型档案"]')).toBeNull();
});

it("独处运行中锁定档案和具体模型",async()=>{
  window.settings={listModelProfiles:async()=>({profiles:[{id:"known",provider:"服务",model:"tiny"}]})} as never;
  view={...view,running:true,policy:{...view.policy,modelSelection:{profileId:"known"}}};
  await show();
  expect(button("跟随默认聊天模型").disabled).toBe(true);
  expect(panel.querySelectorAll(".cy-profile-picker select:disabled")).toHaveLength(2);
});

it("jumps to the evidence edition even in the current work, and pauses learning without removing the notebook",async()=>{
  get.mockImplementation(async open=>open?{...view,works:[work],readings:[],
    tendencies:view.policy.learnFromChoices===false?undefined:[{kind:"speech",support:4,contrary:1,
      latest:work.createdAt,examples:[{workId:work.id,editionId:"a"}]}]}:{...view});
  change.mockImplementation(async()=>{
    view={...view,policy:{...view.policy,learnFromChoices:false}};
    return {view};
  });
  await show();
  expect(panel.textContent).not.toContain("用引语收尾");
  await click("查看手记与材料");
  expect(panel.textContent).toContain("用引语收尾");
  expect(panel.textContent).toContain("改过的版本。");
  await click("日落以前 · 第 1 版");
  expect(panel.textContent).toContain("原稿写在这里。");
  await fill("还没写完");
  await click(byName("下一版"));
  await click("日落以前 · 第 1 版");
  expect(panel.querySelector("textarea")?.value).toBe("还没写完");
  await click(byName("从自主选择中积累偏好"));
  expect(change).toHaveBeenCalledWith({type:"configure",revision:12,patch:{learnFromChoices:false}});
  expect(panel.textContent).not.toContain("用引语收尾");
  expect(panel.textContent).toContain("原稿写在这里。");
});

it("keeps the private question behind the notebook and opens its exact source",async()=>{
  get.mockImplementation(async open=>open?{...view,works:[work],readings:[],
    inquiry:{at:work.createdAt,question:"有人会记得这条路上有多少个台阶吗？",from:[{workId:work.id,editionId:"a"}]}}:{...view});
  await show();
  expect(panel.textContent).not.toContain("多少个台阶");
  await click("查看手记与材料");
  expect(panel.textContent).toContain("多少个台阶");
  await click("日落以前 · 第 1 版");
  expect(panel.textContent).toContain("原稿写在这里。");
  await click("合上手记");
  expect(panel.textContent).not.toContain("多少个台阶");
});

it("shows the same flattened paper as the measurement and keeps covered marks out of the image",async()=>{
  work.editions[1]={...work.editions[1],kind:"sketch",creation:{type:"sketch",paper:"#ffffff",
    marks:[["oval",0,0,5,5,"#F59180"],["box",0,0,5,5,"#303050"]]}};
  await show();await click("查看手记与材料");
  const image=panel.querySelector('svg[aria-label="2 笔画出的格纸画"]')!;
  expect(image.getAttribute("viewBox")).toBe("0 0 96 64");
  expect([...image.querySelectorAll("path")].map(s=>s.getAttribute("fill"))).toEqual(["#303050","#FFFFFF"]);
  expect(panel.textContent).toContain("36 格异于纸色");
  expect(panel.textContent).toContain("0 格未被后笔覆盖");
  expect(panel.textContent).toContain("36 格未被后笔覆盖");
});

it("locates a one-cell revision between two drawings only in the owner's comparison",async()=>{
  work.editions=work.editions.map((p,i)=>({...p,kind:"sketch",creation:{type:"sketch",paper:"#ffffff",
    marks:[["line",95,63,95,63,i?"#003366":"#229933"]]}}));
  await show();await click("查看手记与材料");
  const map=()=>panel.querySelector('svg[aria-label="1 格颜色不同的位置"]');
  expect(map()).toBeNull();
  await click("和上次并排看");
  expect(map()?.querySelector('path[fill="#B52050"]')?.getAttribute("d")).toBe("M95 63H96v1H95Z");
  expect(panel.textContent).toContain("(95, 63)　#229933 → #003366");
  await click("收起对照");
  expect(map()).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it("keeps the owner in control when the last available edition is full",async()=>{
  view.workCount=LIFE_LIMITS.works;
  view.manualBlocked="capacity";
  view.blocked="capacity";
  work.editions=Array.from({length:LIFE_LIMITS.editions},(_,i)=>({...work.editions[0],id:"p"+i}));
  get.mockImplementation(async open=>open?{...view,works:[work],readings:[]}:{...view});
  await show();await click("查看手记与材料");
  expect(button("给她一点时间 · 1 次").disabled).toBe(true);
  expect(panel.textContent).toContain("暂时不能另起一件");
  expect(panel.textContent).toContain("这件手记已满");
  expect(panel.textContent).not.toContain("版递给她");
  expect(panel.querySelector('textarea[aria-label="添一笔"]')).toBeNull();
  expect(button("删除这件").disabled).toBe(false);
  expect(button("导出全部可见版本与材料").disabled).toBe(false);
});

it("follows an owner's separate note in both directions, comparing with the pinned version",async()=>{
  const branch:LifeWork={...work,id:"loose",origin:"reader",responseTo:{workId:work.id,editionId:"a"},editions:[
    {id:"q",at:Date.now(),by:"owner",kind:"reply",note:"我在这儿添一笔",basedOn:"a",reach:"private"},
    {id:"r",at:Date.now(),by:"her",kind:"write",note:"想试试看",basedOn:"q",reach:"private",creation:{type:"text",text:"我会这样写。"}},
  ]};
  view.workCount=2;
  get.mockImplementation(async open=>open?{...view,works:[work,branch],readings:[]}:{...view});
  await show();await click("查看手记与材料");
  expect(panel.textContent).not.toContain("打开添笔另稿");
  await click(byName("上一版"));await click("打开添笔另稿 1");
  expect(panel.textContent).toContain("我会这样写。");
  await click("和上次并排看");
  expect(panel.textContent).toContain("原稿写在这里。");
  expect(panel.textContent).not.toContain("改过的版本。");
  await click("回看《日落以前》第 1 版");
  expect(panel.textContent).toContain("第一页的疑问");
});
it("navigates from a private offshoot to its precise source version",async()=>{
  const derived:LifeWork={...work,id:"two",origin:"conversation",responseTo:{workId:"one",editionId:"a"},
    editions:[{...work.editions[1],id:"c",note:"后来从另一个角度试过一遍。"}]};
  view.workCount=2;
  get.mockImplementation(async open=>open?{...view,works:[derived,work],readings:[]}:{...view});
  await show();await click("查看手记与材料");
  expect(panel.textContent).toContain("另一个角度");
  await click("回看《日落以前》第 1 版");
  expect(panel.textContent).toContain("原稿写在这里");
  expect(panel.textContent).not.toContain("改过的版本");
});

it("only opens on demand, hides immediately in background and disregards old responses",async()=>{
  await show();
  expect(get).toHaveBeenCalledWith(false);
  expect(panel.textContent).not.toContain("日落以前");
  await click("查看手记与材料");
  expect(panel.textContent).toContain("日落以前");
  let deliver!:(v:LifeDeskView)=>void;
  get.mockImplementationOnce(()=>new Promise(resolve=>{deliver=resolve;}));
  await click("刷新");
  vi.spyOn(document,"hidden","get").mockReturnValue(true);
  await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
  expect(panel.textContent).not.toContain("日落以前");
  await act(async()=>{deliver({...view,works:[work]});});
  expect(panel.textContent).not.toContain("日落以前");
  expect(change).not.toHaveBeenCalled();
});

it("keeps each unsent note attached to its own edition, also when a newer version arrives",async()=>{
  await show();await click("查看手记与材料");
  await click("和上次并排看");
  expect(panel.textContent).toContain("原稿写在这里。");
  expect(panel.textContent).toContain("改过的版本。");
  await fill("第二版的意见");
  expect(button("把第 2 版递给她 · 1 次").disabled).toBe(true);
  await click(byName("上一版"));
  expect(panel.querySelector("textarea")?.value).toBe("");
  await fill("第一版的意见");
  await click(byName("下一版"));
  expect(panel.querySelector("textarea")?.value).toBe("第二版的意见");
  work={...work,editions:[...work.editions,{...work.editions[1],id:"c",note:"刚刚写下的第三页"}]};
  view.revision++;
  await click("刷新");
  await click("添在第 2 版旁边");
  expect(change).toHaveBeenCalledWith({type:"reply",workId:"one",editionId:"b",text:"第二版的意见",revision:13});
});
it("can offer a single historical edition without sending the draft from the renderer",async()=>{
  await show();await click("查看手记与材料");await click(byName("上一版"));
  await click("把第 1 版递给她 · 1 次");
  expect(change).toHaveBeenCalledWith({type:"step",revision:12,invitation:{workId:"one",editionId:"a"}});
  expect(change).toHaveBeenCalledTimes(1);
});

it("allows export and individual removal even when visits have been switched off",async()=>{
  view.policy.enabled=false;
  const create=vi.fn(()=>"blob:desk");
  vi.stubGlobal("URL",class extends URL {static createObjectURL=create;static revokeObjectURL=vi.fn();});
  vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
  await show();await click("查看手记与材料");await click("导出全部可见版本与材料");
  expect(create).toHaveBeenCalledWith(expect.any(Blob));
  expect(button("删除这件").disabled).toBe(false);
  expect(button("收起不给她用").disabled).toBe(false);
  expect(panel.querySelector('textarea[aria-label="添一笔"]')).toBeNull();
  expect(panel.textContent).not.toContain("递给她");
  expect(change).not.toHaveBeenCalled();
});

it("uses the actual lease revision for stopping and ignores a late success",async()=>{
  let finish!:(result:LifeDeskResult)=>void;
  change.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  await show();await click("给她一点时间 · 1 次");
  view.revision=13;
  const stopped={...view,revision:14,last:{at:Date.now(),outcome:"interrupted" as const}};
  change.mockResolvedValueOnce({view:stopped});
  await click("停止这次");
  expect(change).toHaveBeenLastCalledWith({type:"stop",revision:13});
  await act(async()=>{finish({view:{...view,last:{at:Date.now(),outcome:"saved"}}});});
  expect(panel.textContent).toContain("已中断");
  expect(panel.textContent).not.toContain("留下一笔");
});

it("plays her written parts in sync, switches to solo and stops on closing",async()=>{
  const start=vi.fn(),stop=vi.fn(),close=vi.fn(async()=>{});
  class Audio {
    currentTime=0;state="running";close=close;
    async resume(){}
    createOscillator(){return {frequency:{value:0},start,stop,connect:vi.fn()};}
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}};}
  }
  vi.stubGlobal("AudioContext",Audio);
  const text="♩ = 60\n短：1230\n长：—5——";
  work.editions[1].creation={type:"text",text};
  await show();await click("查看手记与材料");
  expect(panel.textContent).toContain(text);
  expect(panel.textContent).toContain("第 4 拍只有长");
  expect(start).not.toHaveBeenCalled();
  await click("一起听");
  expect(start).toHaveBeenCalledTimes(4);
  expect(start.mock.calls[3][0]).toBeCloseTo(start.mock.calls[1][0]);
  expect(stop.mock.calls[3][0]-start.mock.calls[0][0]).toBeCloseTo(4);
  await click("只听长");
  expect(close).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(5);
  expect(start.mock.calls[4][0]-start.mock.calls[0][0]).toBeCloseTo(1);
  await click("合上手记");
  expect(close).toHaveBeenCalledTimes(2);
});

it("shows the real grid and stops audio on closing the notebook",async()=>{
  const close=vi.fn(async()=>{});
  const start=vi.fn(),stop=vi.fn();
  class Audio {
    currentTime=0;state="running";close=close;
    async resume(){}
    createOscillator(){return {frequency:{value:0},start,stop,connect:vi.fn()};}
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}};}
  }
  vi.stubGlobal("AudioContext",Audio);
  work.editions[0].creation={type:"pattern",palette:["#aaaaaa","#000000"],rule:5,seed:"1010",rows:Array(16).fill("1010"),counts:[32,32]};
  work.editions[1].creation={type:"score",melody:"1020",beats:4,bpm:120,rests:2};
  await show();await click("查看手记与材料");await click("和上次并排看");
  expect(panel.querySelectorAll("svg[role=img] rect")).toHaveLength(64);
  expect(panel.textContent).toContain("首行 2 格，末行 2 格。中间每行都是 2 格。");
  await click("播放这版");
  expect(start).toHaveBeenCalledTimes(2);
  expect(start.mock.calls[1][0]-start.mock.calls[0][0]).toBeCloseTo(1);
  expect(stop.mock.calls[1][0]-start.mock.calls[0][0]).toBeCloseTo(2);
  await click("合上手记");
  expect(close).toHaveBeenCalledTimes(1);
});

it("首次使用时就能看到花圃和小刊，不读取正文或自动打开开关",async()=>{
  view.policy={...DEFAULT_LIFE_POLICY};
  view.workCount=0;
  await show();
  expect([...panel.querySelectorAll(".cy-life-cover h4")].map(n=>n.textContent)).toEqual(["潮汐花圃","三日小刊"]);
  expect(panel.textContent).toContain("独处未开启");
  expect(panel.querySelector(".cy-life__pond,.cy-life__press")).toBeNull();
  expect(get.mock.calls).toEqual([[false]]);
  expect(change).not.toHaveBeenCalled();
  view.policy={...DEFAULT_LIFE_POLICY,enabled:true,automatic:true};
  await show(2);
  expect(panel.textContent).toContain("还没有停留");
  expect(panel.textContent).toContain("还没有开刊");
  expect(panel.textContent).not.toContain(work.title);
});
it("keeps the pond private while closed and shows the exact earlier state on request",async()=>{
  const first={id:"g1",at:work.createdAt,aim:"只留给她自己的一圈",intention:"起头的一朵",pond:Array(9).fill(null)};
  const second={...first,id:"g2",at:work.createdAt+10,intention:"后来的一朵",pond:[{color:"杏",age:0},...Array(8).fill(null)]};
  get.mockImplementation(async open=>open?{...view,hasGarden:true,works:[],readings:[],
    garden:{visits:[first,second],outlooks:[],dispositions:[{at:work.createdAt+20,line:"新的理解",from:[]}]}}:{...view,hasGarden:true});
  await show();
  expect(panel.textContent).not.toContain(first.aim);
  await click("查看花圃");
  expect(panel.querySelector<HTMLDetailsElement>(".cy-life__garden")?.open).toBe(true);
  expect(panel.textContent).toContain(second.intention);
  expect(panel.textContent).toContain("新的理解");
  expect(panel.querySelector(".cy-life__pond")?.getAttribute("aria-label")).toContain("1杏余6");
  await click("上一次");
  expect(panel.textContent).toContain(first.intention);
  expect(panel.querySelector(".cy-life__pond")?.getAttribute("aria-label")).toContain("1空");
  await click("合上手记");
  expect(panel.textContent).not.toContain(first.aim);
  await click(byName("潮汐花圃"));
  expect(change).toHaveBeenCalledWith({revision:12,type:"configure",patch:{tideGarden:false}});
});

it("opens the private press separately, distinguishes a sunk draft from the printed page, and pauses it",async()=>{
  const a={title:"月亮",seed:"许多天以后的月亮",cost:2 as const},b={title:"星星",seed:"今天的星星",cost:1 as const};
  const at=work.createdAt;
  get.mockImplementation(async open=>open?{...view,hasPress:true,works:[],readings:[],
    press:{insights:[],valuations:[{at:at+9*86400000,through:4,sources:[],
        horizons:[{remaining:1,sources:[4],picture:"月亮落在最后一页的杯底。"}]}],issues:[{number:4,
        calendar:{at:at-2*86400000,through:3,first:1,sources:[1,2],wish:"想留一天看看还会遇到什么。",mode:"promise",occasion:"落下的东西有了归处"},visits:[
      {at,offered:[a,b],choice:0,start:0,text:"从窗台上掉下来了一枚月亮。",jewel:"一枚月亮"},
        {at:at+86400000,offered:[a,b],choice:0,start:0,text:"第二天月亮又爬回了窗台。",hope:"希望它见到星星。",exception:"掉下来",
        spark:{words:"今天的星星",guess:"stay",side:"switch"},trust:{continue:{hits:3,sources:[1,2,3],percent:80}},
        outlook:{together:{percent:25,hits:0,sources:[1,2]},missNew:{percent:50,hits:1,sources:[1,2]}}},
      {at:at+172800000,offered:[a,b],choice:null}],edition:{binding:"loose",printed:[0]},
      review:{at:at+4*86400000,verdict:"keep",turns:[{slot:2,answer:"change",concern:"missed",note:"也想看看星星的那一面。",feeling:"fade"}]}}]}}:
    {...view,workCount:0,hasPress:true});
  await show();
  expect(panel.textContent).not.toContain("月亮又爬回");
  await click("翻开小刊");
  expect(panel.querySelector<HTMLDetailsElement>(".cy-life__press")?.open).toBe(true);
  expect(panel.textContent).toContain("收入成刊");
  expect(panel.textContent).toContain("只留原稿");
  expect(panel.textContent).toContain("接着写 1 次");
  expect(panel.textContent).toContain("月亮又爬回");
  expect(panel.textContent).toContain("希望它见到星星");
  expect(panel.textContent).toContain("想换个安排");
  expect(panel.textContent).toContain("动笔前的预感");
  expect(panel.textContent).toContain("第一眼停在《星星》");
  expect(panel.textContent).toContain("第一眼与后来");
  expect(panel.textContent).toContain("还看不出她能否分辨哪一种心动会淡去");
  expect(panel.textContent).toContain("以为还会惦记。她选了另一篇。隔些天再看，已经淡了");
  expect(panel.textContent).toContain("那时，她有多信自己的判断");
  expect(panel.textContent).toContain("80%");
  expect(panel.textContent).toContain("她圈出了「一枚月亮」");
    expect(panel.textContent).toContain("她临时改了安排");
    expect(panel.textContent).toContain("想留一天看看还会遇到什么");
    expect(panel.textContent).toContain("开篇用了 2 回");
    expect(panel.textContent).toContain("原来留的时间，后来怎么花了");
      expect(panel.textContent).toContain("落下的东西有了归处");
      expect(panel.textContent).toContain("让她破例的是「掉下来」");
      expect(panel.textContent).toContain("兑现了 0 回");
    expect(panel.textContent).toContain("0 回照原样过，1 回改了主意");
    expect(panel.textContent).toContain("1 回她想重新安排");
  expect(panel.textContent).toContain("这天仍接着写了");
  expect(panel.textContent).toContain("没有同时读到");
  expect(panel.textContent).toContain("25%");
  expect(panel.textContent).toContain("也想看看星星的那一面");
  expect(panel.textContent).toContain("月亮落在最后一页");
  await click("合上手记");
  expect(panel.textContent).not.toContain("月亮又爬回");
  expect(panel.textContent).not.toContain("想换个安排");
  expect(panel.textContent).not.toContain("动笔前的预感");
  expect(panel.textContent).not.toContain("第一眼停在");
  expect(panel.textContent).not.toContain("第一眼与后来");
  expect(panel.textContent).not.toContain("那时，她有多信自己的判断");
    expect(panel.textContent).not.toContain("想留一天看看还会遇到什么");
    expect(panel.textContent).not.toContain("原来留的时间，后来怎么花了");
    expect(panel.textContent).not.toContain("落下的东西有了归处");
  expect(panel.textContent).not.toContain("月亮落在最后一页");
  await click(byName("三日小刊"));
  expect(change).toHaveBeenCalledWith({revision:12,type:"configure",patch:{littlePress:false}});
});

it("keeps the closed desk content-free after another window closes a pending read",async()=>{
  view.snapshot={revision:12,period:"晚间",season:"冬季",sketch:{marks:12},garden:{flowers:1,remaining:2},press:{remaining:1}};
  await show();
  expect(panel.textContent).toContain("12/32");
  expect(panel.textContent).not.toContain(work.title);
  const toggle=byName("合上手记");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  let finish!:(v:LifeDeskView)=>void;
  get.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}));
  await click(toggle);
  await act(async()=>{window.dispatchEvent(new StorageEvent("storage",{key:"cyrene.closeNotebook",newValue:"1"}))});
  await act(async()=>finish({...view,works:[work],readings:[]}));
  expect(panel.textContent).not.toContain(work.title);
  expect(panel.querySelector(".cy-life__garden")).toBeNull();
  await click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await click(toggle);
  expect(panel.textContent).not.toContain("改过的版本");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});
