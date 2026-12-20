import { describe, expect, it, vi } from "vitest";
import { LiveMessageText, withLiveMessageText } from "./live-message-text";

describe("live candidate text", () => {
  it("only invalidates the active preview and replays its current snapshot on remount", () => {
    const patch = vi.fn();
    const publish = withLiveMessageText(patch);
    publish("s", "a", { transientText: "首帧", streaming: true });
    const text: LiveMessageText = patch.mock.calls[0][2].transientText;
    const render = vi.fn();
    const off = text.subscribe(render);
    publish("s", "a", { transientText: "首帧二帧" });
    publish("s", "a", { transientText: "首帧二帧" });
    expect(render).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledOnce();
    off();
    publish("s", "a", { transientText: "完整预览" });
    expect(render).toHaveBeenCalledOnce();
    expect(text.getSnapshot()).toBe("完整预览");
    publish("s", "a", { streaming: false, transientText: undefined, content: "终稿" });
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1][2]).toEqual({ streaming: false, transientText: undefined, content: "终稿" });
  });

  it("keeps concurrent runs and adjustment segments isolated and forwards metadata", () => {
    const patch = vi.fn();
    const first = withLiveMessageText(patch);
    const second = withLiveMessageText(patch);
    first("s1", "a", { transientText: "甲", streaming: true });
    second("s2", "a", { transientText: "乙", streaming: true });
    first("s1", "a", { transientText: "甲1" });
    second("s2", "a", { transientText: "乙1" });
    first("s1", "a", { runStage: { kind: "executing" } });
    first("s1", "a", { transientText: undefined, streaming: false });
    first("s1", "b", { transientText: "插话后", streaming: true });
    first("s1", "b", { transientText: "插话后继续" });
    expect(patch).toHaveBeenCalledTimes(5);
    expect(patch.mock.calls[0][2].transientText.getSnapshot()).toBe("甲1");
    expect(patch.mock.calls[1][2].transientText.getSnapshot()).toBe("乙1");
    expect(patch.mock.calls[2][2].runStage.kind).toBe("executing");
    expect(patch.mock.calls[4][2].transientText.getSnapshot()).toBe("插话后继续");
  });
});
