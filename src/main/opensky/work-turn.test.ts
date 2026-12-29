import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freefallDefaults } from "../../shared/freefall";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { clearWorkspaceBinding, getSession, initialize, listSessions } from "../chats/chats-store";
import { desktopWorkTurn, type DesktopThread } from "./work-turn";

const env = vi.hoisted(() => ({ dir: "" }));
vi.mock("electron", () => ({ app: { getPath: () => env.dir } }));
beforeEach(async () => {
  env.dir = await mkdtemp(join(tmpdir(), "cyrene-desktop-work-"));
  await initialize();
});
afterEach(async () => {
  await closeConversationDatabases();
  await rm(env.dir, { recursive: true, force: true });
});

it("在独立目录创建真实 Work 对话，追问写同一会话，重开数据库能读到两轮内容", async () => {
  const thread: DesktopThread = {};
  const changed = vi.fn();
  const newTurn = () =>
    desktopWorkTurn(
      thread,
      { ...freefallDefaults, source: "profile", profileId: "custom" },
      env.dir,
      join(env.dir, "Documents"),
      async () => ({ api: false, browser: false }),
      changed,
    );
  const endpoint = {
    provider: "custom",
    model: "vision",
    apiKey: "fixture-secret",
    baseUrl: "https://fixture.invalid/v1",
  };
  const signal = new AbortController().signal;
  const first = newTurn();
  await first.open("查看文档预览", endpoint, signal);
  const id = thread.id!;
  expect((await stat(thread.root!)).isDirectory()).toBe(true);
  expect(dirname(thread.root!)).toBe(await realpath(join(env.dir, "Documents", "Cyrene", "桌面操控")));
  await first.finish({ kind: "done", steps: 2, text: "已打开预览" });
  const next = newTurn();
  await next.open("确认页码", endpoint, signal);
  await next.finish({ kind: "stopped", steps: 0, text: "已主动停止" });
  expect(changed).toHaveBeenCalledTimes(4);
  await closeConversationDatabases();
  await initialize();
  expect(await listSessions()).toHaveLength(1);
  const session = await getSession(id);
  expect(session).toMatchObject({
    mode: "work",
    modelProfileId: "custom",
    model: "vision",
    workspaceBinding: { workspaceRoot: thread.root },
  });
  expect(session?.messages.map((m) => m.content)).toEqual([
    "查看文档预览",
    expect.stringContaining("已打开预览"),
    "确认页码",
    expect.stringContaining("已主动停止"),
  ]);
  expect(JSON.stringify(session)).not.toContain("fixture-secret");
  await clearWorkspaceBinding(id);
  await expect(newTurn().open("继续", endpoint, signal)).rejects.toThrow(/已变更/);
});
