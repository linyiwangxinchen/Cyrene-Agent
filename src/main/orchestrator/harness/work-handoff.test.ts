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

it("keeps constraints from the middle and older changes and distinguishes them from later updates", () => {
  const note = new WorkHandoff([{role:"user",content:"整理文档。" + "已有材料。".repeat(120) + "只限本地，禁止上传。" + "资料说明。".repeat(90) + "输出报告。"}]);
  for (const edit of ["不可覆盖原件。", "增加表格", "合并重复行", "用中文"]) note.adjust(edit);
  expect(project(note)?.content).toMatch(/禁止上传.*不可覆盖原件.*增加表格.*合并重复行.*用中文/u);
});

it("retains a later restriction in one unpunctuated brief and degrades under a tight budget",()=>{
  const goal="只能在副本处理"+"说明".repeat(192)+"禁止上传"+"其他内容".repeat(100);
  expect(project(new WorkHandoff([{role:"user",content:goal}]),[],800)?.content).toContain("禁止上传");
  const handoff=new WorkHandoff([{role:"user",content:"分析"}]);
  for(let i=1;i<=7;i++)handoff.adjust("不要改动第"+i+"份"+"材料".repeat(50));
  const note=project(handoff,[],320);
  expect(note?.content).toContain("第7份");
  expect(String(note?.content).length).toBeLessThanOrEqual(320);
});
