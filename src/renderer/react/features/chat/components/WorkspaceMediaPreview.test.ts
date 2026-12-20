// @vitest-environment jsdom
import { createElement, act } from "react";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./ChatMessageList", () => ({ MarkdownContent: ({ content }: { content: string }) => createElement("div", null, content) }));
vi.mock("antd", () => ({
  Tree: {}, Modal: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? createElement("dialog", null, children) : null,
}));

import { FilePreviewContent } from "./FileTreePanel";
import { ReviewPanel } from "./ReviewPanel";
import { FileLinkContext } from "./FileLinkContext";
import { readDelimitedPreview } from "./DelimitedPreview";

let host: HTMLDivElement;
let root: Root;
const read = vi.fn();
const image = { ok: true, media: { mime: "image/jpeg", base64: "/9j/4A==" }, size: 4 };
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("workspaceFiles", { read });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  read.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(relPath: string, active = true) {
  await act(async () => root.render(createElement(FilePreviewContent, { sessionId: "s", relPath, active })));
}

describe("Harness 工作区预览", () => {
  it("JPG 使用图片解码器，能缩放、旋转和全屏，切换到后台释放媒体", async () => {
    read.mockResolvedValue(image);
    await render("图片/照片.JPG");
    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("data:image/jpeg;base64,/9j/4A==");
    expect(img.alt).toBe("照片.JPG");
    Object.defineProperties(img, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
    await act(async () => { img.dispatchEvent(new Event("load")); });
    expect(host.textContent).toContain("400 × 300 px");
    const stage = host.querySelector<HTMLElement>(".cy-media-image__stage")!;
    for (const key of ["+", "r"]) await act(async () => { stage.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    expect(img.style.width).toBe("500px");
    expect(img.style.transform).toContain("rotate(90deg)");
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-media-image__actions button:last-child")!.click());
    expect(host.querySelector("dialog img")).not.toBeNull();
    await render("图片/照片.JPG", false);
    expect(host.querySelector("img")).toBeNull();
    await render("图片/照片.JPG");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("切换文件后丢弃晚到的读取，损坏和读取失败都能重新载入", async () => {
    let finish!: (result: unknown) => void;
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(image)
      .mockResolvedValueOnce({ ok: true, media: { mime: "audio/wav", base64: "UklGRg==" }, size: 4 });
    await render("old.png");
    await render("new.jpg");
    await act(async () => finish(image));
    expect(host.querySelector("img")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-file-preview__retry")!.click());
    expect(host.querySelector("img")!.alt).toBe("new.jpg");
    await act(async () => { host.querySelector("img")!.dispatchEvent(new Event("error")); });
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-file-preview__retry")!.click());
    expect(host.querySelector("audio")?.controls).toBe(true);
    expect(host.querySelector("audio")?.autoplay).toBe(false);
  });

  it("只显示经消毒的 SVG 图像，源码作为文本保留", async () => {
    const content = '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="6"><script>bad()</script><rect onclick="bad()"/></svg>';
    read.mockResolvedValueOnce({ ok: true, content, size: content.length });
    await render("unsafe.svg");
    const src = decodeURIComponent(host.querySelector("img")!.src);
    expect(src).toContain("<rect");
    expect(src).not.toMatch(/bad\(|onclick|<script>/);
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-file-preview__md-btn:last-child")!.click());
    expect(host.querySelector("pre")?.textContent).toContain("<script>bad()</script>");
    expect(host.querySelector("script")).toBeNull();
  });

  it("Office 以纯文本显示，可切换工作表，旧格式保留系统操作", async () => {
    const shellFile = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("chatStore", { shellFile });
    read.mockResolvedValueOnce({ ok: true, content: "", size: 200, document: {
      kind: "word", sections: [{ blocks: [{ kind: "heading", text: "标题" }, { kind: "paragraph", text: "<b>字面值</b>" }] }],
    } }).mockResolvedValueOnce({ ok: true, content: "", size: 250, document: {
      kind: "sheets", truncated: true, sections: ["摘要", "详细"].map(title => ({
        title, blocks: [{ kind: "table", rows: [[title]] }],
      })),
    } }).mockResolvedValueOnce({ ok: false, code: "BINARY" });
    await render("报告.docx");
    expect(host.querySelector("h3")?.textContent).toBe("标题");
    expect(host.querySelector("p")?.textContent).toBe("<b>字面值</b>");
    expect(host.querySelector("b")).toBeNull();
    await render("表格.xlsx");
    const select = host.querySelector("select")!;
    expect(host.querySelector("td")?.textContent).toBe("摘要");
    await act(async () => { select.value = "1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector("td")?.textContent).toBe("详细");
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    await render("旧版.doc");
    expect(host.querySelector("pre, table, article")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-workspace-file-actions button")!.click());
    expect(shellFile).toHaveBeenCalledWith("s", "旧版.doc", "open");
  });

  it("无文件变动时也能明确验收本轮，消息渲染和重复点击不重复提交", async () => {
    const getMessageReview = vi.fn().mockResolvedValue({
      snapshot: null, delivery: { status: "pending", contractId: "c1", expectedRevision: 5 },
    });
    let finish!: (value: unknown) => void;
    const confirmDelivery = vi.fn().mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.stubGlobal("review", { getMessageReview, confirmDelivery });
    await act(async () => root.render(createElement(ReviewPanel, { runId: "r", conversationId: "s" })));
    expect(getMessageReview).toHaveBeenCalledExactlyOnceWith("r", "s");
    const button = host.querySelector<HTMLButtonElement>(".cy-review-delivery button")!;
    expect(button.textContent).toContain("确认验收");
    expect(confirmDelivery).not.toHaveBeenCalled();
    await act(async () => { button.click(); button.click(); });
    expect(button.disabled).toBe(true);
    expect(confirmDelivery).toHaveBeenCalledExactlyOnceWith({ runId: "r", conversationId: "s", contractId: "c1", expectedRevision: 5 });
    await act(async () => finish({ ok: true }));
    expect(host.textContent).toContain("已验收");
    expect(host.querySelector("button")).toBeNull();
    await act(async () => root.render(createElement(ReviewPanel, { runId: "r", conversationId: "other" })));
    expect(host.textContent).not.toContain("已验收");
  });

  it("验收回执丢失只重读当前状态，不重发确认", async () => {
    const getMessageReview = vi.fn()
      .mockResolvedValueOnce({ snapshot: null, delivery: { status: "pending", contractId: "c", expectedRevision: 1 } })
      .mockResolvedValueOnce({ snapshot: null, delivery: { status: "confirmed" } });
    const confirmDelivery = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("review", { getMessageReview, confirmDelivery });
    await act(async () => root.render(createElement(ReviewPanel, { runId: "r", conversationId: "s" })));
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-review-delivery button")!.click());
    expect(getMessageReview).toHaveBeenCalledTimes(2);
    expect(confirmDelivery).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("已验收");
  });

  it("版本冲突后必须再次点击才能确认新合同，验收和文件审查共用读取", async () => {
    const snapshot = { files: [{ kind: "created", oldPath: "", newPath: "report.md", additions: 1, deletions: 0 }] };
    const getMessageReview = vi.fn()
      .mockResolvedValueOnce({ snapshot, delivery: { status: "pending", contractId: "c", expectedRevision: 1 } })
      .mockResolvedValueOnce({ snapshot, delivery: { status: "pending", contractId: "c", expectedRevision: 2 } });
    const confirmDelivery = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    vi.stubGlobal("review", { getMessageReview, confirmDelivery });
    await act(async () => root.render(createElement(ReviewPanel, { runId: "r", conversationId: "s" })));
    const click = () => act(async () => host.querySelector<HTMLButtonElement>(".cy-review-delivery button")!.click());
    expect(host.querySelector(".cy-review-panel__header")).not.toBeNull();
    expect(getMessageReview).toHaveBeenCalledOnce();
    await click();
    expect(host.textContent).toContain("未能确认");
    expect(confirmDelivery).toHaveBeenCalledOnce();
    await click();
    expect(confirmDelivery).toHaveBeenLastCalledWith({ runId: "r", conversationId: "s", contractId: "c", expectedRevision: 2 });
    expect(host.textContent).toContain("已验收");
  });

  it("回复的已更改文件可以右键打开、定位、取消，左键仍看差异，已删除项仅能定位", async () => {
    const shellFile = vi.fn().mockResolvedValue({ ok: true });
    const inspect = vi.fn();
    vi.stubGlobal("chatStore", { shellFile });
    vi.stubGlobal("review", { get: async () => ({ files: [
      { kind: "renamed", oldPath: "a.docx", newPath: "C:\\work\\报告 1.docx", additions: 0, deletions: 0 },
      { kind: "deleted", oldPath: "b.txt", newPath: "b.txt", additions: 0, deletions: 1 },
    ] }) });
    await act(async () => root.render(createElement(FileLinkContext.Provider,
      { value: { sessionId: "s", workspaceRoot: "C:/work" } },
      createElement(ReviewPanel, { runId: "r", onOpenInspector: inspect }))));
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-review-panel__header")!.click());
    const [row, deleted] = host.querySelectorAll<HTMLButtonElement>(".cy-review-panel__file-item");
    const open = async (item: HTMLButtonElement) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 33, clientY: 12 });
      await act(async () => { item.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    };
    const actions = await open(row);
    expect(actions.slice(0, 2).map(item => item.textContent)).toEqual(["用默认应用打开", "打开文件所在位置"]);
    await act(async () => actions[0].click());
    expect(shellFile).toHaveBeenLastCalledWith("s", "报告 1.docx", "open");
    expect(document.querySelector('[role="menu"]')).toBeNull();
    const again = await open(row);
    await act(async () => again[1].click());
    expect(shellFile).toHaveBeenLastCalledWith("s", "报告 1.docx", "reveal");
    const removed = await open(deleted);
    expect(removed[0].textContent).toBe("打开文件所在位置");
    expect(removed.some(item => item.textContent === "用默认应用打开")).toBe(false);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(inspect).not.toHaveBeenCalled();
    await act(async () => row.click());
    expect(inspect).toHaveBeenCalledWith("r", 0, "C:\\work\\报告 1.docx");
  });

  it("CSV/TSV 按有界文本解析，保留引用、换行和双引号，绝不运行公式", async () => {
    expect(readDelimitedPreview('\ufeffa,"b""c","d\r\ne"\r\n1,2,', ",").rows)
      .toEqual([["a", 'b"c', "d\r\ne"], ["1", "2", ""]]);
    expect(readDelimitedPreview('"a', ",").invalid).toBe(true);
    expect(readDelimitedPreview("a,b\n".repeat(300), ",").truncated).toBe(true);
    expect(readDelimitedPreview("a,".repeat(500), ",").rows[0]).toHaveLength(40);
    read.mockResolvedValueOnce({ ok: true, content: "=1+1\t<img src=x>", size: 16 });
    await render("data.tsv");
    expect(host.querySelector("td")?.textContent).toBe("=1+1");
    expect(host.querySelector("img")).toBeNull();
  });
});
