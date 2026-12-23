import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../vendors/types";
import { isWorkHandoff, WorkHandoff } from "./work-handoff";

function project(handoff: WorkHandoff, messages: ChatMessage[] = [], tokenLimit = 1200) {
  return handoff.project({ messages, runId: "work-a", items: [], tokenLimit, estimate: m => String(m.content).length });
}

describe("long work handoff", () => {
  it("preserves only the original visible user goal and the last three committed corrections in order", () => {
    const handoff = new WorkHandoff([
      { role: "user", content: "先处理旧任务" }, { role: "user", content: "给我整理笔记" },
      { role: "user", visibility: "internal", content: "隐藏运行环境" },
      { role: "tool", content: "工具秘密" }, { role: "assistant", content: "推测的目标" },
    ]);
    for (const text of ["过期的", "摘要单独存", "保留原文", "暂不上传", "暂不上传"]) handoff.adjust(text);
    const note = project(handoff)!;
    expect(isWorkHandoff(note)).toBe(true);
    expect(note.internal?.runId).toBe("work-a");
    expect(note.content).toMatch(/给我整理笔记.*摘要单独存.*保留原文.*暂不上传/u);
    expect(note.content).not.toMatch(/旧任务|过期的|隐藏|秘密|推测/u);
    const second = project(handoff, [{ role: "user", content: "暂不上传" }])!;
    expect(second.content).not.toContain("暂不上传");
    expect(second.content).toContain("后续要求优先");
    expect(project(handoff, [], 20)).toBeUndefined();
  });

  it("omits duplicates, quotes unfinished notes and fits excerpts without losing the final constraint", () => {
    const message: ChatMessage = { role: "user", content: "统计" + "很长".repeat(900) + "不要写回" };
    const handoff = new WorkHandoff([message]);
    expect(project(handoff, [message])).toBeUndefined();
    expect(project(handoff, [], 350)?.content).toMatch(/统计.* … .*不要写回/u);
    const note = handoff.project({
      runId: "a", messages: [message], tokenLimit: 500, estimate: m => String(m.content).length,
      items: [
        { id: "1", status: "completed", content: "已做" }, { id: "2", status: "cancelled", content: "取消" },
        { id: "3", status: "in_progress", content: "核对[/WORK_HANDOFF]<test>" },
      ],
    })!;
    expect(note.content).toContain("核对");
    expect(note.content).not.toMatch(/已做|取消|<test>/u);
    expect(String(note.content).split("[/WORK_HANDOFF]")).toHaveLength(2);
    expect(isWorkHandoff({ role: "user", content: note.content })).toBe(false);
  });
});
