import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, InputNumber, Modal, Select, Switch } from "antd";
import type { LifeBlocked, LifeDeskResult, LifeDeskView, LifeOutcome, LifePolicy } from "../../../../shared/personal-life";
import { LifeNotebook, dateLabel, type DeskAction } from "./LifeNotebook";
import "./personal-life.css";
import {DeskStatus, showDesk, setShowDesk} from "./DeskStatus";
import { ProfileModelPicker } from "./ProfileModelPicker";
import { LifeActivities, type Activity } from "./LifeActivities";

const outcomeLabel:Record<LifeOutcome,string>={
  capacity:"这次没有存下，空间已满，自动独处已暂停",
  look:"只翻了翻，没添一笔",
  saved:"留下一笔",rest:"休息了一会儿",unchanged:"没改动",interrupted:"已中断，原稿保留",
  failed:"请求失败，没有保存新版本",invalid:"动作无法执行，没有保存新版本",
};
const stateLabel:Record<LifeBlocked | NonNullable<LifeDeskResult["error"]>,string>={
  disabled:"未开启",automatic_off:"只在你点选时进行",memory:"个人记忆已关闭",
  privacy:"需开启并保存虚构角色小记、记录互动与私聊延续，选择事务助手以外的关系，并解除关系和能力暂停。",
  busy:"有对话或任务正在进行",locked:"设备已锁定或休眠",battery:"使用电池，暂停自动活动",
  waiting:"等待空闲或下一次间隔",quiet:"还没到可用时段",budget:"已达到今天的上限",
  no_model:"请先选择可用的独处模型",unavailable:"暂时无法读取",capacity:"空间已满，请先整理已有内容",
  invalid:"设置或文字无效，请检查长度和内容",stale:"内容已变化，已重新读取。请核对后再操作。",missing:"原来的版本或材料已不可用",
};

type Timing=Pick<LifePolicy,"dailyCalls"|"intervalMinutes"|"startHour"|"endHour">;
const hours=Array.from({length:24},(_,value)=>({value,label:String(value).padStart(2,"0")+":00"}));
function TimingControls({policy,pending,apply}:{policy:LifePolicy;pending:boolean;apply:(patch:Timing)=>void}){
  const [timing,setTiming]=useState<Timing>(()=>({dailyCalls:policy.dailyCalls,intervalMinutes:policy.intervalMinutes,
    startHour:policy.startHour,endHour:policy.endHour}));
  const field=(key:keyof Timing,value:number|null)=>{if(value!=null)setTiming(old=>({...old,[key]:value}));};
  const dirty=(Object.keys(timing) as (keyof Timing)[]).some(k=>timing[k]!==policy[k]);
  return <details className="cy-life__time">
    <summary>每天最多 {policy.dailyCalls} 次 · 自动间隔 {policy.intervalMinutes} 分钟 · {
      policy.startHour===policy.endHour?"全天":hours[policy.startHour].label+" 至 "+hours[policy.endHour].label}</summary>
    <div className="cy-companion__form">
      <label>每天最多调用次数<InputNumber aria-label="每天最多调用次数" min={1} max={24} precision={0}
        value={timing.dailyCalls} onChange={v=>field("dailyCalls",v)}/></label>
      <label>自动间隔（分钟）<InputNumber aria-label="自动间隔" min={15} max={1440} precision={0}
        value={timing.intervalMinutes} onChange={v=>field("intervalMinutes",v)}/></label>
      <label>开始时间<Select aria-label="独处开始时间" options={hours} value={timing.startHour} onChange={v=>field("startHour",v)}/></label>
      <label>结束时间<Select aria-label="独处结束时间" options={hours} value={timing.endHour} onChange={v=>field("endHour",v)}/></label>
      <p className="cy-companion__wide">按个人资料中的时区计算。起止相同表示全天。手动可以跳过时段与间隔，仍会占用今日次数。已发出的请求即使取消也会计次。</p>
      <Button disabled={!dirty || pending} onClick={()=>apply(timing)}>应用时段与额度</Button>
    </div>
  </details>;
}

export function PersonalLifePanel({revision}:{revision:number}){
  const api=window.companion;
  const [view,setView]=useState<LifeDeskView>();
  const [target,setTarget]=useState<Activity>();
  const desk=useRef<HTMLElement>(null);
  const [sidebar,setSidebar]=useState(showDesk);
  const [issue,setIssue]=useState("");
  const [pending,setPending]=useState<DeskAction["type"]>();
  const [confirmation,setConfirmation]=useState<{action:DeskAction;message:string;revision:number}>();
  const opened=useRef(false);
  const token=useRef(0);
  const requests=useRef(0);
  const refresh=useCallback(async (open=opened.current)=>{
    const id=++token.current;
    try{
      const data=await api?.getPersonalLife?.(open);
      if(id!==token.current)return;
      opened.current=!!data?.works && open;
      setView(data??undefined);
    }catch{
      if(id!==token.current)return;
      setView(undefined);opened.current=false;setIssue("手记暂时无法读取，请稍后重试。");
    }
  },[api]);
  const closeNotebook=useCallback(()=>{
    opened.current=false;++token.current;
    setTarget(undefined);
    setView(v=>v && {...v,works:undefined,readings:undefined,tendencies:undefined,inquiry:undefined,garden:undefined,press:undefined});
    setConfirmation(undefined);
  },[]);
  const closeEverywhere=()=>{
    closeNotebook();
    try {localStorage.setItem("cyrene.closeNotebook",String(Date.now()))}catch{/* local concealment remains effective */}
  };
  useEffect(()=>{
    function onStorage(e:StorageEvent){if(e.key==="cyrene.closeNotebook")closeNotebook()}
    window.addEventListener("storage",onStorage);
    return ()=>window.removeEventListener("storage",onStorage);
  },[closeNotebook]);
  useEffect(()=>{
    opened.current=false;
    setTarget(undefined);setView(undefined);setConfirmation(undefined);setPending(undefined);
    void refresh(false);
    const conceal=()=>{
      if(document.hidden){
        closeNotebook();
      }else void refresh();
    };
    document.addEventListener("visibilitychange",conceal);
    return ()=>{++token.current;++requests.current;opened.current=false;document.removeEventListener("visibilitychange",conceal);};
  },[refresh,revision]);
  useEffect(()=>{
    if(!view || pending)return;
    const timer=window.setInterval(()=>{
      if(!document.hidden && !confirmation)void refresh();
    },view.running?3000:45000);
    return ()=>window.clearInterval(timer);
  },[view?.running,!!view,pending,refresh,confirmation]);
  useEffect(()=>{
    if(!target || !view?.works)return;
    const page=desk.current?.querySelector<HTMLDetailsElement>(".cy-life__"+target);
    if(page){
      page.open=true;
      page.querySelector("summary")?.focus({preventScroll:true});
      page.scrollIntoView?.({block:"start"});
    }
    setTarget(undefined);
  },[target,view]);
  if(!api?.getPersonalLife || !api.changePersonalLife)return null;
  if(!view)return issue?<Alert type="warning" title={issue}
    action={<Button onClick={()=>{setIssue("");void refresh(false);}}>重试</Button>}/>:null;

  const {policy,today,running,blocked}=view;
  const busy=running || pending==="step", locked=blocked==="privacy" || blocked==="memory" || blocked==="locked";
  const disabled=!!pending || running;
  const current=view.revision;
  async function change(action:DeskAction,expected=current){
    const id=++requests.current;
    setConfirmation(undefined);setPending(action.type);setIssue("");++token.current;
    try{
      if(action.type==="stop"){
        const active=await api.getPersonalLife?.(false);
        if(!active)return false;
        expected=active.revision;
      }
      const result=await api.changePersonalLife!({...action,revision:expected});
      if(id!==requests.current)return false;
      if(result.error)setIssue(stateLabel[result.error]);
      if(action.type==="clear" || action.type==="configure" && action.patch.enabled===false)opened.current=false;
      if(opened.current)await refresh(true);
      else setView({...result.view,works:undefined,readings:undefined,tendencies:undefined,inquiry:undefined,garden:undefined,press:undefined});
      return !result.error;
    }catch{
      if(id===requests.current){setIssue("操作未能确认，请刷新后核对。");await refresh();}
      return false;
    }finally{if(id===requests.current)setPending(undefined);}
  }
  const configure=(patch:Partial<LifePolicy>)=>void change({type:"configure",patch});
  const requestConfirmation=(action:DeskAction,message:string)=>setConfirmation({action,message,revision:current});
  const full=!!view.works && !locked;
  const manualReady=policy.enabled && !!view.model && !locked && !disabled && !view.manualBlocked && today<policy.dailyCalls;
  return <section ref={desk} className="cy-companion__block cy-life" aria-label="昔涟的独处时间" data-settings-search-id="companionContinuity.life">
    <div className="cy-life__bar cy-life__heading">
      <h3>昔涟的独处时间</h3>
      <Switch aria-label="开启独处时间" checked={policy.enabled} disabled={disabled || locked && !policy.enabled}
        onChange={enabled=>configure(enabled?{enabled}:{enabled,automatic:false})}/>
    </div>
    {(view.snapshot || full) && <div className="cy-desk-strip" aria-label="手边近况">
      {view.snapshot&&<DeskStatus value={view.snapshot}/>}
      <label>合上手记<Switch aria-label="合上手记" checked={!full} disabled={locked}
        onChange={closed=>closed?closeEverywhere():void refresh(true)}/></label>
    </div>}
    <LifeActivities view={view} full={full} locked={locked} disabled={disabled} configure={configure}
      open={activity=>{setTarget(activity);if(!full)void refresh(true)}}/>
    <p>她可以读点东西、试一试、改主意，也可以什么都不做。手记存在本机，开关即时生效。</p>
    <div className="cy-life__model">
      <div className="cy-life__bar cy-life__heading">
        <strong>独处模型</strong>
        <div role="group" aria-label="独处模型" className="cy-life__model-source">
          <button type="button" aria-pressed={policy.modelSelection==null} disabled={disabled}
            onClick={()=>{if(policy.modelSelection!=null)configure({modelSelection:null});}}>跟随默认聊天模型</button>
          <button type="button" aria-pressed={policy.modelSelection!=null} disabled={disabled}
            onClick={()=>{if(policy.modelSelection==null)configure({modelSelection:{}});}}>指定模型</button>
        </div>
      </div>
      {policy.modelSelection && <ProfileModelPicker value={policy.modelSelection} disabled={disabled}
        onChange={modelSelection=>configure({modelSelection})}/>}
      <p>{view.model ? <>手动和自动独处都会把相关版本和材料交给「{view.model}」，可能产生费用。</> :
        policy.modelSelection ? "选好可用的模型前，独处暂停，不会改用聊天模型。" : "请先配置默认聊天模型，或单独指定独处模型。"}
        独处和主动消息分别控制。</p>
    </div>
    <p>开启「私聊时回想原著经历」时，她也能带着后来做的东西重读往事。这些批注只在你问起同一段往事的新看法时才可能谈到。</p>
    {issue && <Alert type="warning" title={issue} closable onClose={()=>setIssue("")}/>}
    <div className="cy-life__status" role="status">
      <span>{busy?"正在独处":view.manualBlocked?stateLabel[view.manualBlocked]:blocked?stateLabel[blocked]:!policy.enabled?"未开启":!policy.automatic?stateLabel.automatic_off:"自动活动可用"}</span>
      <span>今日 {today} / {policy.dailyCalls} 次 · 手记 {view.workCount} 件</span>
      {view.last && <small>{dateLabel(view.last.at)} · {outcomeLabel[view.last.outcome]}</small>}
    </div>
    {(policy.enabled || busy) && <>
      <div className="cy-life__switches">
        <label>侧栏显示手边近况<Switch checked={sidebar} disabled={locked} onChange={v=>{setShowDesk(v);setSidebar(showDesk())}}/></label>
        <label>紧凑节奏<Switch checked={policy.pace==="compact"} disabled={disabled||locked} onChange={v=>configure({pace:v?"compact":"natural"})}/></label>
        <p>回看的最短观察跨度从 6 天、14 天缩短至 3 天、7 天。实际经历、次数和有效期不变。</p>
        <label>参考本地天气<Switch checked={!!policy.useWeather} disabled={disabled||locked} onChange={useWeather=>configure({useWeather})}/></label>
        <p>只用已开启的天气工具中本地城市的有效缓存。不会为独处额外查询。</p>
        <label>允许空闲时自动进行<Switch aria-label="允许空闲时自动进行" checked={policy.automatic}
          disabled={disabled || locked && !policy.automatic} onChange={automatic=>configure({automatic})}/></label>
        <p>程序运行并空闲至少 5 分钟时才尝试。锁屏、休眠和使用电池时暂停。关机期间不补写。</p>
        <label>从自主选择中积累偏好<Switch aria-label="从自主选择中积累偏好" checked={policy.learnFromChoices!==false}
          disabled={disabled || locked && policy.learnFromChoices===false} onChange={learnFromChoices=>configure({learnFromChoices})}/></label>
        <p>她会偶尔回看自己的创作。隔几天还在意的问题，可能影响她接着做哪一件。这两次活动各用一次现有额度。平日的选择也会影响翻阅和双稿取舍。关闭会清掉当前问题，暂停积累和使用偏好，保留原稿。</p>
        <label>用阅读中学到的接法试笔<Switch aria-label="阅读试笔" checked={policy.studyReading===true}
          disabled={disabled || locked && !policy.studyReading} onChange={studyReading=>requestConfirmation(
            {type:"configure",patch:{studyReading}},studyReading?
            "开启后，偶尔把内置贴吧公开帖、B站字幕或评论中已经学到的接话方式交给独处模型。只用整理过的观察，不带入原帖或私聊。试笔仅留在这里。":
            "关闭会清理这些单独的试笔，不影响其他作品或插件资料。")}/></label>
        <p>仅在插件开启表达学习且仍有对应资料时使用。试笔不主动发送，也不增加调用预算。</p>
        <label>允许带入开启后的小段私聊<Switch aria-label="带入开启后的私聊" checked={policy.includeConversations}
          disabled={disabled || locked && !policy.includeConversations} onChange={includeConversations=>{
            const action:DeskAction={type:"configure",patch:{includeConversations}};
            requestConfirmation(action,includeConversations?
              "开启后，从最近连续的本人私聊中选最多两轮交给独处模型。若你接过她作品的话题，可从同次私聊最近十轮里找出相邻两轮，另留一稿。相关手记可长期保留，只能在原会话谈起。旧话离开记忆窗口后只核验出处。撤回、改写出处或关闭此开关时会清理相关手记。排除工作、群聊和外部频道。":
              "关闭后会删除依赖私聊的手记与版本。原始对话和其余手记保留。");
          }}/></label>
        <p>默认只用独处时留下的内容、本地短篇和你亲手放进来的材料。私聊材料只在原会话关联。</p>
      </div>
      <TimingControls key={[policy.startHour,policy.endHour,policy.intervalMinutes,policy.dailyCalls].join("-")}
        policy={policy} pending={disabled} apply={configure}/>
    </>}
    <div className="cy-life__bar">
      {busy ? <Button danger disabled={pending==="stop"} onClick={()=>void change({type:"stop"})}>停止这次</Button> :
        policy.enabled && <Button type="primary" disabled={!manualReady} onClick={()=>void change({type:"step"})}>给她一点时间 · 1 次</Button>}
      {(policy.enabled || !!view.workCount || !!view.readingCount || view.hasGarden || view.hasPress) && <Button disabled={locked} onClick={()=>{
      if(full)closeEverywhere();
        else void refresh(true);
      }}>{full?"合上手记":"查看手记与材料"}</Button>}
      <Button type="text" onClick={()=>{setIssue("");void refresh();}}>刷新</Button>
      {(!!(view.workCount+view.readingCount) || view.hasGarden || view.hasPress) && <Button type="text" danger disabled={disabled}
        onClick={()=>requestConfirmation({type:"clear"},"删除所有手记、小刊、花圃、旧版本、添笔和阅读材料，停止自动活动。当天已使用的次数和原始聊天保留。")}>清空</Button>}
    </div>
    {full && <>
      <p>这里是设备主人的管理视图，包含她选择不在聊天里讲的版本。合上后不再显示正文。</p>
      <LifeNotebook view={view} change={change} disabled={disabled} enabled={policy.enabled} canInvite={manualReady} requestConfirmation={requestConfirmation}/>
    </>}
    <Modal title="独处时间" open={!!confirmation} okText="确认" cancelText="取消" onCancel={()=>setConfirmation(undefined)}
      onOk={()=>{if(confirmation)void change(confirmation.action,confirmation.revision);}}>
      {confirmation?.message}
    </Modal>
  </section>;
}
