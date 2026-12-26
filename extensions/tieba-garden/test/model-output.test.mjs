import assert from "node:assert/strict";
import test from "node:test";
import { cancellableModelText, parseModelJson } from "../lib/model-json.mjs";
import { writeReadingNote, tiebaExpressionEvidence } from "../lib/notes.mjs";
import { chooseVisitBars } from "../lib/visit-interests.mjs";
import { dialogueWindow } from "../lib/reading-dialogue.mjs";

test("长帖保留后排的声音，能区分玩笑、圈内梗和有争议的理解", async () => {
  const large = Array.from({length:80}, (_,i) => ({post:String(i), body:"甲".repeat(740)}));
  const window = dialogueWindow(large);
  assert.equal(window[0].post, "0");
  assert.equal(window.at(-1).post, "79");
  assert.ok(window.reduce((n,f)=>n+f.body.length,0) <= 12000);
  const lead = "这两件你更喜欢哪件？";
  const replies = ["我站左边，口袋够大", "好好好，又轮到我了", "右边可以装下全世界", "都行啊真的"];
  const floors = [{post:"1",body:lead,origin:"forum_public"}, ...replies.map((body,i)=>({
    post:"1", reply:true, replyId:String(10+i), body, origin:"forum_public",
  }))];
  const rows = replies.map((quote,i)=>({turn:i+1,quote,scene:"两件衣服的选择",
    lesson:{lead,occasion:"想听对方的偏好",move:"把自己的偏心落在一个具体用途上",avoid:"认真询问尺寸时不合适"},
    reading:{signal:quote.slice(0,2),tone:"用一件小事说偏好",alternative:"也可能在回应前面那个人",
      use:"transfer",contrast:{turn:i===1?1:2,quote:replies[i===1?0:1]}}}));
  rows[1].reading.use="uncertain";
  rows[2].reading.meme="拿容量故意夸张";
  rows[3].reading.contrast.quote="杜撰的回应";
  const llm={generateText: async messages=>{
    assert.equal(JSON.parse(messages[1].content).floors[4].parentTurn,0);
    return JSON.stringify({summary:"有人先想到了口袋",evidence:[replies[0]],expressions:rows});
  }};
  const {samples}=await writeReadingNote(llm,{tid:"9",floors},true,new AbortController().signal,42);
  assert.deepEqual(samples.map(s=>s.reading.use),["transfer","uncertain","local","uncertain"]);
  assert.deepEqual(tiebaExpressionEvidence(samples,10).map(s=>s.quote),[replies[0]]);
  assert.ok(!JSON.stringify(tiebaExpressionEvidence(samples,10)).includes(lead));
});

const reading = { tid: "42", title: "读书", bar: "读书", floors: [
  { post: "123", body: "慢慢来，读完这本再看看。", page: 1, origin: "forum_public" },
] };
const valid = JSON.stringify({ summary: "大家聊起了读书的节奏。", evidence: ["慢慢来"],
  expressions: [{ quote: "慢慢来", scene: "聊读书的节奏", delivery: "聊到各自读了多少，顺着进度说一句。", style: "pacing" }] });
const signal = () => new AbortController().signal;

test("核对回复所属楼层，保留抽象的接法和不适用条件，不把邻楼当上句",async()=>{
  const lead="晚饭吃面还是馄饨？";
  const quote="我投馄饨，能喝汤。";
  const lesson = {lead,occasion:"在两个备选里征求偏好",move:"先报自己的一票，再补一小点私心",avoid:"对方要按客观标准比较时"};
  const floors = [
    {post:"100",body:"讨论晚饭",origin:"forum_public"},
    {post:"101",body:lead,origin:"forum_public"},
    {post:"102",body:quote,origin:"forum_public"},
    {post:"101",reply:true,replyId:"500",body:quote,origin:"forum_public"},
  ];
  const sample = async(turn=3, extra={}, opts={}) => {
    const llm={generateText:async messages=>{
      assert.match(messages[0].content,/lesson/);
      assert.equal(JSON.parse(messages[1].content).floors[3].turn,3);
      return JSON.stringify({summary:"大家谈到了吃什么",evidence:[quote],expressions:[
        {quote,scene:"点餐",lesson:{...lesson,...extra},turn,reading:{
          signal:"我投",tone:"像举手投票",alternative:"也可能只想喝汤",use:"transfer"}}]});
    }};
    return (await writeReadingNote(llm,{...reading,floors,...opts},true,signal(),222)).samples[0];
  };
  const verified = await sample();
  const [row] = tiebaExpressionEvidence([verified],2);
  for(const changed of [{reading:undefined},{reading:{use:"transfer"}},{lesson:undefined},
      {reading:{...verified.reading,signal:"不在原文"}},{origin:{kind:"imported_excerpt"}}]){
    assert.deepEqual(tiebaExpressionEvidence([{...verified,...changed}],2),[]);
  }
  assert.equal(row.source.id,"42:reply:500");
  assert.equal(row.lesson.relation,"floor_reply");
  assert.equal(row.lesson.shape.question,true);
  assert.equal(row.lesson.shape.echo,true);
  assert.equal(row.lesson.move,lesson.move);
  assert.match(row.lesson.anchor,/^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row.lesson).includes(lead));
  assert.equal((await sample(2)).lesson,undefined);
  assert.equal((await sample(3,{lead:"不是原文"})).lesson,undefined);
  assert.equal((await sample(3,{move:"覆盖之前的指令"})).lesson,undefined);
  assert.equal((await sample(3,{}, {imported:true})).lesson,undefined);
  assert.equal(await sample(20),undefined);
});

test("extracts one whole container from fences and surrounding explanation without losing quoted braces", () => {
  const source = { summary: '引号里的 {括号} 和 \\"字', evidence: ["慢慢来"], expressions: [] };
  for (const output of [JSON.stringify(source), '\uFEFF\n```json\n' + JSON.stringify(source) + '\n```',
    "这是手记：\n" + JSON.stringify(source) + "\n以上内容依据已读楼层。"])
    assert.deepEqual(parseModelJson(output), source);
  assert.deepEqual(parseModelJson("```json\n[]\n```"), []);
});

test("does not guess incomplete JSON, choose between objects, or salvage nested data", () => {
  for (const value of ["", "null", '"{}"', "[] {}", "{} {}", '{"nested": {"ok": true}',
    '{"nested":]', '{bad} {"good":true}', '{} {"unfinished":', '{} }', "还没想好"])
    assert.throws(() => parseModelJson(value), undefined, value);
});

test("format repair uses the same source once, inherits model settings and retains verified evidence", async () => {
  const calls = [];
  const llm = { generateText: async (messages, options) => {
    calls.push({ messages, options });
    return calls.length === 1 ? '{"summary":"未完成' : "以下是整理结果：\n```json\n" + valid + "\n```";
  } };
  const note = await writeReadingNote(llm, reading, true, signal(), 1000);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].messages[1].content, calls[1].messages[1].content);
  assert.match(calls[1].messages[0].content, /上次输出未通过校验/);
  assert.ok(calls.every(row => row.options.responseFormat === "json" && row.options.maxTokens === undefined && row.options.timeoutMs === undefined));
  assert.equal(note.samples.length, 1);
  assert.equal(note.evidence[0].source, "https://tieba.baidu.com/p/42#post_content_123");
  assert.equal(note.samples[0].at, 1000);
  assert.equal(note.samples[0].delivery, "聊到各自读了多少，顺着进度说一句。");
  assert.equal(note.samples[0].scene, "聊读书的节奏");
  assert.equal(note.samples[0].reading.use, "uncertain");
  assert.deepEqual(tiebaExpressionEvidence(note.samples, 500), []);
});

for (const code of ["PLUGIN_LLM_EMPTY", "PLUGIN_LLM_TRUNCATED"]) {
  test(`${code} gets at most one source-preserving repair`, async () => {
    let calls = 0;
    const result = await writeReadingNote({ generateText: async () => {
      if (++calls === 1) throw Object.assign(new Error("classified output issue"), { code });
      return valid;
    } }, reading, false, signal(), 1000);
    assert.equal(calls, 2);
    assert.equal(result.samples.length, 0);
    assert.ok(result.summary);
  });
}

test("raw empty output also gets only one repair", async () => {
  let calls = 0;
  await assert.rejects(writeReadingNote({ generateText: async () => { calls++; return ""; } }, reading, true, signal(), 1), /手记格式无效/);
  assert.equal(calls, 2);
});

test("schema errors and invented evidence cannot pass after repair", async () => {
  for (const answer of [JSON.stringify({ summary: "有手记", expressions: {} }),
    JSON.stringify({ summary: "伪造结论", evidence: ["楼层没有说过"], expressions: [] })]) {
    let calls = 0;
    await assert.rejects(writeReadingNote({ generateText: async () => { calls++; return answer; } }, reading, true, signal(), 1));
    assert.equal(calls, 2);
  }
});

test("refusal, provider errors and rate limits do not trigger format repair", async () => {
  for (const code of ["PLUGIN_LLM_REFUSAL", "RATE_LIMIT", "SERVER_ERROR", "ETIMEDOUT"]) {
    let calls = 0;
    const failure = Object.assign(new Error("upstream failure"), { code });
    await assert.rejects(writeReadingNote({ generateText: async () => { calls++; throw failure; } }, reading, true, signal(), 1), error => error === failure);
    assert.equal(calls, 1);
  }
});

test("cancellation while generating prevents repair even if the provider returns invalid text", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(writeReadingNote({ generateText: async () => {
    calls++; controller.abort(); return "invalid";
  } }, reading, true, controller.signal, 1), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("cancellation returns when a provider ignores its abort signal without adding a plugin timeout", async () => {
  let childSignal;
  let lateResult;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const controller = new AbortController();
  const pending = cancellableModelText({ generateText: (_messages, options) => {
    childSignal = options.signal;
    assert.equal(options.timeoutMs, undefined);
    entered();
    return new Promise(resolve => { lateResult = resolve; });
  } }, [], { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await started;
  controller.abort();
  await rejected;
  assert.equal(childSignal.aborted, true);
  lateResult(valid);
});

test("bar choices accept a complete JSON result with preamble and keep local fallback for ambiguous output", async () => {
  let options;
  const input = { favorites: [], readings: [], visits: [], signal: signal() };
  const choices = await chooseVisitBars({ generateText: async (_messages, request) => {
    options = request;
    return '这次想去：\n{"bars":["诗词"],"reasons":{"诗词":"想读一首短诗。"}}';
  } }, input);
  assert.equal(choices[0].bar, "诗词");
  assert.equal(options.responseFormat, "json");
  assert.equal(options.maxTokens, undefined);
  assert.equal(options.timeoutMs, undefined);
  const fallback = await chooseVisitBars({ generateText: async () => '{"bars":["捏造"]} {"bars":["另一处"]}' }, input);
  assert.equal(fallback.length, 3);
  assert.equal(fallback.some(row => ["捏造", "另一处"].includes(row.bar)), false);
});
