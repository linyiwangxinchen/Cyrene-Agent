/**
 * Conversation transcript model-context entry points.
 *
 * Canonical materialization and UI projection live in
 * conversation-transcript-projection.ts. This module keeps the context API
 * stable while returning the complete active model view. Compaction is now a
 * transcript-level checkpoint operation; callers must not silently tail-cut.
 */

import { resolveCompactionTriggerTokens } from "./harness/compaction";
import { estimateSingleMessageTokens } from "./context-manager";
import type { ChatMessage, ModelMessageOrigin } from "./vendors/types";
import { createTranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error";
import type { ConversationTranscriptStore } from "./conversation-transcript-store";
import {
  buildFullModelContext,
  buildModelContextFromCompactedView,
  type MaterializedTranscript,
  type TranscriptRunReader,
} from "./conversation-transcript-projection";
import type { TranscriptEntry } from "./conversation-transcript-types";
import { recoverLegacyCompactionState } from "./compaction-recovery";

export type { MaterializedTranscript, TranscriptRunReader } from "./conversation-transcript-projection";
export {
  buildFullModelContext,
  buildModelContextFromCompactedView,
  reduceTranscriptProjection,
} from "./conversation-transcript-projection";

/** Phase 1 compatibility alias for the full canonical materializer. */
export function materializeTranscript(
  entries: TranscriptEntry[],
  runReader: TranscriptRunReader,
): MaterializedTranscript {
  return buildFullModelContext(entries, runReader);
}

/** 权威上下文构建：等队列清空 → 读轨迹 → 物化完整活动视图。 */
export async function buildModelContext(input: {
  store: ConversationTranscriptStore;
  conversationId: string;
  retainTokens: number;
  runReader: TranscriptRunReader;
}): Promise<MaterializedTranscript> {
  await input.runReader.refresh?.();
  // fail-closed 读取前置：先等该会话写队列清空，禁止读到半更新状态
  await input.store.waitForIdle(input.conversationId);
  const snapshot = await input.store.read(input.conversationId);
  // `retainTokens` remains in the compatibility signature; the budget decision
  // now belongs to the transcript compactor and never drops history implicitly.
  void input.retainTokens;
  const recovery = await recoverLegacyCompactionState(input.store, input.conversationId, snapshot.entries, input.runReader);
  const materialized = buildModelContextFromCompactedView(snapshot.entries, input.runReader, recovery);
  return {
    messages: materialized.messages,
    uncertainEffects: materialized.uncertainEffects,
    ...(materialized.todoItems ? { todoItems: materialized.todoItems } : {}),
    ...(materialized.todoItemsSource ? { todoItemsSource: materialized.todoItemsSource } : {}),
    throughSeq: snapshot.throughSeq,
  };
}

/** 轨迹尾窗预算：沿用 Harness 既有 token 预算体系，不另立标准。 */
export function resolveTranscriptRetainTokens(contextWindowTokens: number): number {
  return Math.max(1, Math.floor(resolveCompactionTriggerTokens(contextWindowTokens)));
}

/** 多联系人渠道的投影只含此收件人可见的聊天消息。始终保留最后一个完整用户轮次。 */
export function fitRecipientHistory(messages: ChatMessage[], available: number, origin?: ModelMessageOrigin): ChatMessage[] {
  let start = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    available -= estimateSingleMessageTokens(messages[i]!, origin);
    if (available < 0) {
      if (start === messages.length) throw createTranscriptCompactionRequiredError(undefined, "latest_group_over_budget");
      return messages.slice(start);
    }
    if (messages[i]!.role === "user") start = i;
  }
  return messages;
}
