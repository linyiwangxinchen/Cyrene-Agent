import { inspectOnly, rememberConstraints } from "./work-intent";
import type { VerificationStep } from "../verification-runner";

export type WorkMode = "work" | "code";
export type WorkEffectScope = "read" | "workspace_write" | "shell" | "network" | "external_side_effect";
export type WorkCriterionKind = "file_exists" | "file_content" | "command_passes" | "tests_pass" | "build_passes" | "user_confirmed" | "custom";

export interface WorkDeliverable {
  id: string;
  description: string;
  path?: string;
  status: "pending" | "ready" | "missing" | "rejected";
  evidenceIds: string[];
}

export interface WorkSuccessCriterion {
  id: string;
  description: string;
  kind: WorkCriterionKind;
  fullSuite?: boolean;
  required: boolean;
  status: "pending" | "passed" | "failed" | "stale" | "not_run";
  evidenceIds: string[];
}

export interface WorkConstraint {
  id: string;
  text: string;
  source: "user" | "system" | "workspace";
  hard: boolean;
}

export interface WorkTaskContract {
  schemaVersion: 1;
  contractId: string;
  conversationId: string;
  runId: string;
  sessionId?: string;
  parentRunId?: string;
  inspectionOnly?: boolean;
  series?: {root:string;attempt:number;request?:string;previous?:import("./work-status").PublicWorkStatus};
  mode: WorkMode;
  goal: string;
  deliverables: WorkDeliverable[];
  successCriteria: WorkSuccessCriterion[];
  constraints: WorkConstraint[];
  /** Ordered references to committed user turns, never a source of permission. */
  adjustmentIds?: string[];
  workspace: {
    root?: string;
    worktreeId?: string;
    workspaceKind: "workspace" | "worktree" | "unknown";
  };
  authorization: {
    allowedEffects: WorkEffectScope[];
    approvalRequired: WorkEffectScope[];
  };
  verification: {
    required: VerificationStep[];
    optional: VerificationStep[];
  };
  budget: {
    maxWallMs?: number;
    maxRounds?: number;
    maxToolCalls?: number;
    maxModelRequests?: number;
  };
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateWorkContractInput {
  contractId: string;
  conversationId: string;
  runId: string;
  sessionId?: string;
  parentRunId?: string;
  mode: WorkMode;
  goal: string;
  deliverables?: WorkDeliverable[];
  successCriteria?: WorkSuccessCriterion[];
  constraints?: WorkConstraint[];
  workspace?: WorkTaskContract["workspace"];
  authorization?: Partial<WorkTaskContract["authorization"]>;
  verification?: Partial<WorkTaskContract["verification"]>;
  budget?: WorkTaskContract["budget"];
  now?: number;
}

/** A user requirement can add a gate. It never grants permission or supplies shell input. */
export function requestedChecks(goal:string): WorkSuccessCriterion[] {
  const checks=new Map<string,WorkSuccessCriterion>();
  for(const sentence of goal.split(/[。！？!?；;\n]/u)){
    if(/不(?:用|必|要|需|跑)|无需|别跑|禁止|跳过|如果|假如|为什么|解释|举例|能否|吗|是否|示例|只读|don't|do not|skip|example/iu.test(sentence))continue;
    for(const [kind,pattern,label] of [
      ["tests_pass",/测试|\btests?\b/iu,"测试"],["build_passes",/构建|\bbuild\b/iu,"构建"]
    ] as const){
      if(!pattern.test(sentence) || !/(?:必须|务必|确保|要求|运行|跑完|跑一遍|确认|执行|需要).{0,32}(?:通过|成功|全绿)|(?:测试|构建)(?:全部)?(?:通过|成功).{0,6}(?:才能|再交付|再提交|再发)|\b(?:must pass|ensure .{0,30}pass|pass before)\b/iu.test(sentence))continue;
      const full=kind==="tests_pass" && /(?:完整|全量|全套|全部|所有)(?:的)?测试|\b(?:full|all) tests?\b/iu.test(sentence);
      checks.set(kind,{id:"goal:"+kind,kind,description:(full?"全量":"")+label+"通过",required:true,status:"pending",evidenceIds:[],...(full?{fullSuite:true}:{})});
    }
  }
  return [...checks.values()];
}

export function createWorkContract(input: CreateWorkContractInput): WorkTaskContract {
  const now = input.now ?? Date.now();
  const goal = input.goal.trim();
  if (!goal) throw new Error("WORK_CONTRACT_EMPTY_GOAL");
  const criteria = input.successCriteria?.length ? input.successCriteria : [{
    id: "user-confirmed-delivery",
    description: "用户确认任务交付结果符合目标",
    kind: "user_confirmed" as const,
    required: true,
    status: "pending" as const,
    evidenceIds: [],
  },...requestedChecks(goal)];
  return {
    schemaVersion: 1,
    contractId: input.contractId,
    conversationId: input.conversationId,
    runId: input.runId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.parentRunId ? { parentRunId: input.parentRunId } : {}),
    mode: input.mode,
    goal,
    ...(inspectOnly(goal) ? { inspectionOnly:true } : {}),
    deliverables: structuredClone(input.deliverables ?? []),
    successCriteria: structuredClone(criteria),
    constraints: rememberConstraints(structuredClone(input.constraints ?? []), goal, "goal"),
    workspace: input.workspace ?? { workspaceKind: "unknown" },
    // 合同只增加约束。未指定时沿用宿主逐调用的实时权限检查，不再添加第二套审批。
    authorization: input.authorization ? {
      allowedEffects: [...(input.authorization.allowedEffects ?? ["read", "workspace_write", "shell"])],
      approvalRequired: [...(input.authorization.approvalRequired ?? ["network", "external_side_effect"])],
    } : {
      allowedEffects: ["read", "workspace_write", "shell", "network", "external_side_effect"],
      approvalRequired: [],
    },
    verification: {
      required: input.verification?.required ?? [],
      optional: input.verification?.optional ?? [],
    },
    budget: input.budget ?? {},
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export function validateWorkContract(value: unknown): value is WorkTaskContract {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const contract = value as Partial<WorkTaskContract>;
  return contract.schemaVersion === 1
    && typeof contract.contractId === "string"
    && typeof contract.conversationId === "string"
    && typeof contract.runId === "string"
    && (contract.mode === "work" || contract.mode === "code")
    && typeof contract.goal === "string" && contract.goal.trim().length > 0
    && Array.isArray(contract.deliverables)
    && Array.isArray(contract.successCriteria)
    && Array.isArray(contract.constraints)
    && typeof contract.revision === "number" && Number.isSafeInteger(contract.revision) && contract.revision > 0;
}

export function reviseWorkContract(contract: WorkTaskContract, patch: Partial<Pick<WorkTaskContract, "goal" | "deliverables" | "successCriteria" | "constraints" | "adjustmentIds" | "inspectionOnly" | "verification" | "budget">>, now = Date.now()): WorkTaskContract {
  const next = { ...contract, ...structuredClone(patch), revision: contract.revision + 1, updatedAt: now };
  if (!next.goal.trim()) throw new Error("WORK_CONTRACT_EMPTY_GOAL");
  return next;
}
