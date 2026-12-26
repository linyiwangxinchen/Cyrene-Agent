import { expect, it } from "vitest";
import { retainWorkEvidence, verificationHistory } from "./check-history";
import type { WorkEvidence } from "./work-state-machine";

function check(id:string, commandHash:string, status:WorkEvidence["status"]):WorkEvidence {
  return {evidenceId:id,runId:"r",kind:"verification",occurredAt:1,criterionIds:[],summary:"",fingerprint:id,
    status,details:{verificationType:"test",commandHash}};
}
it("preserves an earlier failure through bounded storage and an unrelated green tail",()=>{
  const failed=check("1","all","failed");
  const tail=Array.from({length:300},(_,n)=>check("t"+n,"unit","passed"));
  const archived=retainWorkEvidence([failed,...tail]);
  expect(archived.rows).toHaveLength(256);
  expect(archived.incomplete).toBe(false);
  expect(verificationHistory(archived.rows,"r").result("test")).toBe("failed");
  expect(verificationHistory(retainWorkEvidence([...archived.rows,check("2","all","passed")]).rows,"r").result("test")).toBe("passed");
  const changed:WorkEvidence={...failed,kind:"file_change",status:"passed",details:undefined};
  expect(verificationHistory(retainWorkEvidence([failed,changed,...tail]).rows,"r").result("test")).toBe("stale");
  expect(retainWorkEvidence([failed,check("2","lint","passed"),tail[0]],2).incomplete).toBe(true);
});
