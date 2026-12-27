import type { LifeBlocked, LifeDeskView, LifePolicy, LifeWork } from "../../shared/personal-life";
import { ATTEMPT_TTL, MINUTE, type DeskData, type StoredWork } from "./store";
import { terms, termSeconds } from "./season-table";
import { deskCounts, statusOf, type DeskStatus } from "./projection";

export interface LifeRuntime {
  now: number;
  timeZone: string;
  privacy: boolean;
  storyRecall?: boolean;
  memory: boolean;
  busy: boolean;
  idleMs: number;
  locked: boolean;
  battery: boolean;
  model?: string;
  /** Not persisted or sent. Changes when the model profile or memory settings change. */
  epoch: string;
  weather?:string;
  energy?: number;
  curiosity?: number;
  company?: string;
}
export function localClock(runtime: Pick<LifeRuntime,"timeZone"|"now">) {
  const parts=new Intl.DateTimeFormat("en-GB",{timeZone:runtime.timeZone,year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",hourCycle:"h23"}).formatToParts(runtime.now);
  const at=(key:string)=>parts.find(p=>p.type===key)!.value;
  return { day:[at("year"),at("month"),at("day")].join("-"), hour:Number(at("hour")) };
}
export function environment(runtime:LifeRuntime,policy:LifePolicy) {
  const {day,hour}=localClock(runtime);
  const month=Number(day.slice(5,7));
  let i=termSeconds.length-1;
  while(i>=0 && termSeconds[i]*1000>runtime.now)i--;
  const solarTerm=i>=0 && Number(day.slice(0,4))<=2050?terms[i%24]:undefined;
  const weekday=new Intl.DateTimeFormat("zh-CN",{timeZone:runtime.timeZone,weekday:"long"}).format(runtime.now);
  const period=hour<5?"夜间":hour<9?"清晨":hour<12?"上午":hour<14?"午间":hour<18?"下午":hour<22?"晚间":"夜间";
  const season=["冬季","春季","夏季","秋季"][Math.floor(month%12/3)];
  const weather=policy.useWeather?runtime.weather:undefined;
  return {day,weekday,period,season,solarTerm,weather};
}
export function awake(policy: LifePolicy, hour: number) {
  const {startHour:a,endHour:b}=policy;
  return a===b || (a<b ? hour>=a && hour<b : hour>=a || hour<b);
}
export function denied(input:LifeRuntime): LifeBlocked|undefined {
  if(!input.memory)return "memory";
  if(!input.privacy)return "privacy";
  if(input.locked)return "locked";
}
export function inspect(data:DeskData|DeskStatus, runtime: LifeRuntime, manual: boolean): LifeDeskView {
  const { now }=runtime, {policy}=data;
  const {day,hour}=localClock(runtime);
  const today=data.attempts.filter(item=>item.day===day).length;
  const last=data.attempts.at(-1)?.at;
  const until=last===undefined ? undefined : last+policy.intervalMinutes*MINUTE;
  const running=!!data.inFlight && now-data.inFlight.at<ATTEMPT_TTL;
  const full=("works" in data?statusOf(data):data).full;
  const manualBlocked:LifeBlocked|undefined=denied(runtime) ?? (!policy.enabled?"disabled":!runtime.model?"no_model":running || runtime.busy?"busy":
    full?"capacity":today>=policy.dailyCalls?"budget":last!==undefined && now<last?"waiting":undefined);
  const blocked:LifeBlocked|undefined=manualBlocked ?? (manual?undefined:!policy.automatic?"automatic_off":
    runtime.battery?"battery":!awake(policy,hour)?"quiet":
    runtime.idleMs<5*MINUTE || !!until && now<until?"waiting":undefined);
  const {period,season,solarTerm,weather}=environment(runtime,policy);
  const snapshot=policy.enabled && !denied(runtime)?{revision:data.revision,period,season,solarTerm,weather,
    ...("works" in data?deskCounts(data):data.counts)}:undefined;
  return { snapshot, ...("storage" in data?{storage:data.storage}:{}), revision:data.revision, policy:{...policy}, model:runtime.model, today, running, blocked,manualBlocked,
    storyRecall:runtime.storyRecall===true,
    workCount:"works" in data?data.works.length:data.workCount,
    ...(("works" in data?data.press:data.hasPress)?{hasPress:true}:{}),
    ...(("works" in data?data.garden:data.hasGarden)?{hasGarden:true}:{}),
    readingCount:"readings" in data?data.readings.length:data.readingCount,
    last:data.inFlight && !running?{at:data.inFlight.at,outcome:"interrupted"}:data.last,
    ...(until && until>now?{waitingUntil:until}:{}) };
}

export function stillAllowed(runtime:LifeRuntime, previous:LifeRuntime, policy:LifePolicy, manual:boolean) {
  return !denied(runtime) && !runtime.busy && runtime.model===previous.model &&
    runtime.epoch===previous.epoch && runtime.storyRecall===previous.storyRecall &&
    runtime.timeZone===previous.timeZone && runtime.now>=previous.now &&
    runtime.now-previous.now<ATTEMPT_TTL && policy.enabled &&
    (manual || policy.automatic && runtime.idleMs>=5*MINUTE && !runtime.battery && awake(policy,localClock(runtime).hour));
}

export function trustedWork(work:Pick<StoredWork,"room"|"sources">, valid:ReadonlySet<string>) {
  return !work.room || work.sources.every(id=>id.startsWith("note:") || valid.has(id));
}

export function forOwner({ id,title,state,createdAt,changedAt,origin,editions,withdrawn,rereading,glance,responseTo }:StoredWork):LifeWork {
  return { id,title,state,createdAt,changedAt,origin,editions,withdrawn,rereading,glance,responseTo };
}
