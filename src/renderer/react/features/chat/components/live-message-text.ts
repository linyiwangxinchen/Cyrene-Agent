import type { ChatMessageItem } from "./ChatMessageList";

/** 单条候选正文，只存在于当前 run 的展示层。即使气泡滚出了虚拟窗口，仍保留最新快照。 */
export class LiveMessageText {
  private readonly listeners = new Set<() => void>();

  constructor(private text: string) {}

  getSnapshot = () => this.text;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update(text: string): void {
    if (text === this.text) return;
    this.text = text;
    for (const listener of this.listeners) listener();
  }
}

type PatchMessage = (sessionId: string, messageId: string, patch: Partial<ChatMessageItem>) => void;

/** 每个控制器单独持有。首帧、过程归类和终态走正常消息更新，纯正文帧只通知当前气泡。 */
export function withLiveMessageText(patchMessage: PatchMessage): PatchMessage {
  let preview: { sessionId: string; messageId: string; text: LiveMessageText } | undefined;
  return (sessionId, messageId, patch) => {
    if (!("transientText" in patch)) return patchMessage(sessionId, messageId, patch);
    const same = preview?.sessionId === sessionId && preview.messageId === messageId;
    if (typeof patch.transientText !== "string") {
      if (same) preview = undefined;
      return patchMessage(sessionId, messageId, patch);
    }
    if (same && preview && Object.keys(patch).length === 1) {
      preview.text.update(patch.transientText);
      return;
    }
    const text = new LiveMessageText(patch.transientText);
    preview = { sessionId, messageId, text };
    patchMessage(sessionId, messageId, { ...patch, transientText: text });
  };
}
