import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as chatsStore from "../chats/chats-store";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { loadSummaryMemoryContext } from "./summary-memory-context";
import { buildMemoryCompatibilityContext } from "./memory-compatibility-context";
import { archiveSummaryChapter } from "./summary-memory-chapters";
import { readSummaryFile, writeSummaryFileAtomic } from "./summary-memory-store";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { getSummaryRetrievalIndex } from "./summary-retrieval-index";
import { summaryIndexScope } from "./summary-index-query";
import { setMemoryMode } from "./memory-mode";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root } }));
vi.mock("./memory-store", () => ({ memoryStore: { load: async () => ({ l2: [], forgetting: { sourceKeys: [] } }) } }));
vi.mock("./memory-episode-recall", () => ({ readMemoryEpisodes: async () => [] }));
vi.mock("./wiki-memory-health", () => ({ canReadWikiMemory: () => false }));

beforeEach(async () => {
  fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-index-recall-"));
  setMemoryMode("summary");
});
afterEach(async () => {
  await getSummaryRetrievalIndex(fixture.root).dispose();
  await getConversationDatabase(fixture.root).close();
  vi.restoreAllMocks();
  setMemoryMode("off");
  await fs.rm(fixture.root, { recursive: true, force: true });
});

async function source(id: string, text: string) {
  const db = getConversationDatabase(fixture.root);
  const userTurnId = "turn-1", userEntryId = "user:v1:turn-1:r1", assistantEntryId = "answer-1";
  await db.call("transcript.append", id, { id: userEntryId, kind: "user", turnId: userTurnId, revision: 1,
    at: 1_795_000_000_000, payload: { text } });
  await db.call("transcript.append", id, { id: assistantEntryId, kind: "assistant", turnId: "reply-1",
    at: 1_795_000_000_001, payload: { role: "assistant", content: "好，继续。" } });
  return { conversationId: id, userTurnId, userEntryId, assistantEntryId };
}
async function workChapter(workspaceRoot?: string, fact = "银杉项目使用蓝色量筒。") {
  const { id } = await chatsStore.createSession({ mode: "work", title: "临时验收项目" });
  if (workspaceRoot) await chatsStore.setWorkspaceBinding(id, { workspaceRoot, displayName: path.basename(workspaceRoot), boundAt: 1 });
  const session = await chatsStore.getSessionRecord(id);
  const paths = resolveSummaryMemoryPaths({ conversationId: id, userDataRoot: fixture.root, session });
  const provenance = await source(id, fact);
  const allowedRoot = workspaceRoot ?? fixture.root;
  await writeSummaryFileAtomic(paths.sessionPath, fact, 800, allowedRoot, undefined, [provenance]);
  await archiveSummaryChapter({ summaryPath: paths.sessionPath, allowedRoot,
    file: await readSummaryFile(paths.sessionPath, 800, allowedRoot), shouldCommit: () => true });
  await writeSummaryFileAtomic(paths.sessionPath, "近期讨论了午饭。", 800, allowedRoot, undefined, [provenance]);
  return { id, paths, provenance };
}
const query = "银杉项目用什么量筒？";
const recall = (id: string) => loadSummaryMemoryContext({ conversationId: id, userDataRoot: fixture.root,
  getSessionRecord: chatsStore.getSessionRecord, recallPlan: buildRecallQueryPlan({ query }) });

it("recalls unbound Work chapters locally without adding them to another Chat", async () => {
  const work = await workChapter();
  expect((await recall(work.id)).runtimeContext).toContain("蓝色量筒");
  const chat = await chatsStore.createSession({ mode: "chat" });
  expect(await buildMemoryCompatibilityContext({ mode: "summary", conversationId: chat.id, query })).not.toContain("蓝色量筒");
}, 30_000);

it("releases the old workspace on rebinding and only recalls the currently bound project", async () => {
  const a = path.join(fixture.root, "project-a"), b = path.join(fixture.root, "project-b");
  await fs.mkdir(a); await fs.mkdir(b);
  const first = await workChapter(a), second = await workChapter(b, "银杉项目使用紫色量筒。");
  await writeSummaryFileAtomic(second.paths.workspacePath!, "银杉项目使用紫色量筒。", 1200, b, undefined, [second.provenance]);
  expect((await recall(first.id)).runtimeContext).toContain("蓝色量筒");
  const release = vi.spyOn(getSummaryRetrievalIndex(fixture.root), "releaseScope");
  await chatsStore.setWorkspaceBinding(first.id, { workspaceRoot: b, displayName: "B", boundAt: 2 });
  expect(release).toHaveBeenCalledWith(summaryIndexScope(fixture.root, a).key);
  const current = await recall(first.id);
  expect(current.runtimeContext).toContain("紫色量筒");
  expect(current.runtimeContext).not.toContain("蓝色量筒");
  await chatsStore.clearWorkspaceBinding(first.id);
  expect(release).toHaveBeenCalledWith(summaryIndexScope(fixture.root, b).key);
  expect((await recall(first.id)).runtimeContext).not.toMatch(/蓝色量筒|紫色量筒/u);
}, 30_000);

it("drops workspace text if the binding is removed during the recall", async () => {
  const workspaceRoot = path.join(fixture.root, "project-race");
  await fs.mkdir(workspaceRoot);
  const work = await workChapter(workspaceRoot);
  let reads = 0;
  const result = await loadSummaryMemoryContext({ conversationId: work.id, userDataRoot: fixture.root,
    recallPlan: buildRecallQueryPlan({ query }), getSessionRecord: async id => {
      if (++reads === 2) await chatsStore.clearWorkspaceBinding(id);
      return chatsStore.getSessionRecord(id);
    } });
  expect(reads).toBe(2);
  expect(result.runtimeContext).toBe("");
  expect(result.recalledSummaryTexts).toEqual([]);
}, 30_000);

it("rejects a forged index row whose valid-looking path does not belong to its conversation", async () => {
  const old = await chatsStore.createSession({ mode: "chat" });
  const current = await chatsStore.createSession({ mode: "chat" });
  const fact = "银杉项目使用错误归属量筒。";
  const provenance = await source(old.id, fact);
  const scope = summaryIndexScope(fixture.root);
  const index = getSummaryRetrievalIndex(fixture.root);
  await index.start([scope]); await index.settle();
  const forged = path.join(scope.rootPath, `${"f".repeat(64)}.md`);
  await writeSummaryFileAtomic(forged, fact, 800, fixture.root, undefined, [provenance]);
  await index.settle();
  // The derivative database is deliberately inconsistent with path ownership.
  await getConversationDatabase(fixture.root).call("summaryIndex.upsertBatch", { scope, documents: [{
    filePath: forged, summaryPath: forged, kind: "summary", conversationId: old.id, content: fact,
    contentHash: "a".repeat(64), mtimeMs: Date.now(), size: Buffer.byteLength(fact),
  }] });
  expect(await buildMemoryCompatibilityContext({ mode: "summary", conversationId: current.id, query })).not.toContain("错误归属量筒");
}, 30_000);

it("drops compatible workspace recall when the binding changes before publication", async () => {
  const workspaceRoot = path.join(fixture.root, "compat-project-race");
  await fs.mkdir(workspaceRoot);
  const work = await workChapter(workspaceRoot);
  const original = chatsStore.getSessionRecord;
  let reads = 0;
  vi.spyOn(chatsStore, "getSessionRecord").mockImplementation(async id => {
    if (id === work.id && ++reads === 2) await chatsStore.clearWorkspaceBinding(id);
    return original(id);
  });
  setMemoryMode("vector");
  const result = await buildMemoryCompatibilityContext({ mode: "vector", conversationId: work.id, query, workspaceRoot });
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(result).not.toContain("蓝色量筒");
}, 30_000);
