// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChannelIdentityPanel } from "./ChannelIdentityPanel";
import type { ChannelIdentityApi, OwnerIdentitySnapshot } from "../../../../shared/channel-identity";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; });
it("requires explicit self confirmation, keeps dimension choices, and revokes the saved link", async () => {
  let snapshot: OwnerIdentitySnapshot = { revision: 0, candidates: [{ sessionId: "wx-self", channel: "wechat", label: "我的微信" }], links: [] };
  const api: ChannelIdentityApi = {
    list: vi.fn(async () => snapshot),
    save: vi.fn(async input => { snapshot = { ...snapshot, revision: 1, links: [{ sessionId: input.sessionId, channel: "wechat", accountId: "bot", chatId: "self", label: "我的微信", peerScope: `peer:${"a".repeat(64)}`, sharing: input.sharing, updatedAt: 1 }] }; return { ok: true }; }),
    revoke: vi.fn(async () => { snapshot = { ...snapshot, revision: 2, links: [] }; return { ok: true }; }),
  };
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(createElement(ChannelIdentityPanel, { api })));
  const button = (name: string) => [...host.querySelectorAll("button")].find(node => node.textContent === name)!;
  expect(button("确认本人并保存").disabled).toBe(true); expect(api.save).not.toHaveBeenCalled();
  await act(async () => { const select = host.querySelector("select")!; select.value = "wx-self"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  const checkbox = (name: string) => [...host.querySelectorAll("label")].find(label => label.textContent === name)!.querySelector<HTMLInputElement>("input")!;
  await act(async () => checkbox("事实记忆").click()); expect(button("确认本人并保存").disabled).toBe(true);
  await act(async () => checkbox("我确认这个私聊是我本人，允许按以上范围与桌面共享").click());
  await act(async () => button("确认本人并保存").click());
  expect(api.save).toHaveBeenCalledWith({ sessionId: "wx-self", confirmSelf: true, sharing: { facts: true, relationship: false, addressing: false, expression: false } });
  expect(host.textContent).toContain("共享：事实记忆");
  await act(async () => button("撤销本人关联").click()); expect(api.revoke).toHaveBeenCalledWith("wx-self");
  expect(host.textContent).not.toContain("共享：事实记忆");
});
