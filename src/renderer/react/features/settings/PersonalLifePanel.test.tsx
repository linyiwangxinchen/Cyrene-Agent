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
  document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();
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
