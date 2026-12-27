import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { blankDesk, LifeStore, type StoredWork } from "./store";
import { inspect, localClock, environment, type LifeRuntime } from "./policy";
import { applyDecision, parseDecision, prepareActivity, type LifePlan } from "./activity";
import { deskCounts } from "./projection";
import { identify, volumeAt } from "./volumes";
import { reviewWindow } from "./growth";
import { offerOrigins, originChoices } from "./origins";
import type { GardenVisit } from "../../shared/tide-garden";
import type { PressIssue } from "../../shared/little-press";

const day = 86400000;
const now = Date.parse("2026-12-23T12:00:00Z");
const runtime: LifeRuntime = {
  now,
  timeZone: "Asia/Shanghai",
  privacy: true,
  memory: true,
  locked: false,
  battery: false,
  busy: false,
  idleMs: 600000,
  epoch: "A",
  weather: "小雨",
};
const paper = {
  type: "sketch" as const,
  paper: "#FEDCBA",
  marks: [["box", 1, 1, 2, 2, "#AB1234"]] as ["box", number, number, number, number, string][],
};
const root: string[] = [];
function newStore() {
  const folder = mkdtempSync(path.join(tmpdir(), "cy-life-"));
  root.push(folder);
  return new LifeStore(path.join(folder, "test.db"));
}
afterEach(() => {
  for (const f of root.splice(0)) rmSync(f, { recursive: true, force: true });
});
function work(i: number): StoredWork {
  const at = now + i;
  return {
    id: "w" + i,
    title: "稿纸" + i,
    state: "finished",
    createdAt: at,
    changedAt: at,
    origin: "self",
    sources: [],
    editions: [
      { id: "e" + i, at, kind: "sketch", by: "her", note: "原稿不公开", creation: paper, reach: "private" },
    ],
  };
}
function visit(i: number): GardenVisit {
  return {
    id: "g" + i,
    number: i,
    at: now + (i - 10) * day,
    tide: "gentle",
    move: { cell: 1, mode: "moor", color: "蓝" },
    result: "花落在第一格",
    pond: [{ age: 3, color: "蓝" }, ...Array(8).fill(null)],
    aim: "私签",
    intention: "仔细看看",
  };
}
function issue(i: number): PressIssue {
  return {
    number: i,
    visits: [0, 1, 2].map((j) => ({
      at: now - 6 * day + j * day,
      choice: 0,
      start: j,
      text: "纸上的第" + j + "段",
      offered: [{ title: "稿", seed: "种子", cost: 1 }],
    })),
    edition: { binding: "loose", printed: [2] },
  };
}
function setup() {
  const d = blankDesk();
  Object.assign(d.policy, { enabled: true, automatic: true, tideGarden: true, littlePress: true });
  d.garden = { visits: [visit(1)], outlooks: [] };
  d.press = { issues: [issue(1)], insights: [] };
  identify(d);
  return d;
}
describe("手记与旧卷", () => {
  it("只在授权和功能同时有效时投影实际数量，不下发原文、私签和出处", () => {
    const d = setup(),
      w = work(1);
    w.state = "open";
    d.works.push(w);
    const pending = issue(2);
    pending.visits.pop();
    delete pending.edition;
    d.press!.issues.push(pending);
    expect(deskCounts(d)).toEqual({
      garden: { flowers: 1, remaining: 3 },
      press: { remaining: 1 },
      sketch: { marks: 1 },
    });
    expect(inspect(d, runtime, false).snapshot).toEqual({
      ...deskCounts(d),
      revision: 0,
      period: "晚间",
      season: "冬季",
      solarTerm: "冬至",
    });
    for (const flags of [{ locked: true }, { memory: false }, { privacy: false }])
      expect(inspect(d, { ...runtime, ...flags }, false).snapshot).toBeUndefined();
    expect(environment(runtime, d.policy).weather).toBeUndefined();
    expect(environment(runtime, { ...d.policy, useWeather: true }).weather).toBe("小雨");
    w.withdrawn = true;
    d.policy.tideGarden = false;
    d.policy.littlePress = false;
    expect(deskCounts(d)).toEqual({});
  });
  it("按用户时区跨日与夏令时切换", () => {
    const clock = (iso: string) => localClock({ now: Date.parse(iso), timeZone: "America/New_York" });
    expect(clock("2026-03-08T04:30Z")).toEqual({ hour: 23, day: "2026-03-07" });
    expect(clock("2026-03-08T06:59Z").hour).toBe(1);
    expect(clock("2026-03-08T07:01Z").hour).toBe(3);
    expect(volumeAt(Date.parse("2026-04-01T00:30Z"), "America/New_York")).toContain("第 1 季度");
  });
  it("紧凑只改变间距，不凑齐不够的次数或延长九十天证据期", () => {
    const g = { visits: [visit(1), visit(2), visit(4)], outlooks: [] };
    expect(reviewWindow(g, now)).toBeUndefined();
    expect(reviewWindow(g, now, true)).toHaveLength(3);
    g.visits[2] = visit(7);
    expect(reviewWindow(g, now)).toHaveLength(3);
    expect(reviewWindow(g, now + 82 * day, true)).toBeUndefined();
  });
  it("自动选材能在原有独处机会中遇见印过的段落，私签不作为素材", () => {
    const d = setup();
    const auth = { valid: new Set<string>(), current: () => true };
    const options = { at: now, timeZone: runtime.timeZone, soul: "昔涟", manual: false };
    for (let i = 0; i < 80; i++) {
      const plan = prepareActivity({ ...d, offset: i, steps: i }, auth, options);
      offerOrigins(d, plan);
      if (plan.origins?.some((o) => o.ref.kind === "press")) {
        const material = JSON.stringify(plan.origins);
        expect(material).not.toMatch(/私签|纸上的第0段|纸上的第1段/);
        expect(material).toContain("纸上的第2段");
        return;
      }
    }
    throw Error("No available invitation");
  });
  it("只接受本轮实际印出的段落，重名同号换版后取消，不得借来源扩大可见范围", () => {
    const d = setup();
    const plan = {
      at: now,
      sources: [],
      works: [],
      reading: [],
      drawSeed: 1,
      messages: [{ role: "system", content: "" }],
    } as unknown as LifePlan;
    offerOrigins(d, plan);
    expect(plan.origins?.map((x) => x.material)).toEqual(["花落在第一格", "纸上的第2段"]);
    const parse = (origin?: number) =>
      parseDecision(JSON.stringify({ ...paper, action: "sketch", origin, reach: "offer" }), plan);
    expect(parse(3)).toBeUndefined();
    expect(parse()).toMatchObject({ reach: "private" });
    const choice = parse(2)!;
    expect(choice).toMatchObject({ originRef: { kind: "press", slot: 2 }, reach: "private" });
    const old = structuredClone(d);
    old.press!.issues[0] = issue(1);
    identify(old);
    expect(applyDecision(old, plan, choice, now)).toBe("unchanged");
    expect(applyDecision(d, plan, choice, now)).toBe("saved");
    expect(d.works[0]).toMatchObject({
      state: "finished",
      editions: [{ reach: "private", originRef: { kind: "press" } }],
    });
    d.policy.littlePress = false;
    expect(originChoices(d, now, false).some((x) => x.ref.kind === "press")).toBe(false);
  });
  it("升级旧库时保留已核对的旧快照，清空时一并移除", () => {
    const store = newStore(),
      d = setup();
    const db = new DatabaseSync(store.file);
    db.exec("CREATE TABLE desk(id INTEGER PRIMARY KEY,revision INTEGER,body TEXT); PRAGMA user_version=1");
    db.prepare("INSERT INTO desk VALUES(1,0,?)").run(JSON.stringify(d));
    db.close();
    const updated = store.update(() => true)!;
    expect(updated.press?.issues[0]).toEqual(d.press?.issues[0]);
    const legacy = new DatabaseSync(store.file);
    expect(legacy.prepare("SELECT body FROM life_v1_recovery").get()?.body).toBe(JSON.stringify(d));
    legacy.close();
    store.update(
      (data) => {
        delete data.press;
        delete data.garden;
        return true;
      },
      { clear: "clear" }
    );
    const clean = new DatabaseSync(store.file);
    expect(clean.prepare("SELECT name FROM sqlite_schema WHERE name='life_v1_recovery'").get()).toBeUndefined();
    clean.close();
  });
  it("480 件后按季度收存，保留未完项，撤回清空旧卷，旧版本读取作废", () => {
    const store = newStore();
    const d = store.update((d) => {
      d.works = Array.from({ length: 480 }, (_, i) => work(i));
      d.works[0].state = "open";
      return true;
    })!;
    expect(d.works).toHaveLength(448);
    expect(d.works[0].id).toBe("w0");
    const page = store.volume({ revision: d.revision, id: "w1", query: "稿纸1" })!;
    expect(page.item).toMatchObject({ kind: "work", work: { id: "w1" } });
    expect(page.volumes[0].count).toBe(32);
    const cleared = store.update(
      (v) => {
        v.works = [];
        return true;
      },
      { clear: "clear" }
    )!;
    expect(store.volume({ revision: d.revision })).toBeNull();
    expect(store.volume({ revision: cleared.revision, id: "w1" })?.items).toEqual([]);
  });
  it("删除花圃会移除引用段落与对应配作，保留同一期其他内容", () => {
    const s = newStore();
    s.update((d) => {
      const seed = setup(),
        q = seed.press!.issues[0];
      q.visits[2].originRef = { kind: "garden", id: "g1" };
      const w = work(1);
      w.editions[0].originRef = { kind: "press", id: q.issueId!, editionId: q.editionId!, slot: 2 };
      Object.assign(d, { garden: seed.garden, press: seed.press, works: [w] });
      return true;
    });
    const result = s.update(
      (d) => {
        delete d.garden;
        return true;
      },
      { clear: "clear_garden" }
    )!;
    expect(result.works).toHaveLength(0);
    expect(result.press!.issues[0].visits.map((v) => v.text)).toEqual(["纸上的第0段", "纸上的第1段", undefined]);
    expect(s.volume({ revision: result.revision })?.items).toEqual([]);
  });
  it("第 366 次停留和第 49 期滚动前保存旧记录，事务失败时两边回滚", () => {
    const s = newStore();
    const old = s.update((d) => {
      d.garden = { visits: Array.from({ length: 365 }, (_, i) => visit(i)), outlooks: [] };
      d.press = { issues: Array.from({ length: 48 }, (_, i) => issue(i)), insights: [] };
      return true;
    })!;
    const roll = (d: typeof old) => {
      d.garden!.visits.shift();
      d.garden!.visits.push(visit(365));
      d.press!.issues.shift();
      d.press!.issues.push(issue(48));
      return true;
    };
    expect(() =>
      s.update(roll, {
        commit() {
          throw Error("stop");
        },
      })
    ).toThrow("stop");
    expect(s.volume({ revision: old.revision })?.items).toHaveLength(0);
    const next = s.update(roll)!;
    expect(s.volume({ revision: next.revision })?.items).toHaveLength(2);
    expect(s.volume({ revision: next.revision, id: old.press!.issues[0].issueId })?.item?.kind).toBe("press");
  });
  it("按 UTF-8 字节整理，较大的中文稿可越过 16 MiB 预检；没有完稿时原样回滚", () => {
    const s = newStore(),
      note = "雨".repeat(210);
    const large = Array.from({ length: 230 }, (_, i) => {
      const w = work(i);
      w.editions = Array.from({ length: 100 }, (_, j) => ({ ...w.editions[0], id: "e" + i + "-" + j, note }));
      return w;
    });
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(16 * 1024 * 1024);
    const next = s.update((d) => {
      d.works = large.slice();
      return true;
    })!;
    expect(next.works.length).toBeLessThan(230);
    expect(s.status()?.storage?.bytes).toBeLessThanOrEqual(12 * 1024 * 1024);
    expect(() =>
      s.update((d) => {
        d.works = large.map((w) => ({ ...w, state: "open" }));
        return true;
      })
    ).toThrow("CAPACITY");
    expect(s.read().revision).toBe(next.revision);
  }, 15000);
});
