import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root } }));
vi.mock("./memory-store", () => ({ memoryStore: { load: async () => ({ l2: [] }) } }));
import { getConversationDatabase } from "../storage/conversation-database-client";
import { filterActiveSocialAtoms } from "./memory-owner-recall";
import { createSocialAtomStore } from "../social-context/store";
import { buildPersonMemoryContext } from "../social-context/context";
import { memoryFollowupOpportunities } from "../proactive/memory-initiative";
import type { SocialAtom } from "../social-context/types";

beforeEach(() => { fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-memory-time-")); });
afterEach(async () => { await getConversationDatabase(fixture.root).close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });

it("recovers the original time of legacy memory after restart and does not reawaken an old plan", async () => {
  const now = Date.parse("2026-12-06T10:00:00+08:00");
  const sourceAt = Date.parse("2026-11-01T23:00:00+08:00");
  const database = getConversationDatabase(fixture.root);
  await database.call("transcript.append", "private", { id: "source", kind: "user", turnId: "u1", revision: 1,
    at: sourceAt, payload: { text: "明天要去看展" } });
  const atom: SocialAtom = { id: "legacy", conversationId: "private", memoryScope: "owner", type: "open_loop",
    content: "明天要去看展", evidenceQuote: "明天要去看展", evidenceTurnId: "u1", sourceEntryId: "source",
    quoteOnly: true, createdAt: now, expiresAt: now + 86_400_000, status: "active" };
  const file = path.join(fixture.root, "atoms.json");
  createSocialAtomStore(file).applyOperations("private", [{ operation: "add", atom }], now, "owner");
  const storedBefore = fs.readFileSync(file, "utf8");
  await database.close();
  const restored = createSocialAtomStore(file).listActive("private", now, "owner");
  const recalled = await filterActiveSocialAtoms(restored);
  expect(recalled).toHaveLength(1);
  expect(recalled[0]).toMatchObject({ createdAt: now, sourceAt });
  expect(buildPersonMemoryContext(recalled, "看展", { now, timezone: "Asia/Shanghai" }).contextBlock)
    .toContain("提及：2026-11-01 23:00, Asia/Shanghai；记录：2026-12-06 10:00");
  expect(memoryFollowupOpportunities(recalled, now, "private")).toEqual([]);
  expect(fs.readFileSync(file, "utf8")).toBe(storedBefore);
  await getConversationDatabase(fixture.root).call("transcript.append", "private", {
    id: "withdrawn", kind: "turn_tombstone", at: now, payload: { targetUserTurnId: "u1", reason: "pending_withdrawn" },
  });
  expect(await filterActiveSocialAtoms(restored)).toEqual([]);
});
