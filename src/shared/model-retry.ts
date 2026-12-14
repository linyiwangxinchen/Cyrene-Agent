import type { ModelErrorCategory } from "./model-error";

/** 仅用于当前运行的进度事件，不应进入持久化消息。 */
export interface ModelRetryStatus {
  phase: "waiting" | "attempting" | "cleared";
  retryNumber: number;
  maxRetries: number;
  delayMs?: number;
  category?: ModelErrorCategory;
  /** 只撤销本次未提交的流式草稿，已完成的工具与前几轮推理保持原样。 */
  offline?: boolean;
  discardDraft?: boolean;
  draftRoundId?: string;
  reasoningMessageId?: string;
}
