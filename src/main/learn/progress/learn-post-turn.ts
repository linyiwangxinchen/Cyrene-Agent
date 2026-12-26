/**
 * LearnPostTurnHook — 每轮回复后静默更新学习进度。
 *
 * 接入点：agui-bridge.ts 的 onAgentRunFinished 后。
 *
 * 策略：
 * - 非阻塞异步执行
 * - 调用主模型提取进度增量
 * - 应用到 progress.md
 * - 失败仅 log warn，永不抛出异常上浮
 */

import { createHash } from "node:crypto";
import path from "node:path";
import type { LearnProgress } from "./learn-progress-types";
import { extractProgress } from "./learn-progress-extractor";
import { loadProgress, applyUpdate, saveProgress, ensureProgressFile } from "./learn-progress-service";
import { ObsidianWorkspaceService } from "../obsidian/obsidian-workspace-service";
import type { ChatVendorAdapter } from "../../orchestrator/vendors/types";
import type { VendorConfig } from "../../orchestrator/vendors/types";
import type { QuizAnswerResult } from "../../../shared/pop-quiz";

export interface LearnPostTurnDeps {
  workspaceRoot: string;
  runId?: string;
  adapter: ChatVendorAdapter;
  cfg: VendorConfig;
  systemPrompt: string;
  userMessage: string;
  assistantMessage: string;
  /** 本轮 pop_quiz 抽查的实测作答（已本地判分）；跳过的抽查不进来。 */
  quizEvidence?: QuizAnswerResult[];
}

/**
 * 在有实质性教学内容的轮次后，异步静默更新学习进度。
 */
export async function runLearnPostTurnHook(deps: LearnPostTurnDeps): Promise<void> {
  // 独立实例固定来源 Vault；异步提取完成后不再读取全局绑定。
  const workspace = new ObsidianWorkspaceService();
  workspace.configure({ enabled: true, vaultPath: deps.workspaceRoot });
  // 检查 Vault 是否可用
  if (!workspace.isReady()) {
    console.warn("[LearnProgress] Vault 未配置或不可用，跳过进度更新");
    return;
  }

  if (!deps.quizEvidence?.length && deps.assistantMessage.length < 50) return;
  const changed=await commitProgress(deps.workspaceRoot,workspace,state=>{
    if(!deps.quizEvidence?.length)return state;
    const attempts=[...(state.attempts??[])];
    let changed=false;
    for(const [index,item] of deps.quizEvidence.entries()){
      const topic=item.learningObjective.trim().replace(/[\r\n]+/gu," ").slice(0,150) || "抽查";
      if(Object.hasOwn(Object.prototype,topic))continue;
      const id=createHash("sha256").update(JSON.stringify([deps.runId??deps.userMessage,index,item.questionId,topic])).digest("hex");
      if(attempts.some(a=>a.id===id))continue;
      attempts.push({id,topic,grade:item.grading});
      const wrong=item.grading==="incorrect", pending=item.grading==="pending_model";
      const issue="抽查答错，换一道题复习"+topic;
      state=applyUpdate(state,{topic,hasMeaningfulChange:true,masteryDelta:pending?0:wrong?-10:5,
        status:wrong?"reviewing":undefined,
        unresolvedQuestionsAdded:pending?["待讲评："+topic]:wrong?[issue]:[],
        unresolvedQuestionsResolved:!wrong&&!pending?[issue]:[]});
      changed=true;
    }
    return changed?{...state,attempts:attempts.slice(-512)}:undefined;
  },!!deps.quizEvidence?.length);
  if(!changed)return;

  // 提取进度增量（不阻塞主流程）
  scheduleAsync(() =>
    updateProgressAsync(deps, workspace).catch((err) =>
      console.warn("[LearnProgress] 进度更新失败：", err),
    ),
  );
}

async function updateProgressAsync(deps: LearnPostTurnDeps, workspace: ObsidianWorkspaceService): Promise<void> {
  // 1. 主模型提取（quizEvidence 为本轮抽查实测作答，作为客观事实优先采信）
  const update = await extractProgress({
    adapter: deps.adapter,
    cfg: deps.cfg,
    systemPrompt: deps.systemPrompt,
    userMessage: deps.userMessage,
    assistantMessage: deps.assistantMessage,
    quizEvidence: deps.quizEvidence,
  });

  if (!update || !update.hasMeaningfulChange) return;

  // A late model reply can suggest another exercise. It cannot re-grade or erase a local result.
  await commitProgress(deps.workspaceRoot,workspace,progress=>{
    if(!deps.quizEvidence?.length)return applyUpdate(progress,update);
    if(!update.nextStep || progress.currentTopic!==deps.quizEvidence.at(-1)?.learningObjective)return;
    return {...progress,nextStep:update.nextStep};
  });
}

const pendingWrites=new Map<string,Promise<unknown>>();
async function commitProgress(root:string,workspace:ObsidianWorkspaceService,
  reduce:(state:LearnProgress)=>LearnProgress|undefined, save=true) {
  const key=path.resolve(root);
  const task=Promise.resolve(pendingWrites.get(key)).catch(()=>{}).then(async()=>{
    await ensureProgressFile(workspace);
    if(!save)return true;
    for(let n=0;n<3;n++){
      const original=await loadProgress(workspace);
      if(!original.sourceHash)continue;
      const next=reduce(original);
      if(!next)return false;
      if(await saveProgress(next,workspace))return true;
    }
    throw Error("PROGRESS_WRITE_CONFLICT");
  });
  pendingWrites.set(key,task);
  try{return await task;}catch{console.warn("[LearnProgress] 未能保存学习进度");return false;}
  finally{if(pendingWrites.get(key)===task)pendingWrites.delete(key);}
}

/**
 * 延迟执行异步任务，不阻塞当前调用栈。
 */
function scheduleAsync(fn: () => Promise<void>): void {
  setImmediate(() => {
    fn().catch((err) => console.warn("[LearnProgress] 异步任务失败：", err));
  });
}
