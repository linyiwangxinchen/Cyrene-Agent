/**
 * Transcript canonical model materialization and UI projection.
 *
 * This module is deliberately pure: it does not read or write the transcript
 * store.  The model path only uses canonical payloads; presentation patches
 * are consumed by the UI projection path and never leak into model context.
 */

import {
  parseToolCallArgs,
  toolCallFingerprint,
  type TodoItem,
  type UncertainEffect,
} from "./harness/types";
import type { HarnessRunSession } from "./harness/run-store";
import type { ChatMessage as UiChatMessage } from "../../shared/chat-types";
import type {
  TranscriptEntry,
  TranscriptPresentationPatch,
  TranscriptCompactionImageReference,
  TranscriptCompactionRecoveryState,
} from "./conversation-transcript-types";
import type { ChatMessage, ChatMessageContent, ToolCall } from "./vendors/types";
import { isStandaloneUpload, sameUploadBatch } from "./vendors/image-references";

export interface CompactionRecoveryFallback {
  checkpointId: string;
  state: TranscriptCompactionRecoveryState;
}

function checkpointRecoveryState(checkpoint: CompactionEntry, fallback?: CompactionRecoveryFallback): TranscriptCompactionRecoveryState | undefined {
  if (fallback?.checkpointId === checkpoint.id) return fallback.state;
  const state = checkpoint.payload.recoveryState;
  if (!state || state.taskStateScope === "compacted_prefix") return state;
  // Older checkpoints may have copied notes from their retained suffix. Only
  // the store-backed audit recovery can safely identify that prefix's notes.
  return { uncertainEffects: state.uncertainEffects };
}

export interface TranscriptRunReader {
  refresh?(): Promise<void>;
  get(runId: string): HarnessRunSession | null;
  listInterruptedRuns?(conversationId?: string): HarnessRunSession[];
}

export interface MaterializedTranscript {
  messages: ChatMessage[];
  uncertainEffects: UncertainEffect[];
  todoItems?: TodoItem[];
  continuity?: import("./harness/task-continuity").TaskContinuity;
  todoItemsSource?: "transcript" | "legacy_run_store" | "legacy_presentation";
  throughSeq: number;
  /** A channel recipient can see this projection only. Never reload a shared checkpoint. */
  recipientIsolated?: true;
  /** Bound to this request by the channel dispatcher. Never derived from prompt text. */
  channelImageScope?: string;
}

/** Canonical messages plus the active transcript row that produced each one. */
export interface MaterializedTranscriptWithSources extends MaterializedTranscript {
  sourceSeqs: number[];
}

export interface ConversationProjectionNodeState {
  kind: "user" | "assistant" | "compaction";
  entryId: string;
  messageId: string;
  turnId?: string;
  revision?: number;
}

export interface ConversationProjectionPatchState {
  messageId: string;
  patchRevision: number;
  patch: TranscriptPresentationPatch;
}

export interface ConversationProjectionState {
  nodes: ConversationProjectionNodeState[];
  patches?: ConversationProjectionPatchState[];
}

export interface ConversationProjection {
  throughSeq: number;
  messages: UiChatMessage[];
  /** JSON-safe reducer state needed for incremental branch mutations. */
  state?: ConversationProjectionState;
}

type UserEntry = Extract<TranscriptEntry, { kind: "user" }>;
type AssistantEntry = Extract<TranscriptEntry, { kind: "assistant" }>;
type RewindEntry = Extract<TranscriptEntry, { kind: "turn_rewind" }>;
type CompactionEntry = Extract<TranscriptEntry, { kind: "compaction_checkpoint" }>;

type ActiveNode =
  | { kind: "background_event"; entry: Extract<TranscriptEntry, { kind: "background_event" }> }
  | { kind: "user"; entry: UserEntry | RewindEntry; text: string }
  | {
      kind: "assistant";
      entry: AssistantEntry;
      toolResults: Map<string, ChatMessage>;
      toolResultOutcomes: Map<string, "success" | "failure" | "unknown" | "not_executed">;
      toolResultSeqs: Map<string, number>;
      toolStarts: Map<string, Extract<TranscriptEntry, { kind: "tool_started" }>>;
    }
  | { kind: "compaction"; entry: CompactionEntry };

interface ActiveTranscript {
  nodes: ActiveNode[];
  throughSeq: number;
}

interface CanonicalUiMessage {
  message: UiChatMessage;
  /** Canonical entry ids and assistant turn ids that address this message. */
  aliases: Set<string>;
}

function findActiveUserIndex(nodes: ActiveNode[], turnId: string): number {
  let best = -1;
  let bestRevision = -Infinity;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.kind !== "user" || node.entry.turnId !== turnId) continue;
    const revision = node.entry.revision ?? 0;
    if (revision > bestRevision) {
      best = index;
      bestRevision = revision;
    }
  }
  return best;
}

/** Build the active canonical branch before either reducer materializes it. */
function reduceActiveTranscript(entries: TranscriptEntry[]): ActiveTranscript {
  const nodes: ActiveNode[] = [];
  let throughSeq = 0;

  for (const entry of entries) {
    throughSeq = Math.max(throughSeq, entry.seq);
    switch (entry.kind) {
      case "background_event":
        nodes.push({ kind: "background_event", entry });
        break;
      case "background_event_retired": {
        // 原始结果保留在审计轨迹；退休后不再参与模型上下文或压缩。
        const index = nodes.findIndex(node => node.kind === "background_event" && node.entry.payload.jobId === entry.payload.jobId);
        if (index >= 0) nodes.splice(index, 1);
        break;
      }
      case "user":
        nodes.push({ kind: "user", entry, text: entry.payload.text });
        break;
      case "assistant":
        nodes.push({
          kind: "assistant",
          entry,
          toolResults: new Map(),
          toolResultOutcomes: new Map(),
          toolResultSeqs: new Map(),
          toolStarts: new Map(),
        });
        break;
      case "tool_result": {
        const node = nodes.find(
          (item) => item.kind === "assistant" && item.entry.id === entry.payload.assistantEntryId,
        );
        if (node?.kind === "assistant" && !node.toolResults.has(entry.payload.toolCallId)) {
          node.toolResults.set(entry.payload.toolCallId, entry.payload.message);
          node.toolResultOutcomes.set(entry.payload.toolCallId, entry.payload.outcome);
          node.toolResultSeqs.set(entry.payload.toolCallId, entry.seq);
        }
        break;
      }
      case "tool_started": {
        const node = nodes.find(
          (item) => item.kind === "assistant" && item.entry.id === entry.payload.assistantEntryId,
        );
        if (node?.kind === "assistant" && !node.toolStarts.has(entry.payload.toolCallId)) {
          node.toolStarts.set(entry.payload.toolCallId, entry);
        }
        break;
      }
      case "turn_rewind": {
        const anchorIndex = findActiveUserIndex(nodes, entry.payload.anchorUserTurnId);
        if (entry.payload.disposition === "keep_user") {
          if (anchorIndex >= 0) nodes.length = anchorIndex + 1;
        } else {
          if (anchorIndex >= 0) nodes.length = anchorIndex;
          nodes.push({
            kind: "user",
            entry,
            text: entry.payload.replacementUser?.text ?? "",
          });
        }
        break;
      }
      case "turn_tombstone": {
        const targetIndex = findActiveUserIndex(nodes, entry.payload.targetUserTurnId);
        if (targetIndex >= 0) nodes.length = targetIndex;
        break;
      }
      case "compaction_checkpoint": {
        // UI 投影专用节点：在「已被压缩覆盖的前缀」之后落一个分隔标记。
        // 模型上下文路径（materializeNodes）会跳过它；rewind / 墓碑截断
        // 分支时该节点随覆盖前缀一起消失，天然等价于检查点失效判定。
        nodes.push({ kind: "compaction", entry });
        break;
      }
      default:
        // Presentation, receipts, interruption and backfill do not
        // themselves alter the active canonical node sequence.
        break;
    }
  }

  return { nodes, throughSeq };
}

/** 审计全量轨迹保留归档来源，用活动分支判断来源运行是否已被回退移除。 */
export function isTranscriptRunSuperseded(entries: TranscriptEntry[], runId: string, sourceToolCallId?: string): boolean {
  if (sourceToolCallId) {
    return !reduceActiveTranscript(entries).nodes.some(node => node.kind === "assistant" && node.entry.runId === runId
      && node.entry.payload.toolCalls?.some(call => call.id === sourceToolCallId));
  }
  if (!entries.some(entry => entry.kind === "assistant" && entry.runId === runId)) return false;
  return !reduceActiveTranscript(entries).nodes.some(node => node.kind === "assistant" && node.entry.runId === runId);
}

function syntheticToolMessage(call: ToolCall, outcome: "unknown" | "not_executed"): ChatMessage {
  return {
    role: "tool",
    toolCallId: call.id,
    name: call.name,
    content: JSON.stringify({
      outcome,
      tool: call.name,
      message: outcome === "unknown"
        ? "该工具已启动但结果未知（中断或轨迹写入失败）；不得自动重放，先查证或询问用户。"
        : "该工具从未执行（排队未启动即中断）；请根据当前任务自行决定是否重新调用。",
    }),
  };
}

function addUncertainEffect(
  effects: UncertainEffect[],
  runId: string | undefined,
  call: ToolCall,
  fingerprint = toolCallFingerprint(call.name, parseToolCallArgs(call)),
): void {
  const effectId = `${runId ?? "unknown-run"}:${call.id}`;
  if (effects.some((effect) => effect.id === effectId)) return;
  effects.push({
    id: effectId,
    toolCallId: call.id,
    fingerprint,
    toolName: call.name,
    message: "该外部副作用在应用中断时尚未确认结果",
  });
}

function materializeNodes(
  nodes: ActiveNode[],
  runReader: TranscriptRunReader,
): { messages: ChatMessage[]; uncertainEffects: UncertainEffect[]; sourceSeqs: number[] } {
  const messages: ChatMessage[] = [];
  const uncertainEffects: UncertainEffect[] = [];
  const sourceSeqs: number[] = [];
  for (const node of nodes) {
    if (node.kind === "background_event") {
      messages.push(node.entry.payload.message);
      sourceSeqs.push(node.entry.seq);
      continue;
    }
    if (node.kind === "user") {
      const attachments = node.entry.kind === "user"
        ? node.entry.payload.attachments
        : node.entry.payload.replacementUser?.attachments;
      const scope = node.entry.kind === "user" ? node.entry.payload.imageScope : undefined;
      messages.push({
        role: "user", content: node.text, at: node.entry.at,
        ...(attachments?.length ? { userAttachments: structuredClone(attachments) } : {}),
        ...(attachments?.length && (scope || node.entry.id.startsWith("channel:")) ? { userImageScope: scope ?? "legacy-channel" } : {}),
      });
      sourceSeqs.push(node.entry.seq);
      continue;
    }
    if (node.kind === "compaction") continue;
    const payload = node.entry.payload;
    messages.push({ ...payload, at: node.entry.at });
    sourceSeqs.push(node.entry.seq);
    if (!payload.toolCalls?.length) continue;

    const runSession = node.entry.runId ? runReader.get(node.entry.runId) : null;
    const statusById = new Map(
      runSession?.schemaVersion === 1
        ? runSession.toolCalls.map((call) => [call.toolCallId, call] as const)
        : [],
    );
    for (const call of payload.toolCalls) {
      const start = node.toolStarts.get(call.id)?.payload;
      const record = statusById.get(call.id);
      const wasStarted = Boolean(start) || record?.status === "started" || record?.status === "unknown";
      const sideEffect = start?.sideEffect ?? record?.sideEffect;
      const fingerprint = start?.fingerprint
        ?? toolCallFingerprint(call.name, parseToolCallArgs(call));
      const persisted = node.toolResults.get(call.id);
      if (persisted) {
        if (node.toolResultOutcomes.get(call.id) === "unknown" && sideEffect === "non_idempotent_side_effect") {
          addUncertainEffect(uncertainEffects, node.entry.runId, call, fingerprint);
        }
        messages.push(persisted);
        sourceSeqs.push(node.toolResultSeqs.get(call.id) ?? node.entry.seq);
        continue;
      }
      if (wasStarted) {
        if (sideEffect === "non_idempotent_side_effect") {
          addUncertainEffect(uncertainEffects, node.entry.runId, call, fingerprint);
        }
        messages.push(syntheticToolMessage(call, "unknown"));
      } else {
        messages.push(syntheticToolMessage(call, "not_executed"));
      }
      sourceSeqs.push(node.entry.seq);
    }
  }
  return { messages, uncertainEffects, sourceSeqs };
}

/** Avoid rereading the same synchronous run JSON for every assistant round. */
function memoizeRunReader(runReader: TranscriptRunReader): TranscriptRunReader {
  const sessions = new Map<string, HarnessRunSession | null>();
  return {
    get(runId) {
      if (!sessions.has(runId)) sessions.set(runId, runReader.get(runId));
      return sessions.get(runId) ?? null;
    },
  };
}

interface MaterializedRecoveryState {
  todoItems?: TodoItem[];
  continuity?: import("./harness/task-continuity").TaskContinuity;
  todoItemsSource?: "transcript" | "legacy_run_store" | "legacy_presentation";
  uncertainEffects: UncertainEffect[];
}

/** Rebuild execution state from active-branch facts, with old run files as fallback. */
function materializeRecoveryState(
  entries: TranscriptEntry[],
  activeNodes: ActiveNode[],
  runReader: TranscriptRunReader,
  transcriptEffects: UncertainEffect[],
  seed?: TranscriptCompactionRecoveryState,
): MaterializedRecoveryState {
  const activeAssistantIds = new Set(activeNodes
    .filter((node): node is Extract<ActiveNode, { kind: "assistant" }> => node.kind === "assistant")
    .map((node) => node.entry.id));
  const activeAssistantMessageIds = new Set(activeNodes
    .filter((node): node is Extract<ActiveNode, { kind: "assistant" }> => node.kind === "assistant")
    .flatMap((node) => [node.entry.id, ...(node.entry.turnId ? [node.entry.turnId] : [])]));
  const taskStates = entries
    .filter((entry): entry is Extract<TranscriptEntry, { kind: "task_state" }> =>
      entry.kind === "task_state" && activeAssistantIds.has(entry.payload.assistantEntryId),
    )
    .sort((left, right) => left.seq - right.seq);
  const taskState = taskStates.at(-1);
  // 旧 update_todo 仅更新列表，不得抹去当前活动分支此前记录的接续笔记。
  const continuity = taskStates.filter(entry => entry.payload.continuity !== undefined).at(-1)?.payload.continuity ?? seed?.continuity;

  let todoItems = taskState ? taskState.payload.items : undefined;
  let todoItemsSource: MaterializedRecoveryState["todoItemsSource"] = taskState ? "transcript" : undefined;
  if (!taskState && seed?.todoItems !== undefined) {
    todoItems = structuredClone(seed.todoItems);
    todoItemsSource = "transcript";
  } else if (!taskState) {
    const assistantNodes = activeNodes.filter(
      (node): node is Extract<ActiveNode, { kind: "assistant" }> => node.kind === "assistant",
    );
    for (const node of [...assistantNodes].reverse()) {
      if (!node.entry.runId) continue;
      const legacyRun = runReader.get(node.entry.runId);
      const legacyState = legacyRun?.schemaVersion === 1 ? legacyRun.state : undefined;
      if (legacyState && Array.isArray(legacyState.todoItems)) {
        todoItems = legacyState.todoItems;
        todoItemsSource = "legacy_run_store";
        break;
      }
    }
    if (!todoItems) {
      const presentationSnapshots = entries
        .filter((entry): entry is Extract<TranscriptEntry, { kind: "presentation_patch" }> =>
          entry.kind === "presentation_patch" && activeAssistantMessageIds.has(entry.payload.messageId),
        )
        .sort((left, right) => right.seq - left.seq);
      for (const entry of presentationSnapshots) {
        const snapshot = entry.payload.patch.runSnapshot;
        if (!snapshot?.todos?.some((todo) => todo.status === "pending" || todo.status === "in_progress")) continue;
        if (snapshot.status === "terminal" && snapshot.terminalStatus === "success") continue;
        todoItems = snapshot.todos.map(({ id, content, status, priority }) => ({ id, content, status, ...(priority ? { priority } : {}) }));
        todoItemsSource = "legacy_presentation";
        break;
      }
    }
  }

  const confirmed = new Set(entries.filter(entry => entry.kind === "tool_result" && entry.payload.outcome !== "unknown")
    .map(entry => `${entry.runId ?? "unknown-run"}:${(entry as Extract<TranscriptEntry, { kind: "tool_result" }>).payload.toolCallId}`));
  const inherited = new Map((seed?.uncertainEffects ?? []).filter(effect => !confirmed.has(effect.id))
    .map(effect => [effect.id, structuredClone(effect)]));
  for (const effect of transcriptEffects) {
    const previous = inherited.get(effect.id);
    inherited.set(effect.id, previous?.fingerprint === effect.fingerprint ? { ...previous, ...effect } : { ...effect });
  }
  const uncertainEffects = [...inherited.values()];
  const seenEffectIds = new Set(uncertainEffects.map((effect) => effect.id));
  const assistantNodes = activeNodes.filter(
    (node): node is Extract<ActiveNode, { kind: "assistant" }> => node.kind === "assistant",
  );
  for (const node of assistantNodes) {
    if (!node.entry.runId) continue;
    const legacyRun = runReader.get(node.entry.runId);
    const legacyEffects = legacyRun?.schemaVersion === 1 ? legacyRun.state.uncertainEffects : [];
    for (const effect of legacyEffects) {
      if (seenEffectIds.has(effect.id)) continue;
      seenEffectIds.add(effect.id);
      const recovered = { ...effect };
      if (recovered.repeatAuthorization && !recovered.repeatAuthorization.id) {
        // Old run snapshots used an unscoped boolean-like grant; it cannot be
        // safely replayed as a one-shot authorization under the new protocol.
        delete recovered.repeatAuthorization;
      }
      uncertainEffects.push(recovered);
    }
  }

  const resolutions = entries
    .filter((entry): entry is Extract<TranscriptEntry, { kind: "effect_resolution" }> =>
      entry.kind === "effect_resolution" && activeAssistantIds.has(entry.payload.assistantEntryId),
    )
    .sort((left, right) => left.seq - right.seq);
  const latestResolution = new Map<string, Extract<TranscriptEntry, { kind: "effect_resolution" }>>();
  for (const resolution of resolutions) latestResolution.set(resolution.payload.effectId, resolution);

  const consumedAuthorizationIds = new Set<string>();
  for (const node of assistantNodes) {
    for (const [toolCallId, start] of node.toolStarts) {
      const authorizationId = start.payload.repeatAuthorizationId;
      if (!authorizationId) continue;
      // A committed not_executed result proves dispatch did not consume the grant.
      if (node.toolResultOutcomes.get(toolCallId) !== "not_executed") {
        consumedAuthorizationIds.add(authorizationId);
      }
    }
  }

  for (const effect of uncertainEffects) {
    if (effect.repeatAuthorization && consumedAuthorizationIds.has(effect.repeatAuthorization.id)) delete effect.repeatAuthorization;
    const resolution = latestResolution.get(effect.id);
    if (!resolution || resolution.payload.fingerprint !== effect.fingerprint
      || consumedAuthorizationIds.has(resolution.payload.authorizationId)) continue;
    effect.repeatAuthorization = {
      id: resolution.payload.authorizationId,
      source: "user",
      grantedAt: resolution.payload.grantedAt,
    };
  }

  return {
    ...(todoItems ? { todoItems, todoItemsSource } : {}),
    ...(continuity ? { continuity: structuredClone(continuity) } : {}),
    uncertainEffects,
  };
}

/** 模型上下文内部提示（送达失败 / 中断边界等）的插入位置：beforeSeq 前插一条。 */
interface InternalNotePlacement {
  note: ChatMessage;
  sourceSeq: number;
  beforeSeq: number;
}

function failedDeliveryNotesWithSources(
  entries: TranscriptEntry[],
  activeNodes: ActiveNode[],
  minSeqExclusive = -Infinity,
): { notes: InternalNotePlacement[] } {
  const latestByAssistant = new Map<string, Extract<TranscriptEntry, { kind: "delivery_receipt" }>>();
  for (const entry of entries) {
    if (entry.kind !== "delivery_receipt" || entry.seq <= minSeqExclusive) continue;
    const previous = latestByAssistant.get(entry.payload.assistantTurnId);
    const revision = entry.payload.revision ?? entry.revision ?? 0;
    const previousRevision = previous?.payload.revision ?? previous?.revision ?? 0;
    if (!previous || revision > previousRevision || (revision === previousRevision && entry.seq > previous.seq)) {
      latestByAssistant.set(entry.payload.assistantTurnId, entry);
    }
  }

  const notes: InternalNotePlacement[] = [];
  for (const receipt of latestByAssistant.values()) {
    if (receipt.payload.status !== "failed") continue;
    const assistantIndex = activeNodes.findIndex(
      (node) => node.kind === "assistant" && node.entry.turnId === receipt.payload.assistantTurnId,
    );
    if (assistantIndex < 0) continue;
    const nextUser = activeNodes.slice(assistantIndex + 1).find(
      (node): node is Extract<ActiveNode, { kind: "user" }> => node.kind === "user" && node.entry.seq > receipt.seq,
    );
    if (!nextUser) continue;
    const nextAssistant = activeNodes.slice(assistantIndex + 1).find(
      (node) => node.kind === "assistant" && node.entry.seq > nextUser.entry.seq,
    );
    // The next assistant round has already consumed this recovery note.
    if (nextAssistant) continue;
    const detail = receipt.payload.errorCode ? `（错误码：${receipt.payload.errorCode}）` : "";
    notes.push({
      note: {
        role: "system",
        visibility: "internal",
        content: `上一回复未送达（${receipt.payload.channel}）${detail}`,
        internal: {
          kind: "recovery",
          revision: 1,
          digest: `${receipt.payload.assistantTurnId}:${receipt.payload.channel}:${receipt.payload.errorCode ?? "failed"}`,
          id: `delivery-failure:${receipt.id}`,
          runId: receipt.runId ?? "delivery",
          createdAt: receipt.at,
        },
      },
      sourceSeq: receipt.seq,
      beforeSeq: nextUser.entry.seq,
    });
  }
  return { notes };
}

/**
 * 未闭合中断的一次性内部提示（与送达失败提示同构，只进模型上下文，不进聊天 UI）：
 * - 找到中断条目之后（seq 更大）的第一个活动 user，提示插在它之前；
 * - 该 user 之后一旦出现 assistant 即视为已闭合，后续轮次不再注入；
 * - 闭合判定必须是「中断后第一个 user 之后的 assistant」——中断前的
 *   assistant（含带工具调用的）不算闭合证据；
 * - 活动分支感知：user 查找走 activeNodes，rewind / 墓碑裁掉的分支里
 *   找不到锚点自然不注入；
 * - sourceSeq 用中断条目自身的 seq，与压缩/重放的来源映射保持一致。
 */
function interruptionNotesWithSources(
  entries: TranscriptEntry[],
  activeNodes: ActiveNode[],
  minSeqExclusive = -Infinity,
): { notes: InternalNotePlacement[] } {
  const notes: InternalNotePlacement[] = [];
  for (const entry of entries) {
    if (entry.kind !== "interruption" || entry.seq <= minSeqExclusive) continue;
    const nextUser = activeNodes.find(
      (node): node is Extract<ActiveNode, { kind: "user" }> => node.kind === "user" && node.entry.seq > entry.seq,
    );
    if (!nextUser) continue;
    const nextAssistant = activeNodes.find(
      (node) => node.kind === "assistant" && node.entry.seq > nextUser.entry.seq,
    );
    if (nextAssistant) continue;
    const recovery = entry.payload.reason === "user_cancel" || !entry.runId
      ? "" : interruptedToolSummary(activeNodes, entry.runId, minSeqExclusive, entry.seq);
    notes.push({
      note: {
        role: "system",
        visibility: "internal",
        content: entry.payload.reason === "user_cancel"
          ? "上一轮由用户主动停止，未完整结束。不要自行延续上一轮；以用户最新消息为准。"
          : entry.payload.reason === "crashed"
            ? "上一轮因应用崩溃未完整结束。请基于现有记录与用户最新消息决定如何继续。" + recovery
            : "上一轮因系统错误未完整结束，没有生成完整回答。请结合用户最新消息决定是否继续。" + recovery,
        internal: {
          kind: "recovery",
          revision: 1,
          digest: `interruption:${entry.payload.reason}`,
          id: `interruption-note:${entry.id}`,
          runId: entry.runId ?? "interruption",
          createdAt: entry.at,
        },
      },
      sourceSeq: entry.seq,
      beforeSeq: nextUser.entry.seq,
    });
  }
  return { notes };
}

/** Summarize the interrupted run from active, uncompacted events only. Never
 * reparse provider arguments, tool output or the assistant's prose as proof. */
function interruptedToolSummary(nodes: ActiveNode[], runId: string, after: number, before: number): string {
  let completed = 0, errors = 0, missing = 0, pending = 0, changed = 0;
  for (const node of nodes) {
    if (node.kind !== "assistant" || node.entry.runId !== runId || node.entry.seq <= after || node.entry.seq >= before) continue;
    for (const call of node.entry.payload.toolCalls ?? []) {
      const start = node.toolStarts.get(call.id);
      const started = start && start.seq < before && start.runId === runId;
      const result = (node.toolResultSeqs.get(call.id) ?? Infinity) < before ? node.toolResultOutcomes.get(call.id) : undefined;
      if (result === "success") {
        completed++;
        if (started && start.payload.sideEffect !== "read_only") changed++;
      } else if (result === "failure") errors++;
      else if (result === "unknown" || (!result && started)) pending++;
      else missing++;
    }
  }
  if (completed + errors + pending + missing === 0) return "";
  const details = [
    completed ? completed + " 次调用有成功回执" : "",
    changed ? changed + " 次可能改变了外部状态" : "",
    errors ? errors + " 次返回失败" : "",
    missing ? missing + " 次未执行或无执行凭据" : "",
    pending ? pending + " 次结果未知" : "",
  ].filter(Boolean);
  return "\n当前分支的中断记录显示" + details.join("，") + "。回执只能说明工具执行情况。"
    + (pending || changed ? "继续前先核对已有结果，避免重复写入或发送。" : "")
    + "只处理用户现在要求的事项。";
}

/**
 * 按插入点分组插入内部提示：同一 beforeSeq 可能有多条（如中断提示 + 送达失败
 * 提示同时指向一个 user），组内按来源 seq 稳定排序，不互相覆盖。
 */
function insertInternalNotes(
  materialized: { messages: ChatMessage[]; sourceSeqs: number[] },
  placements: InternalNotePlacement[],
): { messages: ChatMessage[]; sourceSeqs: number[] } {
  if (placements.length === 0) return materialized;
  const byBeforeSeq = new Map<number, InternalNotePlacement[]>();
  for (const placement of placements) {
    const group = byBeforeSeq.get(placement.beforeSeq);
    if (group) group.push(placement);
    else byBeforeSeq.set(placement.beforeSeq, [placement]);
  }
  const messages: ChatMessage[] = [];
  const sourceSeqs: number[] = [];
  for (let index = 0; index < materialized.messages.length; index += 1) {
    const before = byBeforeSeq.get(materialized.sourceSeqs[index]);
    if (before) {
      for (const placement of [...before].sort((left, right) => left.sourceSeq - right.sourceSeq)) {
        messages.push(placement.note);
        sourceSeqs.push(placement.sourceSeq);
      }
    }
    messages.push(materialized.messages[index]);
    sourceSeqs.push(materialized.sourceSeqs[index]);
  }
  return { messages, sourceSeqs };
}

function checkpointCoversActiveBranch(
  entries: TranscriptEntry[],
  active: ActiveTranscript,
  checkpoint: Extract<TranscriptEntry, { kind: "compaction_checkpoint" }>,
): boolean {
  const sourceThroughSeq = checkpoint.payload.sourceThroughSeq;
  if (entries.some(entry => entry.kind === "background_event_retired"
    && entry.seq > checkpoint.payload.baseThroughSeq
    && (entry.payload.sourceSeq === undefined || entry.payload.sourceSeq <= sourceThroughSeq))) return false;
  const beforeCheckpoint = reduceActiveTranscript(
    entries.filter((entry) => entry.seq <= sourceThroughSeq
      || (entry.kind === "background_event_retired" && entry.seq <= checkpoint.payload.baseThroughSeq)),
  ).nodes;
  const finalCovered = active.nodes.filter((node) => node.entry.seq <= sourceThroughSeq);
  return beforeCheckpoint.length === finalCovered.length
    && beforeCheckpoint.every((node, index) => node.entry.id === finalCovered[index]?.entry.id);
}

export function latestValidCompaction(
  entries: TranscriptEntry[],
  active: ActiveTranscript = reduceActiveTranscript(entries),
): Extract<TranscriptEntry, { kind: "compaction_checkpoint" }> | undefined {
  return entries
    .filter((entry): entry is Extract<TranscriptEntry, { kind: "compaction_checkpoint" }> => entry.kind === "compaction_checkpoint")
    .sort((left, right) => right.seq - left.seq)
    .find((checkpoint) => checkpointCoversActiveBranch(entries, active, checkpoint));
}

function contentToText(content: ChatMessageContent | undefined): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content.map((block) => block.type === "text" ? block.text : "[image]").join("");
}

function makeUiMessage(node: ActiveNode): CanonicalUiMessage | null {
  if (node.kind === "background_event") return null;
  if (node.kind === "user") {
    return {
      message: {
        id: node.entry.id,
        role: "user",
        content: node.text,
        at: node.entry.at,
      },
      aliases: new Set([node.entry.id, ...(node.entry.turnId ? [node.entry.turnId] : [])]),
    };
  }
  if (node.kind === "compaction") {
    return {
      message: {
        id: node.entry.id,
        role: "model",
        content: "",
        at: node.entry.at,
        compaction: { trigger: node.entry.payload.trigger },
      },
      aliases: new Set([node.entry.id]),
    };
  }
  const groupId = node.entry.turnId ?? node.entry.id;
  return {
    message: {
      id: groupId,
      role: "model",
      content: contentToText(node.entry.payload.content),
      at: node.entry.at,
      ...(node.entry.payload.attachments?.length ? { attachments: node.entry.payload.attachments } : {}),
    },
    aliases: new Set([node.entry.id, groupId]),
  };
}

function applyPatch(
  target: CanonicalUiMessage,
  patch: TranscriptPresentationPatch,
): void {
  const { delta, ...fields } = patch;
  Object.assign(target.message, fields);
  if (!delta) return;
  if (delta.reasoningBlockUpserts?.length) {
    target.message.reasoningBlocks = mergeItemsById(
      target.message.reasoningBlocks ?? [], delta.reasoningBlockUpserts, (item) => item.id,
    );
    if (patch.reasoning === undefined) {
      target.message.reasoning = target.message.reasoningBlocks.map((block) => block.content).filter(Boolean).join("\n\n");
    }
  }
  if (delta.processMessageUpserts?.length) {
    target.message.processMessages = mergeItemsById(
      target.message.processMessages ?? [], delta.processMessageUpserts, (item) => item.id,
    );
  }
  if (delta.agentRoundUpserts?.length) {
    target.message.agentRounds = mergeItemsById(
      target.message.agentRounds ?? [], delta.agentRoundUpserts, (item) => item.id,
    );
  }
  if (delta.taskDelegationUpserts?.length) {
    target.message.taskDelegations = mergeItemsById(
      target.message.taskDelegations ?? [], delta.taskDelegationUpserts, (item) => item.invocationId,
    );
  }
  if (delta.toolExecutionUpserts?.length) {
    target.message.toolExecutions = mergeItemsById(
      target.message.toolExecutions ?? [], delta.toolExecutionUpserts, (item) => item.id,
    );
  }
}

/** Apply the same replay-safe delta folding to a headless stored UI message. */
export function applyPresentationCheckpointToMessage(message: UiChatMessage, patch: TranscriptPresentationPatch): void {
  const previous: TranscriptPresentationPatch = {
    reasoningBlocks: message.reasoningBlocks, processMessages: message.processMessages,
    agentRounds: message.agentRounds, taskDelegations: message.taskDelegations,
    toolExecutions: message.toolExecutions,
  };
  applyPatch({ message, aliases: new Set([message.id]) }, mergePresentationPatch(previous, patch));
}

/** Fold compact item updates into a replay-safe projection patch. */
function mergePresentationPatch(
  previous: TranscriptPresentationPatch | undefined,
  incoming: TranscriptPresentationPatch,
): TranscriptPresentationPatch {
  const merged = { ...(previous ?? {}), ...incoming } as TranscriptPresentationPatch & Record<string, unknown>;
  const delta = { ...(previous?.delta ?? {}) } as Record<string, unknown>;
  const nextDelta = (incoming.delta ?? {}) as Record<string, unknown>;
  const collections = [
    { field: "reasoningBlocks", upserts: "reasoningBlockUpserts", appends: "reasoningBlockAppends", id: "id" },
    { field: "processMessages", upserts: "processMessageUpserts", appends: "processMessageAppends", id: "id" },
    { field: "agentRounds", upserts: "agentRoundUpserts", appends: undefined, id: "id" },
    { field: "taskDelegations", upserts: "taskDelegationUpserts", appends: undefined, id: "invocationId" },
    { field: "toolExecutions", upserts: "toolExecutionUpserts", appends: undefined, id: "id" },
  ] as const;

  for (const collection of collections) {
    const { field, upserts, id } = collection;
    if (Object.prototype.hasOwnProperty.call(incoming, field)) {
      delete delta[upserts];
      if (collection.appends) delete delta[collection.appends];
    }
    const getId = (item: Record<string, unknown>) => String(item[id] ?? "");
    let folded = (delta[upserts] as Array<Record<string, unknown>> | undefined) ?? [];
    const upsertItems = nextDelta[upserts] as Array<Record<string, unknown>> | undefined;
    if (upsertItems?.length) folded = mergeItemsById(folded, upsertItems, getId);

    if (collection.appends) {
      const appends = nextDelta[collection.appends] as Array<{ id: string; content: string }> | undefined;
      if (appends?.length) {
        const baseItems = (merged[field] ?? []) as unknown as Array<Record<string, unknown>>;
        for (const append of appends) {
          const existing = [...folded, ...baseItems].find((item) => getId(item) === append.id);
          const updated = {
            ...(existing ?? { [id]: append.id, content: "" }),
            content: `${String(existing?.content ?? "")}${append.content}`,
          };
          folded = mergeItemsById(folded, [updated], getId);
        }
      }
      delete delta[collection.appends];
    }
    if (folded.length) delta[upserts] = folded;
    else delete delta[upserts];
  }

  if (Object.keys(delta).length) merged.delta = delta as TranscriptPresentationPatch["delta"];
  else delete merged.delta;
  return merged;
}

function mergeItemsById<T>(current: T[], updates: T[], getId: (item: T) => string): T[] {
  const merged = [...current];
  const indexes = new Map(merged.map((item, index) => [getId(item), index]));
  for (const update of updates) {
    const id = getId(update);
    const index = indexes.get(id);
    if (index === undefined) {
      indexes.set(id, merged.length);
      merged.push(update);
    } else {
      merged[index] = update;
    }
  }
  return merged;
}

function attachmentMergeKey(attachment: NonNullable<UiChatMessage["attachments"]>[number]): string {
  if ("id" in attachment && typeof attachment.id === "string") return `id:${attachment.id}`;
  if ("filePath" in attachment && typeof attachment.filePath === "string") {
    return `path:${attachment.kind}:${attachment.filePath}`;
  }
  return `name:${attachment.kind}:${attachment.name}`;
}

function nodeStateFromActive(node: ActiveNode): ConversationProjectionNodeState {
  if (node.kind === "compaction") {
    return { kind: "compaction", entryId: node.entry.id, messageId: node.entry.id };
  }
  return node.kind === "user"
    ? {
      kind: "user",
      entryId: node.entry.id,
      messageId: node.entry.id,
      ...(node.entry.turnId ? { turnId: node.entry.turnId } : {}),
      ...(node.entry.revision !== undefined ? { revision: node.entry.revision } : {}),
    }
    : {
      kind: "assistant",
      entryId: node.entry.id,
      messageId: node.entry.turnId ?? node.entry.id,
      ...(node.entry.turnId ? { turnId: node.entry.turnId } : {}),
    };
}

function findSeedUserIndex(nodes: ConversationProjectionNodeState[], turnId: string): number {
  let best = -1;
  let bestRevision = -Infinity;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.kind !== "user" || node.turnId !== turnId) continue;
    const revision = node.revision ?? 0;
    if (revision > bestRevision) {
      best = index;
      bestRevision = revision;
    }
  }
  return best;
}

function projectSeedDelta(
  entries: TranscriptEntry[],
  seed: ConversationProjection,
): ConversationProjection {
  const messages: CanonicalUiMessage[] = seed.messages.map((message) => ({
    message: { ...message },
    aliases: new Set([message.id]),
  }));
  const byAlias = new Map<string, CanonicalUiMessage>();
  for (const item of messages) byAlias.set(item.message.id, item);
  const state: ConversationProjectionState = {
    nodes: (seed.state?.nodes ?? seed.messages.map((message) => ({
      kind: message.compaction ? "compaction" as const : message.role === "user" ? "user" as const : "assistant" as const,
      entryId: message.id,
      messageId: message.id,
    }))).map((node) => ({ ...node })),
  };

  // Restore aliases for canonical assistant entries that were folded into one
  // UI message in the seed. This is what lets a later patch address the
  // original assistant entry id.
  for (const node of state.nodes) {
    const target = byAlias.get(node.messageId);
    if (!target) continue;
    target.aliases.add(node.entryId);
    if (node.turnId) target.aliases.add(node.turnId);
    byAlias.set(node.entryId, target);
    if (node.turnId) byAlias.set(node.turnId, target);
  }

  const activeEntries = entries.filter((entry) => entry.seq > seed.throughSeq);
  const patches = new Map<string, { revision: number; seq: number; patch: TranscriptPresentationPatch }>();
  for (const record of seed.state?.patches ?? []) {
    patches.set(record.messageId, {
      revision: record.patchRevision,
      seq: Number.NEGATIVE_INFINITY,
      patch: record.patch,
    });
  }
  for (const entry of activeEntries) {
    if (entry.kind !== "presentation_patch") continue;
    const current = patches.get(entry.payload.messageId);
    if (!current || entry.payload.patchRevision > current.revision
      || (entry.payload.patchRevision === current.revision && entry.seq > current.seq)) {
      patches.set(entry.payload.messageId, {
        revision: entry.payload.patchRevision,
        seq: entry.seq,
        patch: mergePresentationPatch(current?.patch, entry.payload.patch),
      });
    }
  }

  const retainMessagesForState = (): void => {
    const retained = new Set(state.nodes.map((node) => node.messageId));
    for (let index = messages.length - 1; index >= 0; index--) {
      if (!retained.has(messages[index].message.id)) messages.splice(index, 1);
    }
    byAlias.clear();
    for (const item of messages) byAlias.set(item.message.id, item);
    for (const node of state.nodes) {
      const target = byAlias.get(node.messageId);
      if (!target) continue;
      target.aliases.add(node.entryId);
      if (node.turnId) target.aliases.add(node.turnId);
      byAlias.set(node.entryId, target);
      if (node.turnId) byAlias.set(node.turnId, target);
    }
  };

  for (const entry of activeEntries) {
    switch (entry.kind) {
      case "user": {
        const node: ConversationProjectionNodeState = {
          kind: "user", entryId: entry.id, messageId: entry.id,
          ...(entry.turnId ? { turnId: entry.turnId } : {}),
          ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
        };
        state.nodes.push(node);
        const item: CanonicalUiMessage = {
          message: { id: entry.id, role: "user", content: entry.payload.text, at: entry.at },
          aliases: new Set([entry.id, ...(entry.turnId ? [entry.turnId] : [])]),
        };
        messages.push(item);
        byAlias.set(entry.id, item);
        if (entry.turnId) byAlias.set(entry.turnId, item);
        break;
      }
      case "assistant": {
        const messageId = entry.turnId ?? entry.id;
        const node: ConversationProjectionNodeState = {
          kind: "assistant", entryId: entry.id, messageId,
          ...(entry.turnId ? { turnId: entry.turnId } : {}),
        };
        state.nodes.push(node);
        const existing = byAlias.get(messageId);
        if (existing && existing.message.role === "model") {
          existing.message.content = contentToText(entry.payload.content);
          existing.message.at = entry.at;
          if (entry.payload.attachments?.length) {
            existing.message.attachments = mergeItemsById(
            existing.message.attachments ?? [], entry.payload.attachments, attachmentMergeKey,
            );
          }
          existing.aliases.add(entry.id);
          byAlias.set(entry.id, existing);
        } else {
          const item: CanonicalUiMessage = {
            message: {
              id: messageId,
              role: "model",
              content: contentToText(entry.payload.content),
              at: entry.at,
              ...(entry.payload.attachments?.length ? { attachments: entry.payload.attachments } : {}),
            },
            aliases: new Set([entry.id, messageId]),
          };
          messages.push(item);
          byAlias.set(entry.id, item);
          byAlias.set(messageId, item);
        }
        break;
      }
      case "turn_rewind": {
        const anchorIndex = findSeedUserIndex(state.nodes, entry.payload.anchorUserTurnId);
        if (entry.payload.disposition === "keep_user") {
          if (anchorIndex >= 0) state.nodes.length = anchorIndex + 1;
        } else {
          if (anchorIndex >= 0) state.nodes.length = anchorIndex;
          state.nodes.push({
            kind: "user", entryId: entry.id, messageId: entry.id,
            ...(entry.turnId ? { turnId: entry.turnId } : {}),
            ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
          });
        }
        retainMessagesForState();
        if (entry.payload.disposition === "replace_user") {
          const item: CanonicalUiMessage = {
            message: { id: entry.id, role: "user", content: entry.payload.replacementUser?.text ?? "", at: entry.at },
            aliases: new Set([entry.id, ...(entry.turnId ? [entry.turnId] : [])]),
          };
          messages.push(item);
          byAlias.set(entry.id, item);
          if (entry.turnId) byAlias.set(entry.turnId, item);
        }
        break;
      }
      case "turn_tombstone": {
        const targetIndex = findSeedUserIndex(state.nodes, entry.payload.targetUserTurnId);
        if (targetIndex >= 0) state.nodes.length = targetIndex;
        retainMessagesForState();
        break;
      }
      case "compaction_checkpoint": {
        // 与全量路径同构：标记节点跟随增量条目进入 state.nodes，
        // 后续 rewind 截断时随覆盖前缀一起保留或消失。
        state.nodes.push({ kind: "compaction", entryId: entry.id, messageId: entry.id });
        const item: CanonicalUiMessage = {
          message: {
            id: entry.id,
            role: "model",
            content: "",
            at: entry.at,
            compaction: { trigger: entry.payload.trigger },
          },
          aliases: new Set([entry.id]),
        };
        messages.push(item);
        byAlias.set(entry.id, item);
        break;
      }
      default:
        break;
    }
  }

  for (const [messageId, record] of patches) {
    const target = byAlias.get(messageId);
    if (target) applyPatch(target, record.patch);
  }
  return {
    throughSeq: Math.max(seed.throughSeq, ...activeEntries.map((entry) => entry.seq), 0),
    messages: messages.map((item) => item.message),
    state: {
      ...state,
      patches: [...patches.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([messageId, record]) => ({
          messageId,
          patchRevision: record.revision,
          patch: record.patch,
        })),
    },
  };
}

function projectionFromActive(
  entries: TranscriptEntry[],
  active: ActiveTranscript,
  seed: ConversationProjection | undefined,
): ConversationProjection {
  const messages: CanonicalUiMessage[] = [];
  const byAlias = new Map<string, CanonicalUiMessage>();
  const allPatches = new Map<string, { revision: number; seq: number; patch: TranscriptPresentationPatch }>();

  for (const entry of entries) {
    if (entry.kind !== "presentation_patch") continue;
    const current = allPatches.get(entry.payload.messageId);
    if (!current || entry.payload.patchRevision > current.revision
      || (entry.payload.patchRevision === current.revision && entry.seq > current.seq)) {
      allPatches.set(entry.payload.messageId, {
        revision: entry.payload.patchRevision,
        seq: entry.seq,
        patch: mergePresentationPatch(current?.patch, entry.payload.patch),
      });
    }
  }

  if (seed && seed.throughSeq > 0) {
    for (const message of seed.messages) {
      const copy: CanonicalUiMessage = {
        message: { ...message },
        aliases: new Set([message.id]),
      };
      messages.push(copy);
      byAlias.set(message.id, copy);
    }
  }

  const nodesToApply = seed && seed.throughSeq > 0
    ? active.nodes.filter((node) => node.entry.seq > seed.throughSeq)
    : active.nodes;
  for (const node of nodesToApply) {
    const canonical = makeUiMessage(node);
    if (!canonical) continue;
    const groupId = canonical.message.id;
    const existing = node.kind === "assistant"
      ? byAlias.get(groupId)
      : undefined;
    if (existing) {
      // A later assistant round in the same assistant turn is the canonical
      // latest state for this single UI message.
      existing.message.content = canonical.message.content;
      existing.message.at = canonical.message.at;
      if (canonical.message.attachments?.length) {
        existing.message.attachments = mergeItemsById(
          existing.message.attachments ?? [], canonical.message.attachments, attachmentMergeKey,
        );
      }
      existing.aliases.forEach((alias) => byAlias.set(alias, existing));
      byAlias.set(node.entry.id, existing);
      continue;
    }
    messages.push(canonical);
    for (const alias of canonical.aliases) byAlias.set(alias, canonical);
  }

  // Apply buffered patches only to active canonical targets. A patch can be
  // observed before its canonical row, so this pass intentionally happens
  // after all active rows have been discovered.
  for (const [messageId, record] of allPatches) {
    const target = byAlias.get(messageId);
    if (target) applyPatch(target, record.patch);
  }

  const resultMessages = messages.map((item) => item.message);
  return {
    throughSeq: Math.max(seed?.throughSeq ?? 0, active.throughSeq),
    messages: resultMessages,
    state: {
      nodes: active.nodes.filter(node => node.kind !== "background_event").map(nodeStateFromActive),
      patches: [...allPatches.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([messageId, record]) => ({
          messageId,
          patchRevision: record.revision,
          patch: record.patch,
        })),
    },
  };
}

/** Reduce canonical transcript rows into the complete UI presentation history. */
export function reduceTranscriptProjection(
  entries: TranscriptEntry[],
  seed?: ConversationProjection,
): ConversationProjection {
  if (seed && seed.throughSeq > 0) return projectSeedDelta(entries, seed);
  const active = reduceActiveTranscript(entries);
  return projectionFromActive(entries, active, seed);
}

/** Materialize all active canonical messages, ignoring presentation fields. */
export function buildFullModelContext(
  entries: TranscriptEntry[],
  runReader: TranscriptRunReader,
): MaterializedTranscript {
  const result = buildFullModelContextWithSources(entries, runReader);
  return {
    messages: result.messages,
    uncertainEffects: result.uncertainEffects,
    ...(result.todoItems ? { todoItems: result.todoItems } : {}),
    ...(result.continuity ? { continuity: result.continuity } : {}),
    ...(result.todoItemsSource ? { todoItemsSource: result.todoItemsSource } : {}),
    throughSeq: result.throughSeq,
  };
}

/** Full active model view with branch-aware source sequence mapping for compaction. */
export function buildFullModelContextWithSources(
  entries: TranscriptEntry[],
  runReader: TranscriptRunReader,
): MaterializedTranscriptWithSources {
  runReader = memoizeRunReader(runReader);
  const active = reduceActiveTranscript(entries);
  const materialized = materializeNodes(active.nodes, runReader);
  const recovery = materializeRecoveryState(entries, active.nodes, runReader, materialized.uncertainEffects);
  const delivery = failedDeliveryNotesWithSources(entries, active.nodes);
  const interruption = interruptionNotesWithSources(entries, active.nodes);
  const withInternalNotes = insertInternalNotes(materialized, [...delivery.notes, ...interruption.notes]);
  return {
    messages: withInternalNotes.messages,
    uncertainEffects: recovery.uncertainEffects,
    ...(recovery.todoItems ? { todoItems: recovery.todoItems } : {}),
    ...(recovery.continuity ? { continuity: recovery.continuity } : {}),
    ...(recovery.todoItemsSource ? { todoItemsSource: recovery.todoItemsSource } : {}),
    throughSeq: active.throughSeq,
    sourceSeqs: withInternalNotes.sourceSeqs,
  };
}

/**
 * 压缩输入视图：已存在有效压缩检查点时，摘要输入改为"旧摘要 + 活动后缀"，
 * 避免二次压缩只总结后缀而静默丢弃第一次摘要所代表的更早历史。
 * previousReplacement 返回旧摘要本体，供压缩器识别"未产生新摘要"的失败路径。
 */
export function buildCompactionSourceView(
  entries: TranscriptEntry[],
  runReader: TranscriptRunReader,
  fallback?: CompactionRecoveryFallback,
): MaterializedTranscriptWithSources & { previousReplacement?: ChatMessage } {
  const active = reduceActiveTranscript(entries);
  const checkpoint = latestValidCompaction(entries, active);
  if (!checkpoint) return buildFullModelContextWithSources(entries, runReader);

  runReader = memoizeRunReader(runReader);
  const suffix = active.nodes.filter((node) => node.entry.seq > checkpoint.payload.sourceThroughSeq);
  const materialized = materializeNodes(suffix, runReader);
  const allActiveMaterialized = materializeNodes(active.nodes, runReader);
  const recovery = materializeRecoveryState(entries, active.nodes, runReader, allActiveMaterialized.uncertainEffects,
    checkpointRecoveryState(checkpoint, fallback));
  const delivery = failedDeliveryNotesWithSources(entries, active.nodes, checkpoint.payload.sourceThroughSeq);
  const interruption = interruptionNotesWithSources(entries, active.nodes, checkpoint.payload.sourceThroughSeq);
  const suffixWithInternalNotes = insertInternalNotes(materialized, [...delivery.notes, ...interruption.notes]);
  const imageReference = materializeCompactionImageReference(entries, checkpoint, suffix);
  return {
    messages: [
      checkpoint.payload.replacement,
      ...imageReference.messages,
      ...suffixWithInternalNotes.messages,
    ],
    uncertainEffects: recovery.uncertainEffects,
    ...(recovery.todoItems ? { todoItems: recovery.todoItems } : {}),
    ...(recovery.continuity ? { continuity: recovery.continuity } : {}),
    ...(recovery.todoItemsSource ? { todoItemsSource: recovery.todoItemsSource } : {}),
    throughSeq: active.throughSeq,
    // 旧摘要对应的源边界是上一个检查点的 sourceThroughSeq：切点覆盖它时，
    // 新检查点即完整接管旧检查点所代表的历史。
    sourceSeqs: [checkpoint.payload.sourceThroughSeq, ...imageReference.sourceSeqs, ...suffixWithInternalNotes.sourceSeqs],
    previousReplacement: checkpoint.payload.replacement,
  };
}

/** Snapshot task state only for compacted assistants; execution uncertainty is independent of that text boundary. */
export function buildCompactionRecoveryState(
  entries: TranscriptEntry[], runReader: TranscriptRunReader, sourceThroughSeq: number,
  fallback?: CompactionRecoveryFallback,
): TranscriptCompactionRecoveryState {
  const active = reduceActiveTranscript(entries);
  const checkpoint = latestValidCompaction(entries, active);
  const seed = checkpoint ? checkpointRecoveryState(checkpoint, fallback) : undefined;
  const reader = memoizeRunReader(runReader);
  const prefixNodes = active.nodes.filter(node => node.entry.seq <= sourceThroughSeq);
  const prefix = materializeRecoveryState(entries, prefixNodes, reader, [], seed);
  const whole = materializeRecoveryState(entries, active.nodes, reader, materializeNodes(active.nodes, reader).uncertainEffects, seed);
  return {
    taskStateScope: "compacted_prefix",
    ...(prefix.todoItems !== undefined ? { todoItems: prefix.todoItems } : {}),
    ...(prefix.continuity ? { continuity: prefix.continuity } : {}),
    uncertainEffects: whole.uncertainEffects,
  };
}

/** 归档前选择活动分支最近一组图片；后续压缩可沿用上次检查点的有界引用。 */
export function selectCompactionImageReference(
  entries: TranscriptEntry[],
  sourceThroughSeq: number,
): TranscriptCompactionImageReference | undefined {
  const active = reduceActiveTranscript(entries);
  const checkpoint = latestValidCompaction(entries, active);
  let reference = checkpoint?.payload.recentUserImages && structuredClone(checkpoint.payload.recentUserImages);
  const originalTurns = new Set([reference?.sourceTurnId, ...reference?.batchTurnIds ?? []]);
  if (reference && (reference.sourceSeq > sourceThroughSeq || entries.some(entry => entry.seq > checkpoint!.seq && (
    (entry.kind === "turn_tombstone" && originalTurns.has(entry.payload.targetUserTurnId))
    || (entry.kind === "turn_rewind" && originalTurns.has(entry.payload.anchorUserTurnId))
  )))) reference = undefined;
  for (const node of active.nodes) {
    if (node.kind !== "user" || node.entry.seq > sourceThroughSeq) continue;
    if (reference && node.entry.seq <= reference.sourceSeq) continue;
    const attachments = (node.entry.kind === "user" ? node.entry.payload.attachments
      : node.entry.payload.replacementUser?.attachments)?.filter(attachment => attachment.kind === "image" && attachment.filePath);
    if (attachments?.length && node.entry.turnId) {
      const scope = node.entry.kind === "user" ? node.entry.payload.imageScope : undefined;
      const standalone = scope && isStandaloneUpload(node.text);
      const previous = standalone && reference?.imageScope === scope && sameUploadBatch(reference.lastUploadAt, node.entry.at)
        ? reference : undefined;
      reference = { sourceEntryId: node.entry.id, sourceTurnId: node.entry.turnId, sourceSeq: node.entry.seq,
        ...(scope ? { imageScope: scope } : {}),
        ...(standalone ? { lastUploadAt: node.entry.at } : {}),
        ...(previous ? { batchTurnIds: [...previous.batchTurnIds ?? [], previous.sourceTurnId].slice(-16) } : {}),
        // Preserve one overflow item so a long batch is rejected rather than silently truncated.
        attachments: [...previous?.attachments ?? [], ...attachments.map(attachment => ({ kind: "image" as const, name: attachment.name,
          filePath: attachment.filePath, ...(attachment.mime ? { mime: attachment.mime } : {}),
          ...(attachment.hasAnnotations ? { hasAnnotations: true } : {}) }))].slice(-17) };
    } else if (reference) delete reference.lastUploadAt;
  }
  return reference ? structuredClone(reference) : undefined;
}

function materializeCompactionImageReference(
  entries: TranscriptEntry[],
  checkpoint: CompactionEntry,
  suffix: ActiveNode[],
): { messages: ChatMessage[]; sourceSeqs: number[] } {
  const reference = selectCompactionImageReference(entries, checkpoint.payload.sourceThroughSeq);
  if (!reference) return { messages: [], sourceSeqs: [] };
  // A newer upload replaces the archived group, except when the boundary
  // splits consecutive image messages from the same sender.
  const first = suffix.find(node => node.kind === "user");
  const continues = first?.kind === "user" && first.entry.kind === "user" && reference.imageScope
    && first.entry.payload.imageScope === reference.imageScope && isStandaloneUpload(first.text)
    && first.entry.payload.attachments?.some(file => file.kind === "image" && file.filePath)
    && sameUploadBatch(reference.lastUploadAt, first.entry.at);
  if (!continues && suffix.some(node => node.kind === "user" && (node.entry.kind === "user" ? node.entry.payload.attachments
    : node.entry.payload.replacementUser?.attachments)?.some(attachment => attachment.kind === "image" && attachment.filePath))) {
    return { messages: [], sourceSeqs: [] };
  }
  return {
    messages: [{ role: "user", content: `【压缩前用户原图引用】这是历史用户轮次 ${reference.sourceTurnId} 上传的原图，仅供后续继续查看或编辑；不是本轮新上传的图片。`,
      ...(continues ? { at: reference.lastUploadAt, imageBatchContinuation: true } : {}),
      ...(reference.imageScope || reference.sourceEntryId.startsWith("channel:")
        ? { userImageScope: reference.imageScope ?? "legacy-channel" } : {}),
      userAttachments: reference.attachments }],
    sourceSeqs: [reference.sourceSeq],
  };
}

/**
 * rewind 锚点安全性：锚点必须存在于模型活动分支，且位于最新有效压缩边界之后。
 * 已归档进压缩前缀的 user 轮次不能作为编辑/重新生成锚点——模型视图无法截断
 * 压缩摘要内部的历史，强行提交会造成 UI 与模型分支分裂。
 */
export function isUserTurnRewindableInModelView(
  entries: TranscriptEntry[],
  anchorUserTurnId: string,
): boolean {
  const active = reduceActiveTranscript(entries);
  const anchorIndex = findActiveUserIndex(active.nodes, anchorUserTurnId);
  if (anchorIndex < 0) return false;
  const checkpoint = latestValidCompaction(entries, active);
  if (!checkpoint) return true;
  return active.nodes[anchorIndex]!.entry.seq > checkpoint.payload.sourceThroughSeq;
}

/**
 * Materialize the latest compaction replacement plus the active canonical
 * suffix. UI projection intentionally does not use this function and keeps
 * the complete active history.
 */
export function buildModelContextFromCompactedView(
  entries: TranscriptEntry[],
  runReader: TranscriptRunReader,
  fallback?: CompactionRecoveryFallback,
): MaterializedTranscript {
  const active = reduceActiveTranscript(entries);
  const checkpoint = latestValidCompaction(entries, active);
  if (!checkpoint) return buildFullModelContext(entries, runReader);

  runReader = memoizeRunReader(runReader);
  const suffix = active.nodes.filter((node) => node.entry.seq > checkpoint.payload.sourceThroughSeq);
  const materialized = materializeNodes(suffix, runReader);
  // Uncertain side effects are execution state, not prompt history. Keep the
  // Phase 1 guard semantics even when their originating tool round is inside
  // the compacted prefix.
  const allActiveMaterialized = materializeNodes(active.nodes, runReader);
  const recovery = materializeRecoveryState(entries, active.nodes, runReader, allActiveMaterialized.uncertainEffects,
    checkpointRecoveryState(checkpoint, fallback));
  const delivery = failedDeliveryNotesWithSources(entries, active.nodes, checkpoint.payload.sourceThroughSeq);
  const interruption = interruptionNotesWithSources(entries, active.nodes, checkpoint.payload.sourceThroughSeq);
  const suffixWithInternalNotes = insertInternalNotes(materialized, [...delivery.notes, ...interruption.notes]);
  const imageReference = materializeCompactionImageReference(entries, checkpoint, suffix);
  return {
    messages: [
      checkpoint.payload.replacement,
      ...imageReference.messages,
      ...suffixWithInternalNotes.messages,
    ],
    uncertainEffects: recovery.uncertainEffects,
    ...(recovery.todoItems ? { todoItems: recovery.todoItems } : {}),
    ...(recovery.continuity ? { continuity: recovery.continuity } : {}),
    ...(recovery.todoItemsSource ? { todoItemsSource: recovery.todoItemsSource } : {}),
    throughSeq: active.throughSeq,
  };
}
