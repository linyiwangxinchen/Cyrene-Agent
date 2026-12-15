import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GardenStore } from "../lib/store.mjs";
import { GardenRunner } from "../lib/runner.mjs";
import { learnReadExpressions } from "../lib/expression-learning.mjs";
import { forgetExpression, listVideoExpressionEvidence, readCommentChain, videoLesson } from "../lib/expressions.mjs";

const BV = "BV1JcnW6pEFT";
const quote = "你可算来了";
const sample = { bvid: BV, quote, scene: "熟人回来打招呼", delivery: "像等到一个熟人那样逗一句。", style: "playful" };
const answer = JSON.stringify({ expressions: [sample] });
function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-bili-learning-"));
  let store = new GardenStore(root);
  store.saveConfig({ learnExpressions: true, modelProfileId: "chosen-profile" });
  store.put("video", BV, { bvid: BV, title: "朋友碰面", duration: 300 });
  store.put("evidence", BV, { bvid: BV, source: "subtitle", text: quote,
    segments: [{ from: 1, to: 3, text: quote }] });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, config: () => store.config(), readings: new Map([[BV, { excerpts: [{ text: quote }] }]]), comments: new Map(),
    signal: new AbortController().signal, llm: { supportsModelProfileSelection: true, generateText: async () => answer },
    reopen() { store.close(); store = new GardenStore(root); return store; } };
}

test("从 Python 楼中楼与网页回复中保留真实上级，不把账号资料交给表达学习",async t=>{
  const f = fixture(t);
  const lead="学了三天居然下赢了老师";
  const lesson={lead,occasion:"当事人讲了意外的反转",move:"短短一句站到对手的视角接下去",avoid:"对方在认真求助时"};
  const replies=readCommentChain([{rpid:"101",user:"原昵称",content:lead,mid:779,
    top_replies:[{rpid:"102",root:"101",parent:"101",content:"老师决定明天请假。"}]},
    {id:"103",text:"一起下棋",replies:[{id:"104",text:"来吧"}]}]);
  assert.deepEqual(replies.map(row=>row.parentId),[undefined,"101",undefined,"103"]);
  f.comments.set(BV,replies);
  f.llm.generateText = async messages=>{
    assert.match(messages[0].content,/lesson/);
    assert.doesNotMatch(messages[1].content,/原昵称|779/);
    return JSON.stringify({expressions:[{bvid:BV,quote:replies[1].text,commentId:"102",lesson,scene:"下棋"}]});
  };
  assert.equal((await learnReadExpressions(f)).count,1);
  const reopened=f.reopen();
  const [row]=listVideoExpressionEvidence(reopened,5);
  assert.equal(row.lesson.relation,"comment_reply");
  assert.equal(row.lesson.avoid,lesson.avoid);
  assert.ok(!JSON.stringify(row.lesson).includes(lead));
  assert.ok(forgetExpression(reopened,row.id));
  assert.deepEqual(listVideoExpressionEvidence(reopened,5),[]);
});

test("相邻字幕必须在本轮读过、序号连续、时间相近，避免把跳剪当对话",()=>{
  const lesson={lead:"三天了",occasion:"对方简单报告进展",move:"把等待天数换成一件做过的小事",avoid:"别人询问精确时长的时候"};
  const row={quote,lesson};
  const ref={kind:"video_subtitle",unit:BV,id:BV+":subtitle:1:4:7"};
  const segments=[{index:0,from:0,to:2,text:lesson.lead},{index:1,from:4,to:7,text:quote}];
  assert.equal(videoLesson(row,ref,{segments},{segments}).relation,"adjacent");
  assert.equal(videoLesson(row,ref,{segments:segments.slice(1)},{segments}),undefined);
  assert.equal(videoLesson(row,ref,{segments},{segments:[segments[0],{...segments[1],from:20,to:23}]}),undefined);
  assert.equal(videoLesson({...row,lesson:{...lesson,lead:"编出来的"}},ref,{segments},{segments}),undefined);
});

test("学习保留原场景和接法，继承模型档案，重启后仍能供聊天取用", async t => {
  const f = fixture(t);
  f.llm.generateText = async (messages, options) => {
    assert.equal(options.modelProfileId, "chosen-profile");
    assert.equal(options.responseFormat, "json");
    assert.equal(options.maxTokens, undefined);
    assert.match(messages[1].content, /你可算来了/);
    return answer;
  };
  assert.deepEqual(await learnReadExpressions(f), { status: "learned", count: 1 });
  const reopened = f.reopen();
  const [row] = listVideoExpressionEvidence(reopened, 500);
  assert.equal(row.quote, quote);
  assert.equal(row.delivery, sample.delivery);
  assert.deepEqual(row.topics, [sample.scene]);
  assert.equal(row.source.kind, "video_subtitle");
});

test("本轮没读取、伪造引用和用户忘记的表达都不会重新写入", async t => {
  const f = fixture(t);
  let calls = 0;
  f.llm.generateText = async () => { calls++; return answer; };
  assert.equal((await learnReadExpressions({ ...f, readings: new Map() })).reason, "no_read_material");
  assert.equal(calls, 0);
  f.llm.generateText = async () => JSON.stringify({ expressions: [{ ...sample, quote: "凭空编的原话" }] });
  assert.equal((await learnReadExpressions(f)).count, 0);
  f.llm.generateText = async () => answer;
  await learnReadExpressions(f);
  forgetExpression(f.store, f.store.list("expression")[0].id);
  assert.equal((await learnReadExpressions(f)).count, 0);
  assert.deepEqual(f.store.list("expression"), []);
});

test("没有合适表达和响应格式失败有不同状态", async t => {
  const f = fixture(t);
  f.llm.generateText = async () => '{"expressions":[]}';
  assert.equal((await learnReadExpressions(f)).status, "empty");
  f.llm.generateText = async () => "模型输出残缺";
  assert.equal((await learnReadExpressions(f)).status, "failed");
  assert.deepEqual(f.store.list("expression"), []);
});

test("请求中关闭学习或取消，晚到的模型结果不落库", async t => {
  const f = fixture(t);
  let resolveAnswer, started;
  const ready = new Promise(resolve => { started = resolve; });
  f.llm.generateText = () => { started(); return new Promise(resolve => { resolveAnswer = resolve; }); };
  const pending = learnReadExpressions(f);
  await ready;
  f.store.saveConfig({ learnExpressions: false });
  resolveAnswer(answer);
  assert.equal((await pending).status, "disabled");
  f.store.saveConfig({ learnExpressions: true });
  const controller = new AbortController();
  const cancelled = learnReadExpressions({ ...f, signal: controller.signal });
  await Promise.resolve();
  controller.abort(new Error("stopped"));
  await assert.rejects(cancelled, /stopped/);
  resolveAnswer(answer);
  await Promise.resolve();
  assert.deepEqual(f.store.list("expression"), []);
});

test("模型漏调学习工具时补做；失败保留报告，显式拒绝学习权限时不绕过", async t => {
  for (const outcome of ["learned", "failed", "denied"]) {
    const f = fixture(t);
    let reviewed = 0;
    const runner = new GardenRunner({ store: f.store, config: f.config, client: {}, charter: async () => "",
      llm: { ...f.llm, generateText: async () => { reviewed++; if (outcome === "failed") throw new Error("provider error"); return answer; },
        runGoal: async options => {
          await options.tools.find(tool => tool.name === "read_video").execute({ bvid: BV });
          if (outcome === "denied") options.onEvent({ kind: "tool_denied", toolName: "bili-garden_learn_expression", reason: "explicitly denied" });
          await options.tools.find(tool => tool.name === "finish_report").execute({ items: [{ bvid: BV, summary: "两位朋友见面", reason: "这句招呼很熟悉", citations: [0] }], summary: "读到熟人见面的对话" });
          return { terminal: { status: "success" }, rounds: 2 };
        } } });
    const run = f.store.startRun({ day: "2026-12-06", source: "manual", kind: "discover" });
    const result = await runner.run(run, {}, f.signal);
    assert.equal(reviewed, outcome === "denied" ? 0 : 1);
    assert.equal(result.report.items.length, 1);
    assert.equal(f.store.run(run.id).expressionLearning.status, outcome === "denied" ? "skipped" : outcome);
    if (outcome !== "learned") assert.deepEqual(f.store.list("expression"), []);
  }
});
