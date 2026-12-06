import { expect, it } from "vitest";
import { memoryTimeLabel } from "./memory-time-context";

it("distinguishes a merged memory's source range from recording time without an unbounded date list", () => {
  const first = Date.parse("2025-12-31T23:50:00+08:00");
  const now = Date.parse("2026-12-06T10:00:00+08:00");
  const label = memoryTimeLabel(now, [
    ...Array.from({ length: 100 }, (_, i) => ({ at: first + i * 60_000 })), undefined,
  ], "Asia/Shanghai", now);
  expect(label).toContain("2025-12-31 23:50, Asia/Shanghai ～ 2026-01-01 01:29, Asia/Shanghai");
  expect(label).toContain("另有原消息时间未知");
  expect(label).toContain("记录：2026-12-06 10:00");
  expect(label.length).toBeLessThan(200);
});

it("does not turn missing, future or corrupt source times into today's date", () => {
  const now = Date.parse("2026-12-06T10:00:00+08:00");
  expect(memoryTimeLabel(NaN, [undefined, { at: now + 1 }, { at: -1 }], "invalid", now))
    .toBe("[原消息：时间未知；记录：时间未知]");
});
