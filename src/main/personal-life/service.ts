import {offerOrigins,privateAttachment} from "./origins";
import { present } from "./inquiry";
import { tasteOf } from "./taste";
import { randomUUID } from "node:crypto";
import type { LifeDeskCommand, LifeDeskResult, LifeDeskView, LifeInvitation, LifeOutcome, LifePolicy } from "../../shared/personal-life";
import type { ChatMessage } from "../orchestrator/vendors/types";
import { applyDecision, parseDecision, prepareActivity, prepareInvitation, type LifeEvidence } from "./activity";
import { editDesk } from "./commands";
import { environment, denied, forOwner, inspect, localClock, stillAllowed, trustedWork, type LifeRuntime } from "./policy";
import { LifeCapacityError, LifeStore, MAX_WORKS, MINUTE, type DeskData } from "./store";

export interface LifeHost {
  /** Optional cheap foreground gate. Keep the database off a busy renderer's critical path. */
  quietEnough?(): boolean;
  runtime(selection?: LifePolicy["modelSelection"]): LifeRuntime;
  evidence(data: DeskData, now: number): Promise<LifeEvidence>;
  lessons?():Promise<import("./activity").ReadingPractice[]>;
  soul(): string;
  /** Optional deterministic environment in isolated simulations. */
  binding?(): import("../../shared/little-press").Binding;
  tide?(): import("../../shared/tide-garden").Tide;
  generate(messages: ChatMessage[], signal: AbortSignal, epoch:string, selection?: LifePolicy["modelSelection"]): Promise<string>;
  /** This projection carries no draft, topic, quote, conversation or recipient. */
  changed?(event:{ at:number; revision:number; outcome:LifeOutcome }):void;
}

/** Local only. There is deliberately no delivery function here. */
export class PersonalLife {
  private timer?: ReturnType<typeof setInterval>;
  private starting=false;
  private generation=0;
  constructor(readonly store:LifeStore, private readonly host:LifeHost) {}

  start() {
    if (this.timer) return;
    this.timer=setInterval(()=>{ void this.tick().catch(()=>{}); },MINUTE);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
    this.timer=undefined;
    this.interrupt();
    this.store.forgetProjection();
  }
  interrupt() { this.generation++; this.store.cancel(); }

  private async access(data:DeskData, now:number):Promise<LifeEvidence> {
    if(!data.policy.includeConversations)return {valid:new Set(),current:()=>true};
    return this.host.evidence(data,now);
  }

  async view(open=false):Promise<LifeDeskView> {
    const status=this.store.status()??this.store.read();
    const runtime=this.host.runtime(status.policy.modelSelection);
    if(!open || denied(runtime))return inspect(status,runtime,false);
    let data=this.store.read();
    if(data.revision!==status.revision)return this.view(false);
    const authority=await this.access(data,runtime.now);
    if (!authority.current() || denied(this.host.runtime(data.policy.modelSelection)) || data.revision && !this.store.isCurrent(data.revision))
      return this.view(false);
    if(!authority.unknown && data.works.some(w=>!trustedWork(w,authority.valid))) {
      data=this.store.update(v=>{
        if (v.revision!==data.revision) return false;
        v.works=v.works.filter(w=>trustedWork(w,authority.valid));
        delete v.inFlight;
        return true;
      }) ?? this.store.read();
    }
    const tendencies=data.policy.learnFromChoices===false?[]:tasteOf(data.works,runtime.now).weights.map(w=>w.view);
    const inquiry=present(data,runtime.now)?.inquiry;
    return {...inspect(data,runtime,false), storage:this.store.status()?.storage, readings:data.readings,...(inquiry?{inquiry}:{}),...(tendencies.length?{tendencies}:{}),
      ...(data.press?{press:data.press}:{}),
      ...(data.garden?{garden:data.garden}:{}),
      works:data.works.filter(w=>(!w.room || !authority.unknown) && trustedWork(w,authority.valid)).sort((a,b)=>b.changedAt-a.changedAt).map(forOwner)};
  }

  readVolume(q:import("../../shared/personal-life").VolumeRequest){
    if(denied(this.host.runtime()))return null;
    return this.store.volume(q);
  }
  async command(command:LifeDeskCommand):Promise<LifeDeskResult> {
    let data=this.store.read();
    const runtime=this.host.runtime(data.policy.modelSelection);
    const reject=(error:LifeDeskResult["error"])=>({error,view:inspect(data,runtime,false)});
    if(!command || typeof command!=="object" || !Number.isSafeInteger(command.revision))return reject("invalid");
    if(command.revision!==data.revision)return reject("stale");
    const choosing=command.type==="configure" && Object.hasOwn(command.patch??{},"modelSelection");
    if(choosing && (this.starting || inspect(data,runtime,true).running))return reject("busy");
    if(command.type==="step"){
      if(!denied(runtime) && !command.invitation)data=this.store.arrange(data,runtime.timeZone);
      return this.run(data,runtime,true,command.invitation);
    }
    if ((command.type==="reply" || command.type==="add_reading") && (denied(runtime)||!data.policy.enabled))
      return reject(denied(runtime)??"disabled");
    if(command.type==="reply"){
      const evidence=await this.access(data,runtime.now);
      const target=data.works.find(w=>w.id===command.workId);
      if(!target || target.room && evidence.unknown || !evidence.current() || !trustedWork(target,evidence.valid) || denied(this.host.runtime(data.policy.modelSelection)))
        return reject("missing");
    }
    let error:LifeDeskResult["error"];
    let updated:DeskData|undefined;
    try{
      updated=this.store.update(row=>{
        if(row.revision!==command.revision)return false;
        error=editDesk(row,command,runtime.now);
        return !error;
      },{zone:runtime.timeZone,clear:command.type});
    }catch(cause){
      if(cause instanceof LifeCapacityError)return reject("capacity");
      throw cause;
    }
    if(!updated)return {error:error??"stale",view:await this.view()};
    this.interrupt();
    return {view:inspect(updated,choosing?this.host.runtime(updated.policy.modelSelection):runtime,false)};
  }

  /** One possible visit per tick. No elapsed-time loop or catch-up work on wake. */
  async tick():Promise<LifeDeskResult|undefined> {
    if(this.starting || this.host.quietEnough?.()===false)return;
    const state=this.store.status();
    if(!state?.policy.enabled || !state.policy.automatic)return;
    const runtime=this.host.runtime(state.policy.modelSelection),view=inspect(state,runtime,false);
    if(view.blocked && view.blocked!=="capacity")return {view,error:view.blocked};
    const current=this.store.read();
    if(current.revision!==state.revision || !current.policy.enabled || !current.policy.automatic)return;
    const data=this.store.arrange(current,runtime.timeZone);
    return this.run(data,runtime,false);
  }

  private async run(initial:DeskData, runtime:LifeRuntime, manual:boolean, invitation?:LifeInvitation):Promise<LifeDeskResult> {
    const before=inspect(initial,runtime,manual);
    if(before.blocked || this.starting)return {view:before,error:before.blocked??"busy"};
    const generation=this.generation, id=randomUUID(), ctl=new AbortController();
    this.starting=true;
    this.store.watch(ctl);
    const cancelled=()=>ctl.signal.aborted || generation!==this.generation;
    const timeout=setTimeout(()=>ctl.abort(),100_000);
    timeout.unref?.();
    let lease:number|undefined;
    let outcome:LifeOutcome="interrupted";
    try {
      const access=await this.access(initial,runtime.now);
      const fresh=this.host.runtime(initial.policy.modelSelection);
      if(cancelled() || !access.current() || !stillAllowed(fresh,runtime,initial.policy,manual)) {
        return {error:"stale",view:await this.view()};
      }
      const lessons=initial.policy.studyReading && !invitation && initial.steps%5===3?
        await this.host.lessons?.().catch(()=>[]):undefined;
      const lesson=lessons?.length?lessons[(initial.offset+Math.floor(initial.steps/5))%lessons.length]:undefined;
      const options={...runtime,at:runtime.now,soul:this.host.soul(),lesson,manual};
      const pool={...initial,works:initial.works.filter(w=>!w.editions.some(privateAttachment))};
      const plan=invitation===undefined?prepareActivity(pool,access,options):prepareInvitation(pool,access,options,invitation);
      if(plan && !manual && !invitation)offerOrigins(initial,plan);
      if(!plan)return {error:"missing",view:await this.view()};
      // A new book or a reply to a shared original always needs a new slot. Never
      // pay to obtain an edit that cannot be saved, or recycle somebody else's page.
      if(initial.works.length>=MAX_WORKS && !plan.reflection && !plan.perspective && !plan.garden && !plan.press && (!plan.works.length || plan.echo))
        return {error:"capacity",view:await this.view()};
      if(Buffer.byteLength(JSON.stringify(initial))>16*1024*1024-65536)return {error:"capacity",view:before};
      const env=environment(fresh,initial.policy);
      const context=[env.day,env.weekday,env.solarTerm??env.season,env.period,env.weather].filter(Boolean).join(" · ");
      const system=plan.messages.find(m=>m.role==="system");
      if(system && typeof system.content==="string")system.content+="\n当地时令（仅供选材，不代表亲身经历，也不决定结果） "+context;
      if(system && typeof system.content==="string" && access.correction && (plan.room || plan.reflection))
        system.content+=access.correction.kind==="wording"?"\n最近有一处表达得到过更正。留意措辞是否妥当，不转述更正。":
          "\n近期有细节得到过更正。区分已核实的事与自己的猜测，不复述旧说法。";
      const reserved=this.store.update(row=>{
        if (row.revision!==initial.revision || inspect(row,fresh,manual).blocked)return false;
        const {day}=localClock(fresh);
        row.attempts=row.attempts.filter(t=>t.day===day || fresh.now-t.at<2*86_400_000).slice(-95);
        row.attempts.push({at:fresh.now,day});
        if(row.inquiry && fresh.now-row.inquiry.at>=45*86_400_000)delete row.inquiry;
        row.inFlight={at:fresh.now,id};
        row.steps++;
        if(!access.unknown) row.works=row.works.filter(w=>trustedWork(w,access.valid));
        return true;
      });
      if (!reserved)return {error:"stale",view:await this.view()};
      lease=reserved.revision;
      // Reserve one call before dispatch. Cancellation or process death never refunds a possibly billed request.
      const response=await Promise.race([
        this.host.generate(plan.messages,ctl.signal,runtime.epoch,reserved.policy.modelSelection),
        new Promise<never>((_,reject)=>ctl.signal.addEventListener("abort",()=>reject(new Error("CANCELLED")),{once:true})),
      ]);
      if(cancelled())throw new Error("CANCELLED");
      const decision=parseDecision(response,plan);
      const check=plan.room?await this.access(reserved,this.host.runtime(reserved.policy.modelSelection).now):access;
      const lessonCurrent=!plan.lesson || (await this.host.lessons?.().catch(()=>[]))?.some(l=>l.key===plan.lesson?.key);
      const now=this.host.runtime(reserved.policy.modelSelection);
      const permitted=!!lessonCurrent && !cancelled() && stillAllowed(now,runtime,reserved.policy,manual) && access.current() && check.current()
        && (!plan.room || !check.unknown && plan.sources.every(ref=>ref.startsWith("note:") || check.valid.has(ref))
          && plan.works.every(w=>trustedWork(w,check.valid)));
      const saved=this.store.update(row=>{
        if(row.revision!==lease || row.inFlight?.id!==id)return false;
        if(permitted){
          outcome=decision?applyDecision(row,plan,decision,now.now,this.host.tide,this.host.binding):"invalid";
          // A malformed answer should not consume every future visit with the same material.
            // Close an unreadable reflection without inventing an opinion or
            // spending a writing slot. The attempt still reports "invalid".
            if (!decision && plan.press && plan.press.kind!=="write") {
              applyDecision(row,plan,{kind:"rest"},now.now);
            }
          if(plan.garden?.plan.kind==="reflect" && !decision && row.garden)row.garden.passedAt=now.now;
          if(plan.reflection && !decision){
            row.ponderedAt=now.now;
            if(plan.reflection.distill)delete row.inquiry;
          }
        }
        if(plan.room && !check.unknown && check.current())row.works=row.works.filter(w=>trustedWork(w,check.valid));
        row.last={at:now.now,outcome};
        delete row.inFlight;
        return true;
      },{zone:runtime.timeZone});
      if(!saved)outcome="interrupted";
      else if(saved.last && (saved.last.outcome==="saved" || saved.last.outcome==="rest" || saved.last.outcome==="look")){
        try { this.host.changed?.({...saved.last,revision:saved.revision}); } catch { /* the desk is authoritative */ }
      }
    } catch (cause) {
      outcome=cause instanceof LifeCapacityError?"capacity":cancelled()?"interrupted":"failed";
      if(lease!==undefined){
        try {
          this.store.update(row=>{
            if(row.inFlight?.id!==id || row.revision!==lease)return false;
            delete row.inFlight;
            if(outcome==="capacity")row.policy.automatic=false;
            row.last={at:this.host.runtime(row.policy.modelSelection).now,outcome};
            return true;
          });
        } catch { /* A failed write leaves a bounded lease, never a phantom edition. */ }
      }
    } finally {
      clearTimeout(timeout);
      ctl.abort();
      this.store.release(ctl);
      this.starting=false;
    }
    return {view:await this.view(),outcome,...(outcome==="capacity"?{error:"capacity" as const}:{})};
  }
}
