import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanionWorldSuggestion, CompanionWorldSuggestionResult } from "../../shared/companion";
import { IPC } from "../../shared/ipc-channels";
import { RelationshipLogStore } from "../relationship/relationship-log-core";
import { XilianWorldStore } from "../xilian-world/world-store";
import { registerCompanionIpc } from "./companion-ipc";

const mocks = vi.hoisted(() => ({ dataDir: "" }));
vi.mock("electron", () => ({ app: { getPath: () => mocks.dataDir, getAppPath: () => mocks.dataDir } }));
vi.mock("../channels/conversation-binding-store", () => ({
  isGroupBoundConversation: (id: string) => id === "bound-group",
}));
vi.mock("../chats/chats-store", () => ({
  getSession: async (id: string) => {
    if (id === "missing") return null;
    return {
      id,
      mode: id === "work" ? "work" : "chat",
      purpose: id === "proactive" ? "proactive-chat" : undefined,
      messages: id === "group-history" ? [{ channelSource: { chatType: "group" } }] : [],
    };
  },
  getSessionRecord: vi.fn(),
}));

describe("private world suggestions over companion IPC", () => {
  let handlers: Map<string, (...args: any[]) => unknown>;
  const input = { conversationId: "chat-a", id: "first-suggestion", title: "挑一个画面", intent: "挑一处想画的角落，记下光线和颜色" };
  const invoke = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as Promise<T>;
  const add = (value: unknown = input) => invoke<CompanionWorldSuggestionResult>(IPC.COMPANION_WORLD_SUGGESTION_ADD, value);
  const list = (conversationId: string) => invoke<CompanionWorldSuggestion[]>(IPC.COMPANION_WORLD_SUGGESTIONS_GET, conversationId);
  const withdraw = (conversationId: string, id: string) => invoke<CompanionWorldSuggestion | null>(IPC.COMPANION_WORLD_SUGGESTION_WITHDRAW, conversationId, id);
  const worldFile = () => path.join(mocks.dataDir, "amphoreus-world.json");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T08:00:00Z"));
    mocks.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-world-suggestion-"));
    handlers = new Map();
    registerCompanionIpc({
      handle: (id, handler) => { handlers.set(id, handler); },
      on() {},
      removeHandler() {},
      dispose() {},
    }, new RelationshipLogStore(path.join(mocks.dataDir, "relationship-log.json")));
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(mocks.dataDir, { recursive: true, force: true });
  });

  it("validates data and rejects unavailable, group-bound, historical group and non-Chat sessions", async () => {
    for (const conversationId of ["missing", "bound-group", "group-history", "work", "proactive"]) {
      await expect(add({ ...input, conversationId })).rejects.toThrow("只有普通私聊");
      await expect(list(conversationId)).rejects.toThrow("只有普通私聊");
    }
    await expect(add({ ...input, title: "  " })).rejects.toThrow("有效的小事");
    await expect(add({ ...input, intent: "a".repeat(301) })).rejects.toThrow("有效的小事");
    await expect(withdraw("chat-a", "../../fake")).rejects.toThrow("无效的小事标识");
    expect(fs.existsSync(worldFile())).toBe(false);
  });

  it("retires creation and withdrawal without starting an old simulation", async () => {
    await expect(add()).resolves.toEqual({ reason: "unavailable" });
    await expect(list(input.conversationId)).resolves.toEqual([]);
    await expect(withdraw(input.conversationId, "amphoreus:personal:user:" + "0".repeat(32))).resolves.toBeNull();
    expect(fs.existsSync(worldFile())).toBe(false);
  });

  it("shares one explicitly selected task and accepts no paths through the reader IPC", async () => {
    const view = () => invoke<import("../../shared/xilian-world").XilianWorldView>(IPC.COMPANION_WORLD_GET);
    expect((await view()).amphoreus?.story?.focusPage).toBeUndefined();
    await invoke(IPC.COMPANION_WORLD_STORY_FOCUS, 29);
    expect((await view()).amphoreus?.story?.focusPage).toBe(29);
    for (const invalid of [39, 71, 1.5, "29", "../file.md", null]) {
      await expect(invoke(IPC.COMPANION_WORLD_STORY_PAGE, invalid)).resolves.toBeNull();
      if (invalid !== null) expect(() => invoke(IPC.COMPANION_WORLD_STORY_FOCUS, invalid)).toThrow();
    }
    await invoke(IPC.COMPANION_WORLD_STORY_FOCUS, null);
    expect((await view()).amphoreus?.story?.focusPage).toBeUndefined();
    expect(fs.existsSync(worldFile())).toBe(false);
  });

  it("reports unavailable when she cannot take on an action", async () => {
    const store = new XilianWorldStore(worldFile());
    store.advance();
    store.updateAmphoreus((state) => {
      for (const goal of state.residents.find((resident) => resident.id === "cyrene")!.goals) goal.status = "completed";
      return true;
    });
    await expect(add()).resolves.toEqual({ reason: "unavailable" });
    await expect(list(input.conversationId)).resolves.toEqual([]);
  });
});
