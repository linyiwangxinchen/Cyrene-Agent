import { buildPersonaContractPrompt } from "../persona/persona-spec";
import { buildRelationshipContext } from "../relationship/relationship-log";
import { buildAlwaysOnContext, buildVectorMemoryContext } from "../orchestrator";
import { resolveChatContextTimezone } from "../chat-time-context";
import { getDateLocale } from "../locale-context";
import { loadPromptFile } from "../prompts/prompt-loader";
import { loadUserProfile } from "../settings-store";
import { getMemoryModeVersion, isMemoryEnabled } from "../memory/memory-mode";
import { buildRecallQueryPlan, chatRecallFocus } from "../memory/recall-query-plan";

/**
 * 通话共享人设与记忆，使用专用口语约定。
 */
export async function buildCallSystemPrompt(
  userText: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<string> {
  const userTz = resolveChatContextTimezone(loadUserProfile().timezone);
  const previous = messages.at(-1)?.role === "user" && messages.at(-1)?.content === userText
    ? messages.slice(0,-1) : messages;
  const window = previous.slice(-8);
  const focus = chatRecallFocus(userText, window.filter(m=>m.role==="user").map(m=>m.content));
  const version = getMemoryModeVersion();
  let alwaysOnContext = "";
  try { alwaysOnContext = await buildAlwaysOnContext(userText, messages, isMemoryEnabled() && !focus.quiet); } catch { /* optional */ }

  // 和 Chat 共用来源核验、日期范围与更正过滤。通话从不引入其他房间的消息或桌面手稿。
  let memoryInjection = "";
  if (isMemoryEnabled() && !focus.paused && focus.semanticQuery.trim()) {
    const plan = buildRecallQueryPlan({ query: focus.subject, topicHint: focus.topicHint, timeZone: userTz,
      rejectedTerms: focus.rejectedTerms, correctionAnchors: focus.correctionAnchors, recentVisible: window.map(m=>m.content) });
    try { memoryInjection = await buildVectorMemoryContext(focus.semanticQuery, plan, userTz); } catch { /* optional */ }
  }
  const relationshipContext = focus.reset && focus.paused ? "" :
    await buildRelationshipContext("call", true, userText, !focus.quiet, false);
  const current = version === getMemoryModeVersion();
  const localTime = new Intl.DateTimeFormat(getDateLocale(), {
    timeZone: userTz,
    year: "numeric", month: "2-digit", day: "2-digit", weekday: "long",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());

  return [
    buildPersonaContractPrompt(),
    `用户当地时间：${localTime}（${userTz}）`,
    current && alwaysOnContext,
    current && isMemoryEnabled() && memoryInjection,
    current && relationshipContext,
    loadPromptFile("soul.md"),
    loadPromptFile("phone_identity.md"),
    loadPromptFile("phone_system.md"),
    loadPromptFile("phone_style.md"),
  ].filter(Boolean).join("\n\n---\n\n");
}
