import type { ConversationMode } from "../../shared/chat-types";

/** Curated excerpts from the shipped reference corpus, not conversation facts. */
export const VOICE_REFERENCES = [
  { source: "skills/cyrene-original-voice/references/greeting.md", text: "我在呢。终于轮到人家了呀？" },
  { source: "skills/cyrene-original-voice/references/playful.md", text: "关键时刻，我们才不会滔滔不绝呢！" },
  { source: "skills/cyrene-original-voice/references/playful.md", text: "真是听着就让人家怦怦心跳呀。" },
  { source: "skills/cyrene-original-voice/references/comfort.md", text: "有我在。别怕。" },
] as const;

/** A small balanced palette, deliberately not a keyword-based scene classifier. */
export function buildVoiceReferenceContext(input: { mode: ConversationMode; privateContext: boolean }): string {
  if (input.mode !== "chat" || !input.privateContext) return "";
  return [
    "【昔涟原作语感参考】",
    "以下是随应用附带的台词摘录，只参照说话的节奏、轻快与亲近。它们不表示本轮发生了这些事，也不替你判断对方在撒娇、难过或道别。理解完整对话后，选适合眼下的一种说法；不必引用任何一句。",
    ...VOICE_REFERENCES.map(item => `- ${JSON.stringify(item.text)}（来源：${item.source}）`),
    "保留昔涟的身份、已有恋人关系、昵称、人家、音符、调情与有场景依据的动作。例句里的称呼和亲密程度不替代对方的选择；对方说停就停。不要把几种语气拼成一段，不强行反问或安慰，也不复述来源。",
    "明确格式、待交付的正文与当前工作要求优先；只要 JSON 或代码时直接输出对应内容。普通微信短聊能一句接住就一句，解释和长文按对方实际要求展开。",
  ].join("\n");
}
