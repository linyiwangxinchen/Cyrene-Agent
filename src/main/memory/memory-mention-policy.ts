import { getConversationDatabase } from "../storage/conversation-database-client";
import type { MemoryMentionFact, MemoryMentionPreparation, MemoryMentionTurn } from "./memory-mention-types";
export type { MemoryFactObserver, MemoryMentionFact, MemoryMentionPreparation, PreparedMemoryMentionFact } from "./memory-mention-types";

/** Only delivery evidence can turn a recalled fact into a recently spoken fact. */
export async function prepareMemoryMentions(root: string, input: {
  recipientScope: string;
  facts: readonly MemoryMentionFact[];
  requested?: boolean;
}): Promise<MemoryMentionPreparation> {
  const facts = await getConversationDatabase(root).call<MemoryMentionPreparation["facts"]>("memoryMentions.prepare", input);
  const background = facts.filter(fact => fact.disposition === "background").map(fact => fact.text);
  if (!background.length) return { facts, context: input.facts.length
    ? "[记忆理解与提及]\n资料完整保留用于理解；只在与眼前话题有关时自然用到旧事。用户追问、纠正或当前任务需要时照常回答；昵称、情话、恋人亲密和场景动作不属于事实冷却。" : "" };
  const context = [
    "[记忆理解与提及]",
    "检索资料都可以用于理解和回答；查到过不等于已经说给对方听。",
    "只在旧事实确实贴合眼前话题时自然提起，不必为了证明记得而复述。用户追问、纠正、接续旧事或完成当前任务需要的事实，照常完整回答，不受近期提及提示限制。昵称、情话、恋人身份、调情和场景动作不属于事实冷却。",
    ...(background.length ? ["以下事实最近几轮已在同一收件范围的完整回复中出现，仅作理解背景；没有新的话题理由时避免主动重复。若当前原话需要它，仍可直接回应：", JSON.stringify(background)] : []),
  ].join("\n");
  return { facts, context };
}

/** Stage is provenance only. It never means generated text was shown or delivered. */
export async function stageMemoryMentions(root: string, turn: MemoryMentionTurn): Promise<void> {
  await getConversationDatabase(root).call("memoryMentions.stage", turn);
}
/** Desktop final successful commit. Channel callers must rely on the CTA delivered receipt instead. */
export async function confirmDesktopMemoryMentions(root: string, conversationId: string, assistantEntryId: string): Promise<void> {
  await getConversationDatabase(root).call("memoryMentions.confirmDesktop", { conversationId, assistantEntryId });
}
