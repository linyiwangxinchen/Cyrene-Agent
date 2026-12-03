import test from "node:test";
import assert from "node:assert/strict";
import { createBlindReview, scoreBlindReview } from "./companion-natural-review.mjs";

const report = (source, output) => ({ live: true, syntheticOnly: true, sourceFingerprint: source, modelFingerprint: "same-model",
  cases: [{ id: "day", variant: "production", turns: [
    { input: "想你啦", output, session: "private", channel: "wechat", review: "恋人语气" },
    { input: "继续", output: "继续回答", session: "private", channel: "wechat" },
    { input: "新会话", output: "新回答", session: "next", channel: "wechat" },
    { input: "回来啦", output: "回来接着说", session: "private", channel: "wechat" },
  ] }] });
test("blind review hides versions, distinguishes matching history, and clears previous sessions", () => {
  const { blind, key } = createBlindReview(report("old-source", "来啦♪"), report("new-source", "还不许我想呀♪"), () => 1);
  assert.doesNotMatch(JSON.stringify(blind), /old-source|new-source|candidate|before/);
  assert.equal(blind.questions[0].A.response, "还不许我想呀♪");
  assert.equal(blind.questions[0].comparison, "same-history");
  assert.equal(blind.questions[1].comparison, "independent-continuation");
  assert.deepEqual(blind.questions[2].A.previous, []);
  assert.equal(key.answers[0].A, "candidate");
  assert.equal(blind.questions[3].A.previous.length, 4);
  assert.equal(blind.questions[3].comparison, "independent-continuation");
  assert.equal(scoreBlindReview(blind, key).pending, 4);
  blind.questions[0].review = { preference: "A", regression: false, evidence: "接住了本轮玩笑" };
  assert.equal(scoreBlindReview(blind, key).wins, 1);
});
test("failed calls and unaligned scenarios never become naturalness evidence", () => {
  const before = report("old", "hello"), after = report("new", "hi");
  after.cases[0].turns[1] = { ...after.cases[0].turns[1], error: "MODEL_CALL_FAILED" };
  const result = createBlindReview(before, after, () => 0);
  assert.equal(result.blind.questions.length, 1);
  assert.equal(result.blind.excluded[0].reason, "MISSING_SUCCESSFUL_GENERATION");
  assert.throws(() => createBlindReview(before, { ...after, modelFingerprint: "different" }), /MODEL_CONFIG_MISMATCH/);
  assert.throws(() => createBlindReview(before, { ...after, live: false }), /LIVE_SYNTHETIC/);
});

test("multiple variants keep independently randomized answer identities", () => {
  const before = report("old", "old-answer"), after = report("new", "new-answer");
  before.cases.push({ ...structuredClone(before.cases[0]), variant: "without-references" });
  after.cases.push({ ...structuredClone(after.cases[0]), variant: "without-references" });
  let choice = 0;
  const { blind, key } = createBlindReview(before, after, () => choice++ % 2);
  assert.equal(new Set(blind.questions.map(row => row.id)).size, 8);
  for (const row of blind.questions) row.review = { preference: key.answers.find(item => item.id === row.id).A === "candidate" ? "A" : "B", evidence: "synthetic review" };
  assert.equal(scoreBlindReview(blind, key).wins, 8);
});
