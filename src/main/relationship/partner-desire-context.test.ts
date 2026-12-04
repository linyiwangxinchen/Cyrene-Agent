import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RelationshipLogStore } from "./relationship-log-core";
import { desireContext } from "./partner-desire";
import { createDefaultRelationshipState } from "../persona/persona-spec";

const enabled = { relationshipMode: "partner" as const, affection: true, desireEnabled: true, desireInitiative: true };

describe("current desire and current wishes reach the private chat together", () => {
  let dir: string, file: string, store: RelationshipLogStore;
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "cyrene-desire-context-"));
    file = path.join(dir, "relationship-log.json");
    store = new RelationshipLogStore(file);
    await store.updatePreferences(enabled);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const context = (text: string, id = "chat") => store.buildContext(id, true, text, false, false);
  async function lock(value: number) {
    await store.command({ type: "desire_set_value", value, expectedRevision: (await store.snapshot()).revision });
  }
  const turn = (id: string, userText: string) => store.recordTurn({
    conversationId: "chat", companionTurnId: id, userText, assistantText: "合成回应", channel: "desktop", cyreneFeeling: "平静",
  });

  it.each(["想亲你", "想你抱抱", "抱抱", "我很累", "我很累，想你抱抱"])("combines the persisted value with an invitation or rest instead of returning the same hint: %s", async text => {
    const contexts: string[] = [];
    for (const value of [0, 50, 80, 100]) {
      await lock(value);
      store = new RelationshipLogStore(file);
      contexts.push(await context(text, "another-private-chat"));
      expect((await store.snapshot()).desireState).toMatchObject({ mode: "locked", value });
    }
    expect(new Set(contexts).size).toBe(4);
    expect(contexts[0]).toMatch(/仍然喜欢对方/);
    expect(contexts[1]).toMatch(/有些性致/);
    expect(contexts[2]).toMatch(/性欲很强/);
    expect(contexts[3]).toMatch(/性欲极强/);
    for (const result of contexts.slice(2)) {
      expect(result).toMatch(/性吸引/);
      expect(result).toMatch(/更黏人/);
    }
    if (text.includes("抱抱")) {
      expect(contexts[2]).toMatch(/舍不得松开/);
      expect(contexts[0]).not.toMatch(/舍不得松开/);
      for (const result of contexts) expect(result).toMatch(/不自行扩大到其他亲密行为/);
    }
    if (text.includes("累")) {
      for (const result of contexts) expect(result).toMatch(/不追加调情、挽留/);
    }
  });

  it.each([false, true])("keeps high desire clingier with initiative=%s, while gating only unsolicited flirting", async desireInitiative => {
    await store.updatePreferences({ desireInitiative });
    await lock(0);
    const low = await context("今天过得还不错");
    await lock(100);
    const high = await context("今天过得还不错");
    expect(high).not.toBe(low);
    expect(high).toMatch(/性欲极强/);
    expect(high).toMatch(/更黏人/);
    expect(high).toMatch(/主动表达想念、撒娇/);
    const hug = await context("想你抱抱");
    const kiss = await context("想亲你");
    expect(hug).toMatch(/舍不得松开/);
    expect(kiss).toMatch(/对方此刻主动邀请亲热/);
    if (desireInitiative) {
      expect(high).toMatch(/主动表达想贴近、撒娇或调情/);
      expect(high).not.toMatch(/主动调情已关闭/);
    } else {
      for (const result of [high, hug, kiss]) {
        expect(result).toMatch(/主动调情已关闭/);
        expect(result).not.toMatch(/私聊时可以顺着话题主动调情/);
      }
      expect(hug).toMatch(/不借机发起额外调情/);
      expect(high).not.toMatch(/坦率而不露骨地表达性吸引/);
    }
  });

  it("retains a stop across a restart, but responds within a later hug invitation without changing the locked value", async () => {
    await lock(100);
    await turn("stop", "别再亲我");
    store = new RelationshipLogStore(file);
    for (const text of ["晚上好", "我很累", "我先忙"]) {
      const result = await context(text);
      expect(result).toMatch(/此前明确说停/);
      expect(result).not.toMatch(/性欲(?:很强|极强)|舍不得松开/);
    }
    const hug = await context("我很累，想你抱抱");
    expect(hug).toMatch(/更黏人/);
    expect(hug).toMatch(/不自行扩大到其他亲密行为/);
    expect(hug).toMatch(/不追加调情、挽留/);
    expect(await context("别亲我了，想你抱抱")).not.toMatch(/性欲(?:很强|极强)/);
    expect((await store.snapshot()).desireState?.value).toBe(100);
  });

  it.each(["我先忙", "我想安静一会儿", "今天先安静待一会", "我很累，想你抱抱"])("keeps desire as quiet affection when the user needs space: %s", async text => {
    await lock(100);
    const result = await context(text);
    expect(result).toMatch(/更黏人/);
    expect(result).toMatch(/不追加调情、挽留/);
    expect(result).not.toMatch(/主动表达想贴近、撒娇或调情/);
  });

  it("does not inject the private desire state into public, peer or Work context", async () => {
    await lock(100);
    expect(await store.buildContext("chat", false, "想你抱抱", false, false)).toBe("");
    const peer = await store.buildContext("chat", true, "想你抱抱", false, false, "peer:other");
    const work = await store.buildContext("chat", true, "想你抱抱", false, true);
    for (const result of [peer, work]) expect(result).not.toMatch(/性欲(?:很强|极强)|舍不得松开/);
    expect(peer).not.toMatch(/私聊时可以顺着话题主动调情/);
    expect(work).toMatch(/已选择恋人／伴侣关系/);
  });

  it.each([{ desireEnabled: false }, { affection: false }, { paused: true }, { relationshipMode: "friend" as const }])("does not leak a high state after a feature gate changes: %j", async patch => {
    await lock(100);
    await store.updatePreferences(patch);
    expect(await context("想你抱抱")).not.toMatch(/性欲(?:很强|极强)|舍不得松开/);
  });

  it("uses the current owner value over an old local observation and does not expose a score", () => {
    const rel = { ...createDefaultRelationshipState(0), ...enabled };
    const history = [{ conversationId: "chat", turnId: "old", reason: "warm" as const, value: 100, at: 0 }];
    const low = desireContext(rel, history, "chat", "想你抱抱", 100, 0);
    const high = desireContext(rel, history, "chat", "想你抱抱", 100, 100);
    expect(low).not.toMatch(/性欲(?:很强|极强)|舍不得松开/);
    expect(high).toMatch(/舍不得松开/);
    for (const result of [low, high]) expect(result).not.toMatch(/\d/);
  });
});
