import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ root: "", listSessions: vi.fn(async () => [] as unknown[]) }));
vi.mock("./chats-store", () => ({ getRootDir: () => mocks.root, listSessions: mocks.listSessions }));
beforeEach(() => { vi.resetModules(); mocks.root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-sidebar-async-")); mocks.listSessions.mockReset().mockResolvedValue([]); });
afterEach(() => fs.rmSync(mocks.root, { recursive: true, force: true }));

describe("sidebar with asynchronous conversation storage", () => {
  it("discovers newly bound folders during the same process without replacing the first project", async () => {
    const store = await import("./sidebar-organization-store");
    const a = path.join(mocks.root, "project-a");
    const b = path.join(a, "nested-project");
    mocks.listSessions.mockResolvedValue([{ id: "a", mode: "work", workspaceRoot: a }]);
    const first = await store.getSnapshot();
    mocks.listSessions.mockResolvedValue([{ id: "a", mode: "work", workspaceRoot: a }, { id: "b", mode: "work", workspaceRoot: b }]);
    const second = await store.getSnapshot();
    expect(second.projects.map(project => project.workspaceRoot)).toEqual([a, b]);
    expect(second.projectOrder[0]).toBe(first.projectOrder[0]);
    expect((await store.getSnapshot()).revision).toBe(second.revision);
    vi.resetModules();
    expect((await (await import("./sidebar-organization-store")).getSnapshot()).projects).toEqual(second.projects);
  });

  it("keeps hidden projects hidden while discovering new folders, and explicit selection restores only the chosen project", async () => {
    const store = await import("./sidebar-organization-store");
    const a = path.join(mocks.root, "a"), b = path.join(mocks.root, "b");
    mocks.listSessions.mockResolvedValue([{ id: "a", mode: "work", workspaceRoot: a }]);
    const first = await store.getSnapshot();
    await store.applyDraft(first.revision, { ...first, projects: first.projects.map(project => ({ ...project, hidden: true })) });
    mocks.listSessions.mockResolvedValue([{ id: "a", mode: "work", workspaceRoot: a }, { id: "b", mode: "code", workspaceRoot: b }]);
    const second = await store.getSnapshot();
    expect(second.projects[0]).toMatchObject({ hidden: true });
    expect(second.projects).toHaveLength(2);
    const restored = await store.registerProject(a);
    expect(restored.projects).toHaveLength(2);
    expect(restored.projects[0]).toMatchObject({ hidden: false, id: first.projects[0].id });
    expect(restored.projectOrder).toEqual(second.projectOrder);
  });

  it("persists an empty project and deduplicates equivalent paths across restart", async () => {
    const store = await import("./sidebar-organization-store");
    const directory = path.join(mocks.root, "chosen");
    const first = await store.registerProject(directory);
    const alternative = process.platform === "win32" ? directory.toUpperCase().replace(/\\/g, "/") + "/" : directory + "/";
    const again = await store.registerProject(alternative);
    expect(again).toEqual(first);
    expect(again.projects).toHaveLength(1);
    vi.resetModules();
    expect(await (await import("./sidebar-organization-store")).getSnapshot()).toEqual(first);
  });

  it("does not publish an empty project when persisting it fails", async () => {
    const store = await import("./sidebar-organization-store");
    const before = await store.getSnapshot();
    fs.mkdirSync(path.join(mocks.root, "sidebar-organization.json"));
    await expect(store.registerProject(path.join(mocks.root, "failure"))).rejects.toThrow();
    expect(await store.getSnapshot()).toEqual(before);
  });
  it("waits for initialization before reading the snapshot", async () => {
    const store = await import("./sidebar-organization-store");
    expect(await store.getSnapshot()).toMatchObject({ version: 1, projects: [], groups: [] });
  });
  it("only accepts one concurrent draft for a revision", async () => {
    const store = await import("./sidebar-organization-store");
    const current = await store.getSnapshot();
    const first = { ...current, groups: [{ id: "g1", title: "first", color: "#000000" }], topLevelOrder: [{ type: "group" as const, groupId: "g1" }] };
    const second = { ...current, groups: [{ id: "g2", title: "second", color: "#000000" }], topLevelOrder: [{ type: "group" as const, groupId: "g2" }] };
    const results = await Promise.all([store.applyDraft(current.revision, first), store.applyDraft(current.revision, second)]);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toMatchObject({ ok: false, reason: "conflict" });
    expect((await store.getSnapshot()).groups.map(group => group.id)).toEqual(["g1"]);
  });
});
