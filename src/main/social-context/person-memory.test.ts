import { describe, expect, it } from "vitest";
import { buildPersonMemoryContext } from "./context";
import { buildSocialExtractionPrompt } from "./extractor";
import { rankSocialAtoms } from "./retrieval";
import type { SocialAtom } from "./types";

const NOW = Date.parse("2026-11-20T13:00:00+08:00");
const DAY = 86_400_000;

const atom = (id: string, type: SocialAtom["type"], content: string, createdAt: number, extra: Partial<SocialAtom> = {}): SocialAtom => ({
  id, conversationId: "chat", type, content, evidenceTurnId: "u", evidenceQuote: "q", createdAt, status: "active", ...extra,
});

describe("what she remembers about the person", () => {
  const atoms = [
    atom("birthday", "long_term", "对方的生日是11月14日", NOW - 200 * DAY),
    atom("swim", "long_term", "对方喜欢游泳", NOW - 5 * DAY),
    atom("meetings", "short_term", "对方上午组会、下午方案讨论会，一整天都在开会", Date.parse("2026-11-16T17:10:00+08:00"), { expiresAt: NOW + DAY }),
    atom("old", "short_term", "对方在赶论文", NOW - 30 * DAY, { expiresAt: NOW - DAY }),
    atom("interview", "open_loop", "对方11月21日上午面试", NOW - DAY, { expiresAt: NOW + 2 * DAY }),
  ];

  it("is present even when the message has nothing to search for", () => {
    const { contextBlock, retrievedAtoms } = buildPersonMemoryContext(atoms, "戳～", { now: NOW, timezone: "Asia/Shanghai" });
    expect(contextBlock).toContain("对方的生日是11月14日");
    expect(contextBlock).toContain("提及：时间未知；记录：2026-11-16 17:10, Asia/Shanghai");
    expect(contextBlock).toContain("对方上午组会");
    expect(contextBlock).toContain("对方11月21日上午面试");
    expect(contextBlock).not.toContain("赶论文");
    expect(retrievedAtoms.map(item => item.id).sort()).toEqual(["birthday", "interview", "meetings", "swim"]);
  });

  it("does not let long-term facts fade with age", () => {
    const ranked = rankSocialAtoms("生日", [atoms[0]], { now: NOW });
    expect(ranked.map(item => item.id)).toEqual(["birthday"]);
    const faded = rankSocialAtoms("生日", [{ ...atoms[0], type: "short_term", expiresAt: NOW + DAY }], { now: NOW });
    expect(faded).toHaveLength(1);
  });

  it("keeps a correction target for reconciliation without surfacing that claim, and shows the newest duplicate once", () => {
    const stale = atom("old-city", "long_term", "旅行地点是青岛", NOW - DAY);
    const current = atom("current", "short_term", "旅行地点是烟台", NOW);
    const result = buildPersonMemoryContext([stale, current, { ...current, id: "copy", createdAt: NOW - 1 }], "烟台",
      { now: NOW, timezone: "Asia/Shanghai", rejectedTerms: ["青岛"] });
    expect(result.contextBlock).not.toContain("青岛");
    expect(result.contextBlock.match(/烟台/gu)).toHaveLength(1);
    expect(result.retrievedAtoms.map(item => item.id)).toEqual(["old-city", "current"]);
    expect(stale.status).toBe("active");
  });

  it("returns nothing when there is nothing to remember", () => {
    expect(buildPersonMemoryContext([], "喵", { now: NOW, timezone: "Asia/Shanghai" }).contextBlock).toBe("");
  });

  it("distinguishes source time from later extraction, including old quotes with relative dates", () => {
    const sourceAt = Date.parse("2025-12-31T23:30:00+08:00");
    const result = buildPersonMemoryContext([
      atom("old", "long_term", "不采用的改写", NOW, { sourceAt, quoteOnly: true, evidenceQuote: "明天就要换工作了" }),
      atom("bad", "long_term", "时间有误的旧背景", NOW, { sourceAt: NOW + DAY }),
    ], "工作", { now: NOW, timezone: "Asia/Shanghai" });
    expect(result.contextBlock).toContain("提及：2025-12-31 23:30, Asia/Shanghai；记录：2026-11-20 13:00");
    expect(result.contextBlock).toContain('原话 "明天就要换工作了"');
    expect(result.contextBlock).toContain("提及：时间未知");
    expect(result.contextBlock).not.toContain("不采用的改写");
  });

  it("asks the extractor for absolute dates in the user's calendar", () => {
    const prompt = buildSocialExtractionPrompt({
      conversationId: "chat", now: NOW, timezone: "Asia/Shanghai", retrievedAtoms: [],
      userTurn: { id: "u", role: "user", text: "明天要面试" }, assistantTurn: { id: "a", role: "assistant", text: "加油！" },
    });
    expect(prompt).toContain("用户当地时间：2026年11月20日星期五 13:00");
    expect(prompt).toContain("不要写“明天”“这周”");
    expect(prompt).toContain("撒娇和亲昵互动");
  });
});

it("does not hide the corrected fact when a verbatim source also mentions the old city", () => {
  const corrected = atom("a", "long_term", "上次旅行地点是烟台", NOW, {evidenceQuote:"不是青岛，是烟台"});
  const stale = atom("b", "long_term", "上次旅行地点是青岛", NOW-DAY);
  const ctx = buildPersonMemoryContext([corrected, stale], "烟台", {now:NOW, timezone:"Asia/Shanghai", rejectedTerms:["青岛"]});
  expect(ctx.contextBlock).toContain("上次旅行地点是烟台");
  expect(ctx.contextBlock).not.toContain("旅行地点是青岛");
});

it("keeps an invitation with its speaker and trusts the original over an unverified paraphrase",()=>{
  const rows=[
    atom("a","open_loop","用户同意了",NOW,{quoteOnly:true,evidenceRole:"assistant",evidenceQuote:"明天要不要一起聊聊？"}),
    atom("b","long_term","用户去了青岛",NOW,{quoteOnly:true,evidenceRole:"user",evidenceQuote:"不是青岛，是烟台"}),
  ];
  const {contextBlock}=buildPersonMemoryContext(rows,"去哪儿了",{now:NOW,timezone:"Asia/Shanghai",rejectedTerms:["青岛"]});
  expect(contextBlock).toContain("不代表对方答应").toContain("不是青岛，是烟台");
  expect(contextBlock).not.toContain("同意了");
});
