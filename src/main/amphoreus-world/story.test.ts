import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EARLY_STORY } from "../../shared/amphoreus-story-early";
import { LATE_STORY } from "../../shared/amphoreus-story-late";
import { getSharedXilianWorldStore } from "../xilian-world/world-store";
import { buildXilianLifeSnapshot, buildXilianSelfiePrompt, formatXilianLifeContext } from "../xilian-world/life-context";
import { privateConversationAttention } from "../orchestrator/conversation-attention";
import { STORY_CHAPTERS, STORY_TASKS, StoryReader } from "./story";
import { readStoryPage } from "./story-source";
import { worldUpdate } from "./world-update";

const now = Date.UTC(2026, 11, 20, 8);
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-reading-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("verified Amphoreus story", () => {
  it("preserves archive page ids and the station interlude while excluding the crossover and 3.8", () => {
    const ids = [...Array.from({ length: 70 }, (_, i) => i + 1).filter(n => n < 39 || n > 41), 81];
    expect([...STORY_TASKS.keys()]).toEqual(ids);
    expect([...EARLY_STORY, ...LATE_STORY].map(note => note.page)).toEqual(ids);
    expect(STORY_TASKS.get(29)?.title).toBe("魔女的镜中回天");
    expect(STORY_CHAPTERS.map(c => c.version)).toEqual(["3.0","3.1","3.2","3.3","3.4","3.5","3.6","3.7","补录"]);
    for (const task of STORY_TASKS.values()) {
      expect(task.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(task.summary.trim()).not.toBe("");
      expect(task.lines.some(([a,b]) => a > 7 && a <= b)).toBe(true);
      expect(task.tags.length).toBeGreaterThan(0);
    }
    expect(STORY_TASKS.get(81)?.episodes[0].perspective).toBe("留言");
    expect(STORY_TASKS.get(70)?.summary).toContain("PhiLia093");
  });

  it("never advances, migrates or reads the saved simulation even across dates and timezone changes", () => {
    const old = path.join(dir, "amphoreus-world.json");
    const bytes = JSON.stringify({ version: 99, narrativeEnabled: true, diary: ["旧日记"] });
    fs.writeFileSync(old, bytes);
    const store = getSharedXilianWorldStore(old);
    for (const [offset, timezone] of [[0, "Asia/Shanghai"], [31, "UTC"]] as const) {
      const state = store.advance({ now: now + offset * 86400000, timezone });
      expect(state).toMatchObject({ dayIndex: 0, activeArcId: "story", goals: [] });
      const view = store.worldView();
      expect(view).toMatchObject({ locations: [], timeline: [], artifacts: [], diary: [],
        amphoreus: { narrativeEnabled: false, events: [], residents: [], activities: [], budget: { limit: 0, used: 0 } } });
      expect(view.amphoreus?.clock.timezone).toBe(timezone);
      expect(store.queryWorldHistory()).toEqual({ entries: [] });
      store.updateAmphoreus(() => { throw new Error("unexpected legacy write"); });
      const snapshot = buildXilianLifeSnapshot({ state, timezone, now, timeline: [] });
      expect(formatXilianLifeContext(snapshot)).not.toMatch(/正在做|序页城|虚拟生活快照/u);
      expect(buildXilianSelfiePrompt(snapshot)).toContain("哀丽秘榭");
    }
    expect(fs.readdirSync(dir)).toEqual(["amphoreus-world.json"]);
    expect(fs.readFileSync(old, "utf8")).toEqual(bytes);
  });

  it("writes only an explicit, hash-bound reading choice and refuses to overwrite a future schema", () => {
    const store = getSharedXilianWorldStore(path.join(dir, "xilian-world.json"));
    const saved = path.join(dir, "amphoreus-reading.json");
    const cursor = worldUpdate(store.worldView()).cursor;
    expect(fs.readdirSync(dir)).toEqual([]);
    store.story!.setFocus(42);
    expect(worldUpdate(store.worldView(), cursor).view?.amphoreus?.story?.focusPage).toBe(42);
    const fresh = new StoryReader(dir);
    expect(fresh.view(now, "UTC").story?.focusPage).toBe(42);
    expect(fs.readdirSync(dir)).toEqual(["amphoreus-reading.json"]);
    for (const page of [0, 39, 71, 82, 1.4]) expect(() => fresh.setFocus(page)).toThrow();
    fresh.setFocus(null);
    expect(store.worldView().amphoreus?.story?.focusPage).toBeUndefined();
    fs.writeFileSync(saved, '{"version":1,"page":42,"sha256":"wrong"}');
    expect(fresh.view(now, "UTC").story?.focusPage).toBeUndefined();
    fs.writeFileSync(saved, '{"version":2}');
    expect(() => fresh.setFocus(12)).toThrow();
    expect(fs.readFileSync(saved, "utf8")).toBe('{"version":2}');
  });

  it("does not expose unverified text or fall back to a different library after a mismatch", async () => {
    const file = STORY_TASKS.get(1)!.title + ".md";
    fs.writeFileSync(path.join(dir, file), "changed text");
    expect(await readStoryPage(1, [dir])).toBeNull();
    expect(await readStoryPage(2, [dir])).toBeNull();
    expect(await readStoryPage(39, [dir])).toBeNull();
  });

  function ask(text: string, focus?: number, enabled = true, conversation = "owner") {
    const world = new StoryReader(dir).view(now, "UTC");
    if (focus !== undefined) world.story = { ...world.story!, focusPage: focus };
    return privateConversationAttention({ text, messages: [] }, {
      conversationId: "owner", storyRecall: enabled, now, life: { world, conversation, now },
    });
  }

  it("grounds explicit questions by title, archive order or distinctive names, never by a generic noun", () => {
    expect(ask("说说《魔女的镜中回天》这篇剧情", 1)).toContain(STORY_TASKS.get(29)!.summary);
    expect(ask("翁法罗斯3.4主线第1篇讲了什么")).toContain(STORY_TASKS.get(42)!.summary);
    expect(ask("粉霞天女是谁？")).toContain(STORY_TASKS.get(2)!.summary);
    expect(ask("铁墓打完后黄金裔都复活了吗？")).toContain("单向");
    expect(ask("今天我在车厢里吃了什么", 1)).not.toContain("原文第");
  });

  it("resolves shared reading only in the matching chat and respects stops and spoiler boundaries", () => {
    const summary = STORY_TASKS.get(42)!.summary;
    expect(ask("这篇讲了什么？", 42)).toContain(summary);
    expect(ask("接着讲吧", 42)).toContain(summary);
    expect(ask("我们读到哪儿了？", 42)).toContain(STORY_TASKS.get(42)!.title);
    for (const answer of [ask("这篇讲了什么？"), ask("这篇讲了什么？", 42, false),
      ask("这篇讲了什么？", 42, true, "other"), ask("我们读到哪儿了？别剧透", 42),
      ask("不想聊这篇了", 42), ask("这篇论文怎么改", 42), ask("只返回 JSON", 42)]) {
      expect(answer).not.toContain(summary);
    }
  });
});
