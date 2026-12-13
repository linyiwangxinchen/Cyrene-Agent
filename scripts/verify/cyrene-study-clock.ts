import type { ContinuityScenario } from "./cyrene-continuity-cases";

// A single clock for both sides of synthetic conversations and the reviewer.
// Never consult the host date/timezone. No room, user or provider metadata.
export const studyOrigin=Date.parse("2026-06-18T21:30:00+08:00");

export function sessionSchedule(scenario:ContinuityScenario) {
  const clock=scenario.turns.map((_,i)=>({minutes:i,start:0}));
  let last=0;
  for (const [index,minutes] of scenario.returns ?? []) {
    if(!Number.isSafeInteger(index) || index<=last || index>=clock.length ||
       !Number.isSafeInteger(minutes) || minutes<=clock[index-1].minutes || minutes>365*24*60) throw Error("INVALID_STUDY_RETURN");
    last=index;
    for (let n=index;n<clock.length;n++) clock[n]={minutes:minutes+n-index,start:index};
  }
  return clock;
}

export function studyTime(minutes:number) {
  const at=studyOrigin+minutes*60_000;
  const local=new Date(at+8*3_600_000);
  const date=local.toISOString().slice(0,16).replace("T"," ");
  return {at,date,weekday:"星期"+"日一二三四五六"[local.getUTCDay()]};
}
