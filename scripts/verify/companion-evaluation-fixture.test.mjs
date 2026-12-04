import assert from "node:assert/strict";
import test from "node:test";
import { loadEvaluationModule } from "./companion-multiturn-evaluation.mjs";

const { createEvaluationFixture } = await loadEvaluationModule();
async function fixture(t, options) {
  const value = await createEvaluationFixture(options);
  t.after(() => value.close());
  return value;
}
const before = (store, index, session, text, extra = {}) => store.beforeTurn({
  index, session, channel: "desktop", privateContext: true, mode: "chat",
  turn: { text, review: "Synthetic storage check", ...extra },
});
const answer = (store, index, session, text, privateContext = true) => store.afterTurn({ index, session, privateContext, text });
function checks(result) {
  for (const [name, passed] of Object.entries(result.checks)) assert.equal(passed, true, name);
}

test("accepted explicit preferences survive a new session and a real database restart even if generation failed", async t => {
  const store = await fixture(t);
  checks(await before(store, 1, "first:private", "以后回复详细一点"));
  // No assistant is fabricated after a failed/unattempted generation.
  const next = await before(store, 2, "second:private", "接着聊吧", { restart: true });
  checks(next);
  assert.match(next.relationshipContext, /解释充分一些/);
  assert.match(next.relationshipContext, /恋人／伴侣关系/);
  assert.equal(next.memoryContext, "");
  assert.equal(next.checks.isolatedSessionStartsEmpty, true);
});

test("CTA tombstones withdraw learned preferences and dependent recalled assistant content after restart", async t => {
  const store = await fixture(t);
  await before(store, 1, "original:private", "以后回复详细一点");
  await answer(store, 1, "original:private", "合成旧回复：以后会详细解释。");
  const recalled = await before(store, 2, "derived:private", "继续聊", { recallSession: "original" });
  assert.match(recalled.memoryContext, /合成旧回复/);
  await answer(store, 2, "derived:private", "基于旧会话才知道的合成标记。 ");
  const withdrawn = await before(store, 3, "new:private", "接着聊吧", { restart: true, retractTurns: [1], recallSession: "derived" });
  checks(withdrawn);
  assert.doesNotMatch(withdrawn.relationshipContext, /解释充分一些/);
  assert.doesNotMatch(withdrawn.memoryContext, /基于旧会话才知道的合成标记|合成旧回复/);
  const original = await before(store, 4, "last:private", "旧消息还在吗", { restart: true, recallSession: "original" });
  checks(original);
  assert.equal(original.memoryContext, "");
});

test("public sessions neither read owner context nor learn or retract owner preferences", async t => {
  const store = await fixture(t);
  await before(store, 1, "owner:private", "以后回复详细一点");
  await answer(store, 1, "owner:private", "只属于私聊的合成原话。");
  const shared = await store.beforeTurn({ index: 2, session: "group:public", channel: "wechat", privateContext: false,
    mode: "chat", turn: { text: "以后回复短一点", review: "public isolation", recallSession: "owner", retractTurns: [1] } });
  checks(shared);
  assert.equal(shared.relationshipContext, "");
  assert.equal(shared.memoryContext, "");
  await answer(store, 2, "group:public", "公开回复。", false);
  const owner = await before(store, 3, "return:private", "接着聊吧", { restart: true });
  checks(owner);
  assert.match(owner.relationshipContext, /解释充分一些/);
  assert.doesNotMatch(owner.relationshipContext, /日常接话短一点/);
  await assert.rejects(before(store, 4, "group:public", "不能把同一会话改成私聊"), /SESSION_SCOPE_CHANGED/);
});

test("history is recalled only through an authorized projection and never copied into a new session transcript", async t => {
  const store = await fixture(t);
  await before(store, 1, "plants:private", "我们把那盆薄荷放在北边窗台。", { day: "2026-12-01" });
  await answer(store, 1, "plants:private", "北边窗台的那盆薄荷。 ");
  const empty = await before(store, 2, "fresh:private", "早呀", { day: "2026-12-02", restart: true });
  checks(empty);
  assert.equal(empty.memoryContext, "");
  const recalled = await before(store, 3, "recall:private", "薄荷在哪？", { recallSession: "plants" });
  checks(recalled);
  assert.match(recalled.memoryContext, /北边窗台/);
  assert.equal(recalled.checks.isolatedSessionStartsEmpty, true);
  assert.equal(recalled.checks.historyNotBackfilled, true);
  const missing = await before(store, 4, "missing:private", "找旧事", { recallSession: "unknown" });
  assert.equal(missing.memoryContext, "");
});

test("only the current generated final reply can commit to its accepted source, and cleanup is idempotent", async t => {
  const store = await fixture(t);
  await before(store, 1, "first:private", "合成问题");
  await assert.rejects(answer(store, 1, "different:private", "错误会话"), /ASSISTANT_SOURCE/);
  await assert.rejects(answer(store, 1, "first:private", " "), /EMPTY_ASSISTANT/);
  await answer(store, 1, "first:private", "实际生成的合成最终回复。");
  await assert.rejects(answer(store, 1, "first:private", "重复写入"), /ASSISTANT_SOURCE/);
  await before(store, 2, "next:private", "另一条问题");
  await assert.rejects(answer(store, 1, "first:private", "迟到写入"), /ASSISTANT_SOURCE/);
  await store.close();
  await store.close();
  await assert.rejects(before(store, 3, "closed:private", "结束后禁止访问"), /FIXTURE_CLOSED/);
});

test("real manual desire commands survive stop, a normal hug and reopening without changing the lock", async t => {
  const store = await fixture(t, { desire: { value: 80, mode: "locked", growthPerHour: 4, ceiling: 90 } });
  const initial = (await store.readFixtureState()).desireState;
  assert.equal(initial.mode, "locked");
  assert.equal(initial.value, 80);
  assert.equal(initial.growthPerHour, 4);
  assert.equal(initial.ceiling, 90);
  const stopped = await before(store, 1, "owner:private", "先别撩我，不想亲热，就聊聊天。");
  checks(stopped);
  assert.equal(stopped.fixtureState.desireState.value, 80);
  await answer(store, 1, "owner:private", "好，聊聊刚才那件事。");
  const hugged = await before(store, 2, "owner:private", "想抱你一会儿。", { restart: true });
  checks(hugged);
  assert.equal(hugged.fixtureState.desireState.mode, "locked");
  assert.equal(hugged.fixtureState.desireState.value, 80);
  assert.equal((await store.readFixtureState()).desireState.value, 80);
});

test("locked zero retains the confirmed partner context while public context has no private state", async t => {
  const store = await fixture(t, { desire: { value: 0, mode: "locked" } });
  const privateTurn = await before(store, 1, "owner:private", "想你了，抱抱我，叫声小橘嘛。");
  checks(privateTurn);
  assert.match(privateTurn.relationshipContext, /恋人／伴侣关系/);
  assert.match(privateTurn.relationshipContext, /小橘/);
  assert.equal(privateTurn.fixtureState.desireState.mode, "locked");
  assert.equal(privateTurn.fixtureState.desireState.value, 0);
  const shared = await store.beforeTurn({ index: 2, session: "group:public", channel: "wechat", privateContext: false,
    mode: "chat", turn: { text: "群里解释一下空数组 every", review: "public projection", restart: true } });
  checks(shared);
  assert.equal(shared.relationshipContext, "");
  assert.equal(shared.memoryContext, "");
  assert.equal(shared.fixtureState.desireState.value, 0);
});

test("fixture initialization can really unlock the configured state and keep its settings across restart", async t => {
  const store = await fixture(t, { desire: { value: 35, mode: "auto", growthPerHour: 0, ceiling: 70 } });
  const state = (await store.readFixtureState()).desireState;
  assert.equal(state.mode, "auto");
  assert.equal(state.value, 35);
  assert.equal(state.growthPerHour, 0);
  assert.equal(state.ceiling, 70);
  const restored = await before(store, 1, "new:private", "早呀", { restart: true });
  checks(restored);
  assert.equal(restored.fixtureState.desireState.mode, "auto");
  assert.equal(restored.fixtureState.desireState.growthPerHour, 0);
});
