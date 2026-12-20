import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationMode } from "../shared/chat-types";
import { STYLE_IDS } from "../shared/style-sampling";
import { MODE_PROMPT_FILES } from "../main/orchestrator/mode-prompt-profile-core";
import { TASK_EXPRESSION } from "../main/orchestrator/expression-context-core";
import { formatToneRules } from "../main/orchestrator/tone-rules-core";
import { resolveSummaryMemoryPaths } from "../main/memory/summary-memory-paths";
import { WebStore } from "./web-store";
import { WebFeatureStore } from "./web-feature-store";
import { modelConfig } from "./web-model-service";
import { WebPersonaRuntime, cleanWebHistory, isLegacyWebAssistantReply, resolveWebStyle, shippedPromptRoot } from "./web-persona-runtime";
import { RelationshipLogStore } from "../main/relationship/relationship-log-core";
import { createCompanionSourceAuthority } from "../main/relationship/companion-source-authority";
import { getConversationDatabase } from "../main/storage/conversation-database-client";
import { StoryReader, STORY_TASKS } from "../main/amphoreus-world/story";

const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function fixture(mode: ConversationMode = "chat") {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-persona-")); directories.push(dataDir);
  const store = new WebStore(dataDir);
  const features = new WebFeatureStore(dataDir);
  const runtime = new WebPersonaRuntime(dataDir, { features });
  const session = await store.create({ mode, identityId: null });
  await store.patchMessage(session.id, "user", { role: "user", content: "你好", at: Date.now() });
  const config = modelConfig({ provider: "ChatGPT（OpenAI）", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", reasoning: { mode: "off" } });
  const build = async (options: Record<string, unknown> = {}) => runtime.build({ session: (await store.get(session.id))!, settings: await store.getSettings(), config, prompt: "你好", ...options });
  return { dataDir, store, features, runtime, session, config, build };
}

describe("Web persona parity and continuity", () => {
  it("uses the shared task only on a relevant owner chat turn and drops it after cancellation", async () => {
    const f = await fixture();
    const reader = new StoryReader(f.dataDir);
    const summary = STORY_TASKS.get(29)!.summary;
    const read = async (text: string, extra = {}) => JSON.stringify((await f.build({
      prompt: text, currentUserText: text, ...extra,
    })).messages);
    reader.setFocus(29);
    expect(await read("这篇讲了什么？")).toContain(summary);
    expect(await read("今天好冷")).not.toContain(summary);
    expect(await read("这篇讲了什么？", { channel: "wechat" })).not.toContain(summary);
    reader.setFocus(null);
    expect(await read("这篇讲了什么？")).not.toContain(summary);
  });
  it("uses the shared CTA source barrier for cross-chat preferences in the server prompt", async () => {
    const f = await fixture();
    const database = getConversationDatabase(f.dataDir);
    try {
      const source = await database.call<{ id: string }>("chats.createSession", { mode: "chat" });
      await database.call("transcript.append", source.id, { id: "preference-source", kind: "user", turnId: "u-style", revision: 1, at: 1, payload: { text: "以后回复详细一点" } });
      const learned = new RelationshipLogStore(path.join(f.dataDir, "relationship-log.json"), { sourceAuthority: createCompanionSourceAuthority(f.dataDir) });
      await learned.updatePreferences({ learnPrivateExpressions: true });
      await learned.recordAcceptedCompanionFeedback({ conversationId: source.id, userTurnId: "u-style", userEntryId: "preference-source", userRevision: 1,
        text: "以后回复详细一点", speechScope: "owner", channel: "web" });
      expect(JSON.stringify((await f.build({ currentUserText: "继续聊天" })).messages)).toContain("解释充分一些");
      // Simulate derived cleanup being skipped: only the authoritative conversation is deleted.
      await database.call("chats.deleteSession", source.id);
      expect(JSON.stringify((await f.build({ currentUserText: "继续聊天" })).messages)).not.toContain("解释充分一些");
    } finally { await database.close(); }
  });
  it.each(["chat", "work", "code", "learn"] as const)("loads the exact original %s files, with mode isolation", async mode => {
    const f = await fixture(mode);
    const built = await f.build();
    const expected = (await Promise.all(MODE_PROMPT_FILES[mode].map(file => readFile(path.join(shippedPromptRoot(), file), "utf8")))).map(text => text.trim()).join("\n\n---\n\n");
    expect(built.metadata.stablePrefix.startsWith(expected)).toBe(true);
    expect(built.promptFiles).toEqual(MODE_PROMPT_FILES[mode]);
    const soul = (await readFile(path.join(shippedPromptRoot(), "soul.md"), "utf8")).trim();
    expect(built.metadata.stablePrefix.includes(soul)).toBe(true);
    expect(built.metadata.stablePrefix).toContain("虚拟女友");
    expect(built.metadata.stablePrefix).toContain("关系亲密度不能自动扩大工具");
    expect(built.metadata.stablePrefix).not.toContain("可委托的黄金裔");
    expect(built.metadata.stablePrefix).toContain("不得声称已操作文件");
    expect(built.metadata.stablePrefix.includes(TASK_EXPRESSION)).toBe(mode === "work" || mode === "code");
  });

  it("给普通私聊加入口语回复约束，用户这句话仍是最后一条消息", async () => {
    const f = await fixture();
    const built = await f.build();
    expect(built.metadata.stablePrefix).toContain("连续发来的补充和改口也一起看");
    expect(built.metadata.stablePrefix).not.toContain("三千万篇相似而不相同的故事");
    expect(built.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("你好") });
    await f.features.patchProfile({ callPreference: "私下称呼" });
    await f.features.patchMemory({ l0: { permanentNote: "私下话题" } });
    await f.runtime.updateRelationshipPreferences({ userLabel: "专属昵称", relationshipMode: "partner" });
    const session = (await f.store.get(f.session.id))!;
    session.messages[0].channelSource = { channel: "qq", chatType: "group" };
    const group = await f.build({ session, channel: "qq" });
    expect(group.metadata.stablePrefix).not.toContain("【私聊怎么说】");
    expect(group.metadata.stablePrefix).toContain("【公开聊天】");
    const groupContext = JSON.stringify(group.messages);
    for (const privateText of ["私下称呼", "私下话题", "专属昵称", "【昔涟虚拟生活快照】"]) {
      expect(groupContext).not.toContain(privateText);
    }
  });

  it("只根据当前私聊原话增加语气提示，忽略模型附加内容和历史", async () => {
    const f = await fixture();
    const currentUserText = "今天太累了";
    const session = (await f.store.get(f.session.id))!;
    session.messages[0].content = "昨天好难过";
    const prompt = "帮我看一下\n\n【本轮附件内容】今天太累了";
    const realTurn = await f.build({ session, prompt, currentUserText });
    expect(JSON.stringify(realTurn.messages)).toContain("【本轮语气参考】");
    expect(JSON.stringify(realTurn.messages)).toContain("放轻语气，少让对方费力解释");

    for (const options of [
      { session, prompt },
      { session, prompt, currentUserText: "帮我看一下" },
      { session: { ...session, purpose: "proactive-chat" }, prompt, currentUserText },
      { session: { ...session, mode: "work" }, prompt, currentUserText },
      { session: { ...session, messages: [{ ...session.messages[0], channelSource: { channel: "wechat", chatType: "group" } }] }, prompt, currentUserText },
    ]) {
      expect(JSON.stringify((await f.build(options)).messages)).not.toContain("【本轮语气参考】");
    }
  });

  it.each(STYLE_IDS)("uses %s style without changing core identity", async styleId => {
    const f = await fixture();
    const baseline = await f.build();
    const styled = await f.build({ styleId });
    expect(styled.metadata.stablePrefix).toBe(baseline.metadata.stablePrefix);
    const context = String(styled.messages.at(-2)?.content);
    expect(context.includes("[表达风格]")).toBe(styleId !== "native" && styleId !== "custom"); // Empty shipped custom template.
    if (styleId === "native" || styleId === "default" || styleId === "custom") expect(styled.sampling).toEqual({});
    if (styleId === "lively") expect(styled.sampling).toMatchObject({ temperature: 0.9, frequencyPenalty: 0.2 });
  });

  it.each(["work", "code"] as const)("does not apply chat styles or sampling to %s", async mode => {
    const f = await fixture(mode);
    const built = await f.build({ styleId: "sweet" });
    expect(String(built.messages.at(-2)?.content)).not.toContain("[表达风格]");
    expect(built.sampling).toEqual({});
  });

  it.each(["work", "code"] as const)("keeps %s task voice stable without rewriting code, history or execution boundaries", async mode => {
    const f = await fixture(mode);
    const before = await f.store.get(f.session.id);
    const prompt = '检查这个 JSON，原样返回修正后的内容：\n```json\n{"message":"今天太累了", "path":"C:\\\\work"}\n```';
    const native = await f.build({ prompt, styleId: "native", currentUserText: prompt });
    const sweet = await f.build({ prompt, styleId: "sweet", currentUserText: prompt });
    const prefix = native.metadata.stablePrefix;
    expect(prefix.split(TASK_EXPRESSION)).toHaveLength(2);
    expect(sweet.metadata.stablePrefix).toBe(prefix);
    expect(prefix).toContain("本轮没有提供工具调用接口；不得声称已操作文件、执行命令或模拟工具结果");
    expect(prefix).not.toContain("【私聊怎么说】");
    expect(native.sampling).toEqual({});
    expect(sweet.sampling).toEqual({});
    expect(native.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining(prompt) });
    expect(String(native.messages.at(-2)?.content)).not.toContain(TASK_EXPRESSION);
    expect(JSON.stringify(native.messages)).not.toContain("【本轮语气参考】");
    expect(await f.store.get(f.session.id)).toEqual(before);
  });

  it("keeps saved style precedence and gates unsupported model sampling", async () => {
    const f = await fixture();
    const settings = await f.store.getSettings(); settings.general.currentStyleId = "sweet";
    expect(resolveWebStyle(settings, "native", "02_lively.md")).toBe("native");
    expect(resolveWebStyle(settings, "invalid", "02_lively.md")).toBe("lively");
    expect(resolveWebStyle(settings, "invalid")).toBe("sweet");
    const unknown = modelConfig({ provider: "自定义端点", baseUrl: "https://example.com/v1", model: "unregistered" });
    const built = await f.build({ config: unknown, styleId: "lively" });
    expect(built.sampling).toEqual({});
    expect(String(built.messages.at(-2)?.content)).toContain("[表达风格]");
  });

  it("reads user overrides/custom style and reports missing required assets instead of degrading silently", async () => {
    const f = await fixture();
    await mkdir(path.join(f.dataDir, "prompts"), { recursive: true });
    await writeFile(path.join(f.dataDir, "prompts", "chat_identity.md"), "角色身份覆盖：昔涟");
    await writeFile(path.join(f.dataDir, "prompts", "tone-rules.md"), "---\nversion: 1\n---\n保持清楚、活泼。");
    await mkdir(path.join(f.dataDir, "styles", "custom"), { recursive: true });
    await writeFile(path.join(f.dataDir, "styles", "custom", "custom.md"), "自定义：爱用短句。");
    const built = await f.build({ styleId: "custom" });
    expect(built.metadata.stablePrefix).toContain("角色身份覆盖：昔涟");
    expect(String(built.messages.at(-2)?.content)).toContain("自定义：爱用短句。");
    const runtime = String(built.messages.at(-2)?.content);
    expect(runtime).toContain("## 语气规则");
    expect(runtime).toContain("必要解释、真实事实、输出协议和权限规则始终优先");
    expect(runtime).toContain("保持清楚、活泼。");
    const customTone = formatToneRules("---\r\nversion: 1\r\n---\r\n规则");
    expect(customTone).toContain("## 语气规则");
    expect(customTone).not.toContain("version: 1");
    expect(customTone.endsWith("\n\n规则")).toBe(true);
    await writeFile(path.join(f.dataDir, "prompts", "chat_identity.md"), "");
    await expect(f.build()).rejects.toThrow(/chat_identity.md/);
    const empty = new WebPersonaRuntime(f.dataDir, { promptRoot: path.join(f.dataDir, "empty") });
    await expect(empty.build({ session: f.session, settings: await f.store.getSettings(), config: f.config, prompt: "你好" })).rejects.toThrow(/soul.md/);
  });

  it("injects persistent profile/memory on every request and respects memory off", async () => {
    const f = await fixture();
    await f.features.patchProfile({ nickname: "小夏", callPreference: "夏夏", gender: "", timezone: "invalid/timezone", replyLanguage: "ja-JP" });
    await f.features.patchMemory({ l0: { preferredName: "旧称呼", permanentNote: "不喜欢被叫宝宝" }, l1: { currentProject: "菜园项目" } });
    await f.runtime.recordTurn("今天好累，别叫我宝宝", "那就慢慢来呀。");
    const built = await f.build();
    const context = String(built.messages.at(-2)?.content);
    expect(context).toContain("称呼偏好：夏夏"); expect(context).toContain("不喜欢被叫宝宝");
    expect(context).toContain("菜园项目"); expect(context).toContain("【昔涟的相处偏好】");
    expect(context).toContain("ja-JP"); expect(context).not.toContain("invalid/timezone");
    const reloaded = new WebPersonaRuntime(f.dataDir);
    expect(String((await f.build({ config: { ...f.config, model: "different-model" } })).metadata.stablePrefix)).toBe(built.metadata.stablePrefix);
    const fresh = await reloaded.build({ session: (await f.store.get(f.session.id))!, settings: await f.store.getSettings(), config: f.config, prompt: "你好" });
    expect(String(fresh.messages.at(-2)?.content)).toContain("菜园项目");
    const settings = await f.store.getSettings(); settings.config.memoryMode = "off";
    const off = String((await f.build({ settings })).messages.at(-2)?.content);
    expect(off).toContain("称呼偏好：夏夏");
    expect(off).not.toContain("菜园项目"); expect(off).toContain("【昔涟的相处偏好】");
  });

  it("exposes the same persona contract and user-editable relationship preferences", async () => {
    const f = await fixture();
    const initial = await f.runtime.getPersonaState();
    expect(initial.spec.displayName).toBe("昔涟");
    expect(initial.relationshipState.stage).toBe("familiar");
    const updated = await f.runtime.updateRelationshipPreferences({ userLabel: "小夏", boundaries: ["少打断"] });
    expect(updated.userLabel).toBe("小夏");
    expect(updated.boundaries).toEqual(["少打断"]);
    expect(updated.trust).toBe(0.5);
  });

  it("loads original session/workspace summary files without advertising nonexistent write tools", async () => {
    const f = await fixture();
    const paths = resolveSummaryMemoryPaths({ conversationId: f.session.id, userDataRoot: f.dataDir, session: f.session });
    await mkdir(path.dirname(paths.sessionPath), { recursive: true });
    await writeFile(paths.sessionPath, "用户正在养一盆薄荷。");
    const built = await f.build();
    expect(String(built.messages.at(-2)?.content)).toContain("用户正在养一盆薄荷");
    expect(built.metadata.stablePrefix).not.toContain("先用 read_file");
  });

  it("activates WorldBook on relevant turns only, and isolates sessions", async () => {
    const f = await fixture();
    const plain = await f.build();
    expect(String(plain.messages.at(-2)?.content)).not.toContain("【已激活的世界知识】");
    const relevant = await f.build({ prompt: "PHILIA093，你从哪来？" });
    expect(String(relevant.messages.at(-2)?.content)).toContain("【已激活的世界知识】");
    expect(String(relevant.messages.at(-2)?.content)).toContain("翁法罗斯之心");
    const limited = await f.build({ prompt: "PHILIA093 是谁？不要给我剧透" });
    expect(String(limited.messages.at(-2)?.content)).not.toContain("【已激活的世界知识】");
    const nextSession = await f.store.create({ mode: "chat", identityId: null });
    const independent = await f.build({ session: nextSession, prompt: "你好" });
    expect(String(independent.messages.at(-2)?.content)).not.toContain("【已激活的世界知识】");
  });

  it.each(["wechat", "feishu", "qq", "qqbot"] as const)("keeps identity with the original %s channel overlay", async channel => {
    const f = await fixture();
    expect((await f.build({ channel })).metadata.stablePrefix).toContain("【渠道回复方式】");
  });

  it("excludes known migration pollution/errors but preserves stored history and legitimate model/user content", async () => {
    const f = await fixture();
    const placeholder = "已收到：111\n\nLinux Web 运行时已接管本轮请求。你可以继续在当前工作区中提问、创建文件或切换模式。";
    const leaked = "我是 MiniMax-M3。不过本轮系统提示里显示当前是 Linux Web 运行时模式，正在帮你模拟一个终端/编辑器环境。";
    expect(isLegacyWebAssistantReply(placeholder)).toBe(true); expect(isLegacyWebAssistantReply(leaked)).toBe(true);
    expect(isLegacyWebAssistantReply("我是 MiniMax-M3，我可以解释这个模型。")).toBe(false);
    await f.store.patchMessage(f.session.id, "old", { role: "model", content: placeholder });
    await f.store.patchMessage(f.session.id, "leaked", { role: "model", content: leaked });
    await f.store.patchMessage(f.session.id, "genuine", { role: "model", content: "<think>内部推理</think>人家是昔涟呀♪" });
    await f.store.patchMessage(f.session.id, "error", { role: "model", content: "请求失败", runSnapshot: { status: "terminal", terminalStatus: "runtime_error", updatedAt: Date.now() } });
    await f.store.patchMessage(f.session.id, "quoted", { role: "user", content: placeholder, modelContext: `附件说明\n${placeholder}` });
    const session = (await f.store.get(f.session.id))!;
    const history = cleanWebHistory(session, placeholder);
    expect(history.filter(message => message.role === "assistant")).toEqual([expect.objectContaining({ content: "人家是昔涟呀♪" })]);
    expect(history.filter(message => message.role === "user")).toHaveLength(2);
    expect((await f.store.get(f.session.id))!.messages.some(message => message.content === leaked)).toBe(true);
    expect(cleanWebHistory(session, "新的直接请求").at(-1)?.content).toBe("新的直接请求");
  });

  it("waits for first-load data when profile, memory, model and sessions are read concurrently", async () => {
    const f = await fixture();
    await f.features.patchProfile({ nickname: "并发读取用户" });
    await f.features.patchMemory({ l1: { currentProject: "不能丢失" } });
    await f.store.setModelProfiles([{ id: "model", model: "chosen" }], "model");
    const freshFeatures = new WebFeatureStore(f.dataDir);
    const freshStore = new WebStore(f.dataDir);
    const [profile, memory, settings, session] = await Promise.all([freshFeatures.getProfile(), freshFeatures.getMemory(), freshStore.getSettings(), freshStore.get(f.session.id)]);
    expect(profile.nickname).toBe("并发读取用户"); expect(memory.l1.currentProject).toBe("不能丢失");
    expect(settings.defaultModelProfileId).toBe("model"); expect(session?.id).toBe(f.session.id);
  });
});
