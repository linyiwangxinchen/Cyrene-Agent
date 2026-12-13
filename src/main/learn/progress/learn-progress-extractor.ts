/** 学习结束后由主模型提取本轮进度。提取失败不阻塞对话。 */

import type { ChatMessage, ChatVendorAdapter } from "../../orchestrator/vendors/types";
import type { VendorConfig } from "../../orchestrator/vendors/types";
import { requestText } from "../../orchestrator/vendors/text-request";
import { resolveModelRequestTimeoutMs } from "../../orchestrator/config/model-timeout";
import { getTimeoutSettings } from "../../timeout-manager";
import { extractJsonCandidates } from "../../orchestrator/structured-output/json-candidates";
import type { QuizAnswerResult } from "../../../shared/pop-quiz";
import type { LearnProgressUpdate } from "./learn-progress-types";

const EXTRACTOR_PROMPT = `你是一个学习进度追踪助手。根据以下对话，提取学习进度增量。

用户和 AI 助手刚完成了一轮教学对话。你需要判断这轮对话是否带来了有实质意义的学习进展，
如果是，提取相关的进度信息。

返回 JSON 格式：
{
  "hasMeaningfulChange": true,
  "topic": "正在学习的大主题（如 \"Transformer 架构\"）",
  "section": "当前具体章节或知识点（如 \"Self-Attention\"）",
  "masteryDelta": 10,
  "status": "learning",
  "unresolvedQuestionsAdded": ["用户刚提出的未解决问题"],
  "unresolvedQuestionsResolved": ["本回合已解决的问题"],
  "nextStep": "建议的下一步学习方向"
}

规则：
- 如果只是闲聊，没有实质学习进展，hasMeaningfulChange 设为 false
- masteryDelta 范围 -100 到 100，表示知识掌握度变化
- status 可选值：learning（学习中）、reviewing（复习中）、mastered（已掌握）
- 不要编造信息，只提取对话中确实出现的
- 若对话附带「本轮抽查实测数据」：这是已判分的确定事实，优先级高于对话推断——
  答错的知识点必须体现为负向 masteryDelta 并加入 unresolvedQuestionsAdded（描述里带上"抽查答错"）；
  答对的知识点可给正向 masteryDelta；简答题"待讲评"不算答对也不算答错，按讲评内容判断；
  这类轮次 hasMeaningfulChange 通常应为 true
`;

export interface ProgressExtractDeps {
  adapter: ChatVendorAdapter;
  cfg: VendorConfig;
  systemPrompt: string;
  userMessage: string;
  assistantMessage: string;
  modelId?: string;
  /** 本轮 pop_quiz 抽查的实测作答（已本地判分）；跳过的抽查不进来。 */
  quizEvidence?: QuizAnswerResult[];
}

/** 把实测作答压成给提取模型的紧凑文本：知识点 + 判分 + 原始作答证据。 */
export function formatQuizEvidence(evidence: QuizAnswerResult[]): string {
  return evidence
    .map((item) => {
      const answer = Array.isArray(item.userAnswer)
        ? `[${item.userAnswer.join(",")}]`
        : String(item.userAnswer);
      const verdict = item.grading === "correct"
        ? "答对"
        : item.grading === "incorrect"
          ? `答错（作答 ${answer}）`
          : "简答待讲评";
      return `- 知识点「${item.learningObjective}」：${verdict}`;
    })
    .join("\n");
}

/**
 * 从一轮教学对话中提取进度增量。
 * 失败返回 null，不抛异常。
 */
export async function extractProgress(
  deps: ProgressExtractDeps,
): Promise<LearnProgressUpdate | null> {
  try {
    // 抽查实测数据是用户侧的客观作答记录，拼在用户消息后面，让提取模型优先采信
    const userContent = deps.quizEvidence && deps.quizEvidence.length > 0
      ? deps.userMessage + "\n\n【本轮抽查实测数据】\n" + formatQuizEvidence(deps.quizEvidence)
      : deps.userMessage;

    const messages: ChatMessage[] = [
      {
        role: "system",
        content: deps.systemPrompt + "\n\n" + EXTRACTOR_PROMPT,
      },
      {
        role: "user",
        content: userContent,
      },
      {
        role: "assistant",
        content: deps.assistantMessage,
      },
    ];

    const parsed = await requestText({
      adapter: deps.adapter, config: deps.cfg, request: { messages },
      timeoutMs: resolveModelRequestTimeoutMs(getTimeoutSettings()),
    });
    if (parsed.refusal || parsed.finishReason === "length" || !parsed.text?.trim()) return null;

    // 优先尝试 structuredValue，失败则从 text 提取 JSON
    if (parsed.structuredValue) {
      return validateUpdate(parsed.structuredValue);
    }

    const candidates = extractJsonCandidates(parsed.text);
    if (candidates.length > 0) {
      return validateUpdate(candidates[0].value);
    }

    return null;
  } catch (err) {
    console.warn("[LearnProgress] 进度提取失败", err instanceof Error ? err.name : "request_failed");
    return null;
  }
}

function validateUpdate(raw: unknown): LearnProgressUpdate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  return {
    hasMeaningfulChange: obj.hasMeaningfulChange === true,
    topic: typeof obj.topic === "string" ? obj.topic : undefined,
    section: typeof obj.section === "string" ? obj.section : undefined,
    masteryDelta: typeof obj.masteryDelta === "number" ? obj.masteryDelta : undefined,
    status: ["learning", "reviewing", "mastered"].includes(String(obj.status))
      ? (obj.status as "learning" | "reviewing" | "mastered")
      : undefined,
    unresolvedQuestionsAdded: Array.isArray(obj.unresolvedQuestionsAdded)
      ? obj.unresolvedQuestionsAdded.filter((q) => typeof q === "string")
      : undefined,
    unresolvedQuestionsResolved: Array.isArray(obj.unresolvedQuestionsResolved)
      ? obj.unresolvedQuestionsResolved.filter((q) => typeof q === "string")
      : undefined,
    nextStep: typeof obj.nextStep === "string" ? obj.nextStep : undefined,
  };
}
