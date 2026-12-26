import {it,expect} from "vitest";
import {continueWork,startWork,continuationContext} from "./work-series";
import {WorkStateMachine,createWorkPhaseState} from "./work-state-machine";
import {fullTestCommand} from "./work-receipts";
import {publicWorkStatus} from "./work-status";
const make=(goal:string,runId:string,boundAt=1)=>startWork({conversationId:"c",runId,mode:"code",goal,contractId:runId},{workspaceRoot:"a",boundAt});
it("keeps intent across attempts while never carrying over technical proof or grants",()=>{
 const first=make("修好，运行全量测试并通过。禁止上传。","r");
 const record={schemaVersion:2 as const,conversationId:"c",runId:"r",workContract:first,status:"completed" as const,
   workPhase:createWorkPhaseState(),createdAt:1,updatedAt:2};
 const next=continueWork(make("继续核对未通过的检查","r2"),JSON.parse(JSON.stringify(record)));
 expect(next.series).toMatchObject({root:"r",attempt:2});
 expect(continuationContext(next)).toContain("禁止上传").toContain("全量测试");
 expect(new WorkStateMachine(next).canConfirmDelivery()).toBe(false);
 for(const fresh of [make("换个新任务","r2"),make("继续做","r2",2),{...make("继续做","r2"),conversationId:"d"}])
   expect(continueWork(fresh,record)).toBe(fresh);
});
it("doesn't certify a full suite from a limited command or a prior revision",()=>{
 const c=make("运行完整测试并确认通过","r");
 const m=new WorkStateMachine(c);
 const record=(id:string,cmd:string)=>m.recordEvidence({runId:"r",evidenceId:id,status:"passed",fingerprint:id,kind:"verification",occurredAt:2,
   criterionIds:[],summary:"",details:{verificationType:"test",commandHash:id,fullSuite:fullTestCommand(cmd)}});
 record("a","pnpm test -- one");expect(m.canConfirmDelivery()).toBe(false);
 record("b","pnpm test");expect(m.canConfirmDelivery()).toBe(true);
 m.recordEvidence({runId:"r",evidenceId:"c",kind:"file_change",status:"passed",fingerprint:"c",criterionIds:[],summary:"",occurredAt:4});
 expect(m.canConfirmDelivery()).toBe(false);
 expect(publicWorkStatus({conversationId:"c",schemaVersion:2,runId:"r",status:"completed",createdAt:1,updatedAt:2,workContract:m.getContract(),workPhase:m.getState(),workEvidence:m.listEvidence()})).toMatchObject({outstanding:["full_test"]});
});

it("keeps an inspection-only interruption through a restart without issuing a new grant",()=>{
 const old=make("修复设置页","r");
 const machine=new WorkStateMachine(old,{...createWorkPhaseState(),phase:"executing"});
 const changed=machine.acceptUserChange("s","先只看问题，明天再改。");
 expect(machine.checkDispatch({toolName:"write_file",effect:"workspace_write"}).allowed).toBe(false);
 expect(machine.checkDispatch({toolName:"read_file",effect:"read"}).allowed).toBe(true);
 const record={schemaVersion:2 as const,conversationId:"c",runId:"r",workContract:changed,status:"completed" as const,
   workPhase:createWorkPhaseState(),createdAt:1,updatedAt:2};
 expect(continueWork(make("继续","r2"),record).inspectionOnly).toBe(true);
 expect(continueWork(make("继续修改设置页","r2"),record).inspectionOnly).toBe(false);
 expect(publicWorkStatus(record)?.inspectionOnly).toBe(true);
 expect(make("先只看问题，然后修复","r3").inspectionOnly).toBeFalsy();
});
