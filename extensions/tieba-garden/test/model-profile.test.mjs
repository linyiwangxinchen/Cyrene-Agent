import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createForum } from "../lib/forum.mjs";

const note = '<h1 class="core_title_txt">读书</h1><div id="post_content_34">慢慢来，先读完这本。</div>';
const valid = JSON.stringify({ summary: "大家在聊读书的节奏。", evidence: ["慢慢来"], expressions: [] });
const profiles = [
  { id: "main", name: "日常主模型", model: "model-main", isDefault: true },
  { id: "reading", name: "读书模型", model: "model-reading", isDefault: false },
];

function fixture({ legacy = false, supportsSelection = !legacy, repair = false, listProfiles } = {}) {
  const stored = new Map();
  const controller = new AbortController();
  const calls = [], requests = [];
  let catalog = structuredClone(profiles);
  let noteCalls = 0;
  const start = () => createForum({
    signal: controller.signal,
    storage: { get: key => structuredClone(stored.get(key)), set: (key, value) => stored.set(key, structuredClone(value)) },
    deps: { llm: {
      ...(supportsSelection ? { supportsModelProfileSelection: true } : {}),
      ...(!legacy ? { listProfiles: listProfiles ?? (async () => structuredClone(catalog)) } : {}),
      generateText: async (messages, options) => {
        calls.push({ messages, options });
        if (options.purpose === "forum-visit-choice") return '{"bars":["读书"]}';
        if (options.purpose === "forum-reply-draft") return "我也想先把手边这本读完。";
        if (repair && ++noteCalls === 1) throw Object.assign(new Error("输出截断"), { code: "PLUGIN_LLM_TRUNCATED" });
        return valid;
      },
    } },
  }, {
    now: () => 1000,
    page: async path => {
      requests.push(path);
      return path.startsWith("/f?") ? '<a class="j_th_tit" href="/p/42">读书</a>' : note;
    },
    postReply: async () => { throw new Error("模型选择测试不能发帖"); },
  });
  return { ...start(), start, calls, requests, controller, setProfiles: value => { catalog = value; } };
}

function assertInherited(calls, modelProfileId) {
  for (const { options } of calls) {
    assert.equal(options.modelProfileId, modelProfileId);
    assert.deepEqual(Object.keys(options).sort(), ["purpose", "signal", ...(options.responseFormat ? ["responseFormat"] : []),
      ...(modelProfileId ? ["modelProfileId"] : [])].sort());
  }
}

test("selected profile survives restart and applies to choices, note repair and draft without request overrides", async () => {
  const plugin = fixture({ repair: true });
  plugin.setProfiles([...profiles, { id: "extra", name: "其他模型", model: "other", isDefault: false, apiKey: "private", baseUrl: "private" }]);
  assert.equal((await plugin.invoke("state")).config.modelProfileId, "");
  assert.deepEqual(await plugin.invoke("model-profiles"), { available: true, profiles: [...profiles,
    { id: "extra", name: "其他模型", model: "other", isDefault: false }] });
  await plugin.invoke("save", { modelProfileId: "reading", auto: true });
  const restarted = plugin.start();
  assert.equal((await restarted.invoke("state")).config.modelProfileId, "reading");
  restarted.backgroundTick();
  let state;
  do { await new Promise(setImmediate); state = await restarted.invoke("state"); } while (state.busy);
  assert.equal(state.visits[0].status, "complete");
  assert.equal(state.reading.analysisStatus, "complete");
  assert.equal((await restarted.invoke("draft-reply", { url: "/p/42" })).content, "我也想先把手边这本读完。");
  assert.deepEqual(plugin.calls.map(call => call.options.purpose), ["forum-visit-choice", "forum-expressions", "forum-expressions", "forum-reply-draft"]);
  assertInherited(plugin.calls, "reading");
  assert.equal(plugin.calls[1].messages[1].content, plugin.calls[2].messages[1].content);
  assert.equal(plugin.requests.length, 2);
});

test("following the main model leaves model and request settings to the host on every path", async () => {
  const plugin = fixture();
  await plugin.invoke("visit", { background: false });
  await plugin.invoke("draft-reply", { url: "/p/42" });
  assert.deepEqual(plugin.calls.map(call => call.options.purpose), ["forum-visit-choice", "forum-expressions", "forum-reply-draft"]);
  assertInherited(plugin.calls, undefined);
});

test("stopping the plugin while a follow-main save yields does not persist the pending settings", async () => {
  const plugin = fixture();
  await plugin.invoke("save", { bars: ["原来的吧"], auto: false });
  const previous = (await plugin.invoke("state")).config;
  const pending = plugin.invoke("save", { modelProfileId: "", bars: ["不应保存的吧"], auto: true });
  plugin.controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual((await plugin.start().invoke("state")).config, previous);
  await assert.rejects(plugin.invoke("save", { auto: true }), { name: "AbortError" });
  assert.deepEqual((await plugin.invoke("state")).config, previous);
});

test("stopping the plugin while profile validation waits cannot save its late result", async () => {
  let resolveProfiles;
  const pendingProfiles = new Promise(resolve => { resolveProfiles = resolve; });
  const plugin = fixture({ listProfiles: () => pendingProfiles });
  await plugin.invoke("save", { bars: ["原来的吧"], auto: false });
  const previous = (await plugin.invoke("state")).config;
  const pending = plugin.invoke("save", { modelProfileId: "reading", auto: true });
  plugin.controller.abort();
  resolveProfiles(profiles);
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual((await plugin.start().invoke("state")).config, previous);
});

test("deleted selected profiles fail visibly without using another model and preserve readable floors", async () => {
  const plugin = fixture();
  await plugin.invoke("save", { modelProfileId: "reading", learn: false });
  await plugin.invoke("read", { url: "/p/42" });
  const floor = (await plugin.invoke("detail", { tid: "42" })).floors;
  plugin.calls.length = 0;
  plugin.requests.length = 0;
  plugin.setProfiles([profiles[0]]);
  assert.deepEqual((await plugin.invoke("model-profiles")).profiles, [profiles[0]]);
  await assert.rejects(plugin.invoke("save", { modelProfileId: "reading", learn: true }), { code: "TIEBA_MODEL_PROFILE_UNAVAILABLE" });
  assert.equal((await plugin.invoke("state")).config.learn, false);
  const failed = await plugin.invoke("analyze", { tid: "42" });
  assert.equal(failed.reading.analysisStatus, "failed");
  assert.match(failed.reading.analysisError, /模型档案不可用/u);
  assert.deepEqual(failed.reading.floors, floor);
  await assert.rejects(plugin.invoke("draft-reply", { url: "/p/42" }), { code: "TIEBA_MODEL_PROFILE_UNAVAILABLE" });
  await assert.rejects(plugin.invoke("visit", { background: false }), { code: "TIEBA_MODEL_PROFILE_UNAVAILABLE" });
  assert.equal((await plugin.invoke("state")).visits[0].status, "failed");
  assert.equal(plugin.calls.length, 0);
  assert.equal(plugin.requests.length, 0);
  await plugin.invoke("save", { modelProfileId: "" });
  assert.equal((await plugin.invoke("analyze", { tid: "42" })).reading.analysisStatus, "complete");
  assertInherited(plugin.calls, undefined);
});

test("legacy hosts only follow their main model and reject explicit profile selections", async () => {
  const plugin = fixture({ legacy: true });
  assert.deepEqual(await plugin.invoke("model-profiles"), { available: false, profiles: [] });
  await assert.rejects(plugin.invoke("save", { modelProfileId: "reading" }), { code: "TIEBA_MODEL_PROFILE_UNAVAILABLE" });
  assert.equal((await plugin.invoke("state")).config.modelProfileId, "");
  await plugin.invoke("read", { url: "/p/42" });
  assertInherited(plugin.calls, undefined);
});

test("a legacy host with listProfiles but no selection capability only follows the main model", async () => {
  const plugin = fixture({ supportsSelection: false });
  assert.deepEqual(await plugin.invoke("model-profiles"), { available: false, profiles: [] });
  await assert.rejects(plugin.invoke("save", { modelProfileId: "reading" }), { code: "TIEBA_MODEL_PROFILE_UNAVAILABLE" });
  assert.equal((await plugin.start().invoke("state")).config.modelProfileId, "");
  await plugin.invoke("visit", { background: false });
  await plugin.invoke("draft-reply", { url: "/p/42" });
  assert.deepEqual(plugin.calls.map(call => call.options.purpose), ["forum-visit-choice", "forum-expressions", "forum-reply-draft"]);
  assertInherited(plugin.calls, undefined);
});

async function panel(t, plugin) {
  const dom = new JSDOM(readFileSync(new URL("../panel.html", import.meta.url), "utf8"), {
    url: "https://panel.test/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  let poll;
  window.matchMedia = () => ({ matches: false });
  window.setInterval = callback => { poll = callback; return 1; };
  window.CyrenePanel = { invoke: (_namespace, command, args) => plugin.invoke(command, args) };
  window.eval(readFileSync(new URL("../panel.js", import.meta.url), "utf8"));
  const doc = window.document;
  const until = async predicate => {
    for (let attempt = 0; attempt < 40 && !predicate(); attempt++) await new Promise(setImmediate);
    assert.ok(predicate());
  };
  await until(() => !doc.querySelector("#visit").disabled);
  doc.querySelector('[data-section="settings"]').click();
  const select = doc.querySelector("#model-profile");
  return { doc, select, until, poll: async () => { poll(); await new Promise(setImmediate); }, choose: value => {
    select.value = value;
    select.dispatchEvent(new window.Event("input", { bubbles: true }));
  } };
}

test("the real settings panel persists choices, preserves unsaved edits and requires replacing a deleted profile", async t => {
  const plugin = fixture();
  const { doc, select, until, poll, choose } = await panel(t, plugin);
  assert.deepEqual(Array.from(select.options, option => option.value), ["", "main", "reading"]);
  assert.match(select.options[1].textContent, /日常主模型.*model-main.*主模型/u);
  choose("reading");
  await poll();
  assert.equal(select.value, "reading");
  doc.querySelector("#save").click();
  await until(() => doc.querySelector("#settings-message").textContent === "设置已保存");
  assert.equal((await plugin.start().invoke("state")).config.modelProfileId, "reading");
  plugin.setProfiles([profiles[0]]);
  await poll();
  assert.equal(select.value, "reading");
  assert.equal(select.checkValidity(), false);
  assert.equal(select.selectedOptions[0].disabled, true);
  assert.match(doc.querySelector("#model-profile-status").textContent, /不可用.*重新选择/u);
  doc.querySelector("#save").click();
  assert.equal((await plugin.invoke("state")).config.modelProfileId, "reading");
  choose("");
  assert.equal(select.checkValidity(), true);
  doc.querySelector("#save").click();
  await until(() => doc.querySelector("#settings-message").textContent === "设置已保存");
  assert.equal((await plugin.start().invoke("state")).config.modelProfileId, "");
  plugin.setProfiles(profiles);
  await poll();
  assert.deepEqual(Array.from(select.options, option => option.value), ["", "main", "reading"]);
});

test("the real panel locks controls immediately when saving during a delayed model-list refresh", async t => {
  let releaseRefresh, releaseValidation, listCalls = 0;
  const refreshPending = new Promise(resolve => { releaseRefresh = resolve; });
  const validationPending = new Promise(resolve => { releaseValidation = resolve; });
  const plugin = fixture({ listProfiles: () => {
    listCalls++;
    return listCalls === 2 ? refreshPending : listCalls === 3 ? validationPending : profiles;
  } });
  const { doc, select, until, poll, choose } = await panel(t, plugin);
  choose("reading");
  await poll();
  assert.equal(listCalls, 2);
  assert.equal(select.disabled, false);
  doc.querySelector("#save").click();
  for (const id of ["model-profile", "save", "refresh", "visit", "read"])
    assert.equal(doc.getElementById(id).disabled, true, id + " must lock before waiting for refresh");
  assert.equal(select.value, "reading");
  releaseRefresh(profiles);
  await until(() => listCalls === 3);
  assert.equal(select.disabled, true, "refresh completion must not unlock the pending save");
  releaseValidation(profiles);
  await until(() => doc.querySelector("#settings-message").textContent === "设置已保存");
  assert.equal(select.disabled, false);
  assert.equal(select.value, "reading");
  assert.equal((await plugin.start().invoke("state")).config.modelProfileId, "reading");
});

test("the real settings panel offers only follow-main on a legacy host", async t => {
  const { doc, select } = await panel(t, fixture({ legacy: true }));
  assert.deepEqual(Array.from(select.options, option => option.value), [""]);
  assert.match(doc.querySelector("#model-profile-status").textContent, /仅支持跟随主模型/u);
  assert.equal(select.checkValidity(), true);
});

test("the real settings panel hides profile choices if the legacy host lists them but cannot select them", async t => {
  const { doc, select } = await panel(t, fixture({ supportsSelection: false }));
  assert.deepEqual(Array.from(select.options, option => option.value), [""]);
  assert.match(doc.querySelector("#model-profile-status").textContent, /仅支持跟随主模型/u);
});
