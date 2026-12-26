import { createWorkContract, requestedChecks, type WorkTaskContract } from "./work-contract";
import type { HarnessRunMetadata } from "./run-store";
import { publicWorkStatus } from "./work-status";
import { inspectOnly, rememberConstraints } from "./work-intent";

/** A follow-up selects the immediately preceding task in the same conversation.
 * No semantic search through unrelated projects, grants or tool transcripts. */
export function asksToContinue(text:string){
  return /^(?:那就|那|请|再|好[，, ]*)?(?:继续(?:改|看|只|上次|之前|刚才|这个|上一个|修|完成|处理|检查|验证|核对|跑|做|执行|昨天|把|任务|工作|吧|[，。！\s]|$)|接着(?:做|修|上次|昨天|跑|处理)|重跑(?:失败|未通过|检查|测试)|从上次接着|前の作業を続け|resume\b|continue\b|retry\b)/iu.test(text.trim())
    && !/换个|新任务|另一件|不要继续|别继续|新项目/u.test(text);
}

export function continueWork(fresh:WorkTaskContract, previous?:HarnessRunMetadata){
  const prior=previous?.workContract;
  if(!prior || !previous || previous.runId!==prior.runId || previous.conversationId!==fresh.conversationId ||
    prior.conversationId!==fresh.conversationId || previous.status==="running" || prior.mode!==fresh.mode ||
    prior.runId===fresh.runId || !asksToContinue(fresh.goal) || prior.workspace.root!==fresh.workspace.root ||
    prior.workspace.worktreeId!==fresh.workspace.worktreeId || !prior.series || !fresh.series)return fresh;
  const priorChecks=prior.successCriteria.filter(c=>c.id.startsWith("goal:"));
  const required=new Map([...priorChecks,...requestedChecks(fresh.goal)].map(c=>[c.kind,c]));
  for(const item of priorChecks)if(item.fullSuite)required.set(item.kind,item);
  const checks=[...required.values()].map(c=>({...c,status:"pending" as const,evidenceIds:[]}));
  const series={root:prior.series.root,attempt:prior.series.attempt+1,
    previous:publicWorkStatus(previous),request:fresh.goal.slice(0,1200)};
  return {...fresh,goal:prior.goal,parentRunId:prior.runId,series,
    inspectionOnly:inspectOnly(fresh.goal,prior.inspectionOnly),
    constraints:rememberConstraints(prior.constraints.filter(c=>c.source==="user" && !c.hard),fresh.goal,fresh.runId),
    successCriteria:[...fresh.successCriteria.filter(c=>!c.id.startsWith("goal:")),...checks]};
}

export function startWork(input:Parameters<typeof createWorkContract>[0],binding?:{workspaceRoot:string;boundAt:number}|null){
  const contract=createWorkContract({...input,workspace:binding?{workspaceKind:"workspace",root:binding.workspaceRoot,worktreeId:String(binding.boundAt)}:input.workspace});
  contract.series={root:input.runId,attempt:1};
  return contract;
}

export function continuationContext(contract?:WorkTaskContract){
  if(!contract)return "";
  const checks=contract.successCriteria.filter(item=>item.required && item.kind!=="user_confirmed").map(c=>c.description);
  const series=contract.series;
  if(!contract.parentRunId && !checks.length && !contract.inspectionOnly)return "";
  return [
    "以下是同一任务的工作记录。只依当前有效权限和最新要求行动。此前的检查只适用于当时的版本。未知结果先查证，不自动重做外部操作。",
    JSON.stringify({原目标:contract.goal.slice(0,2200),本轮:series?.attempt,本轮只读:contract.inspectionOnly||undefined,上次情况:series?.previous,
      用户约束:contract.constraints.filter(c=>c.source==="user").map(c=>c.text).slice(-8),本轮要核对:checks}),
  ].join("\n");
}
