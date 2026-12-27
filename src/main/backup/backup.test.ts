import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildBundle, decryptBackup, encryptBackup, type Bundle } from "./format";
import { beginJournal, recover, reviews, snapshot, type Relationship } from "./snapshot";
import { applyMerge, planMerge } from "./merge";
import { LifeStore, type StoredWork } from "../personal-life/store";
import { createDefaultMemoryStore } from "../memory/memory-store-defaults";
import { readMemoryFile, writeMemoryFile } from "../memory/memory-store-io";

vi.mock("electron", () => ({ app: { getLocale: () => "zh-CN" } }));
const dirs: string[] = [];
afterEach(() => {
  for (const f of dirs.splice(0)) fs.rmSync(f, { recursive: true, force: true });
});
const password = "isolated-test-password";
function work(id: string): StoredWork {
  return {
    id,
    title: "私稿",
    state: "finished",
    createdAt: 21,
    changedAt: 42,
    origin: "self",
    sources: [],
    editions: [
      {
        id: "page",
        at: 42,
        kind: "write",
        by: "her",
        note: "记号",
        reach: "talk",
        creation: { type: "text", text: "旧日记" },
      },
    ],
  };
}
function device() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cy-merge-"));
  dirs.push(root);
  const store = new LifeStore(path.join(root, "relationship-log.life.sqlite"));
  const memory = createDefaultMemoryStore();
  const rel = {
    revision: 1,
    records: [],
    bondProgress: { score: 0 },
    relationshipState: {},
  } as unknown as Relationship;
  const db = new DatabaseSync(path.join(root, "relationship-log.sqlite"));
  db.exec("CREATE TABLE companion_state(id INTEGER PRIMARY KEY, body TEXT)");
  db.prepare("INSERT INTO companion_state VALUES(1,?)").run(JSON.stringify(rel));
  db.close();
  const read = () => snapshot(root, store, memory, rel);
  const apply = (bundle: Bundle, keep = true, digest = planMerge(read(), bundle).digest) => {
    const current = read();
    const summary = applyMerge(root, store, (next) => Object.assign(memory, next), current, bundle, digest, keep);
    const db = new DatabaseSync(path.join(root, "relationship-log.sqlite"));
    Object.assign(rel, JSON.parse(String(db.prepare("SELECT body FROM companion_state").get()!.body)));
    db.close();
    return summary;
  };
  return { store, root, memory, rel, read, apply };
}
describe("设备间合并", () => {
  it("口令、完整性、L0/L1 域名和最少导出字段", async () => {
    const a = device();
    a.memory.l0.nickname = "本地别名";
    a.memory.l1.currentProject = "画册";
    a.store.update((d) => {
      d.works = [work("a")];
      return true;
    });
    const { bundle } = buildBundle(a.read().entries);
    expect(bundle.entries.map((e) => e.kind)).toEqual(expect.arrayContaining(["l0", "l1", "work"]));
    const file = await encryptBackup(bundle, password);
    expect(file.includes(Buffer.from("本地别名"))).toBe(false);
    expect(await decryptBackup(file, password)).toEqual(JSON.parse(JSON.stringify(bundle)));
    await expect(decryptBackup(file, "other-password")).rejects.toThrow("INVALID");
    file[file.length - 1] ^= 1;
    await expect(decryptBackup(file, password)).rejects.toThrow("INVALID");
  });
  it("独立设备完整、增量、重复、双向冲突、预览过期、删除与旧包重放", () => {
    const a = device(),
      b = device();
    a.store.update((d) => {
      d.works = [work("a"), work("b")];
      return true;
    });
    a.memory.l0.nickname = "新名";
    a.memory.profileSources = { "L0.nickname": { content: "新名", ownerManaged: true, sources: [] } };
    a.rel.records.push({ id: "note", kind: "diary", at: 4, text: "记录" } as Relationship["records"][number]);
    const first = buildBundle(a.read().entries);
    expect(b.apply(first.bundle)["personal-life"].added).toBe(2);
    expect(b.memory.l0.nickname).toBe("新名");
    expect(b.rel.records).toHaveLength(1);
    expect(b.store.read().works[0].editions[0].reach).toBe("private");
    expect(b.apply(first.bundle)["personal-life"].added).toBe(0);
    a.store.update((d) => {
      d.works[0].title = "更改";
      d.works.pop();
      return true;
    });
    const second = buildBundle(a.read().entries, first.index, a.read().removed);
    expect(() => planMerge(device().read(), second.bundle)).toThrow("BASE");
    const before = planMerge(b.read(), second.bundle);
    expect(before.summary["personal-life"]).toMatchObject({ merged: 1, removed: 1 });
    b.store.update((d) => {
      d.steps++;
      return true;
    });
    expect(() => b.apply(second.bundle, true, before.digest)).toThrow("STALE");
    b.apply(second.bundle);
    expect(b.store.read().works.map((w) => w.title)).toEqual(["更改"]);
    b.apply(first.bundle);
    expect(b.store.read().works).toHaveLength(1);
    b.store.update((d) => {
      d.works[0].title = "本机";
      return true;
    });
    a.store.update((d) => {
      d.works[0].title = "对端";
      return true;
    });
    const third = buildBundle(a.read().entries, second.index);
    expect(b.apply(third.bundle)["personal-life"].conflicts).toBe(1);
    expect(b.store.read().works[0].title).toBe("本机");
    expect(reviews(b.store).pending).toBeGreaterThan(0);
  });
  it("外端只有同号小刊，没有对应的印刷版本时将配作隔离", () => {
    const target = device(),
      w = work("child");
    w.editions[0].originRef = { kind: "press", id: "issue", slot: 0, editionId: "other-edition" };
    const bundle = buildBundle([{ domain: "personal-life", kind: "work", id: w.id, at: 42, value: w }]).bundle;
    expect(target.apply(bundle)["personal-life"].pending).toBe(1);
    expect(target.store.read().works).toHaveLength(0);
  });
  it("未核实旧事跨端仍只读，第二次转移不丢失、不自动进入索引", () => {
    const b = device(),
      c = device();
    const row = {
      domain: "memory" as const,
      kind: "event",
      at: 41,
      id: "event",
      value: {
        id: "event",
        createdAt: 41,
        content: "旧记录",
        triggerText: "依据",
        weight: 20,
        sourceConversationId: "missing",
        status: "active",
      },
    };
    const first = buildBundle([row]);
    expect(b.apply(first.bundle).memory.pending).toBe(1);
    expect(b.memory.l2).toHaveLength(0);
    const next = buildBundle(b.read().entries);
    expect(c.apply(next.bundle).memory.pending).toBe(1);
    expect(reviews(c.store).pending).toBe(1);
    expect(c.memory.l2).toHaveLength(0);
    expect(b.apply(buildBundle([], first.index).bundle).memory.removed).toBe(1);
    expect(reviews(b.store).pending).toBe(0);
    b.apply(buildBundle([row]).bundle);
    expect(reviews(b.store).pending).toBe(0);
  });
  it("失败回滚、恢复未提交的日志，重复恢复无副作用", () => {
    const a = device();
    const data = structuredClone(a.memory);
    const file = path.join(a.root, "memory.json");
    beginJournal(a.root, "no-commit", data);
    writeMemoryFile(file, { ...data, l0: { ...data.l0, nickname: "中断的导入" } });
    recover(a.root);
    recover(a.root);
    expect(readMemoryFile(file).l0).toEqual(data.l0);
    const { bundle } = buildBundle([
      { domain: "memory", kind: "l0", id: "nickname", at: 50, value: { manual: true, value: "测试" } },
    ]);
    const before = a.read();
    expect(() =>
      applyMerge(
        a.root,
        a.store,
        () => {
          throw Error("full");
        },
        before,
        bundle,
        planMerge(before, bundle).digest,
        true
      )
    ).toThrow("full");
    expect(a.read().receipts.size).toBe(0);
    expect(a.store.read().revision).toBe(0);
  });
});
