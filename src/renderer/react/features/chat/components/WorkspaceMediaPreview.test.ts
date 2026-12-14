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
