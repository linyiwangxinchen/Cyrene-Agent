import { app } from "electron";
import path from "node:path";
import { createHash } from "node:crypto";
import * as chats from "../chats/chats-store";
import { broadcastChatsChanged } from "../chats/chats-ipc";
import { getConversationDatabase } from "../storage/conversation-database-client";
import type { ToolContext } from "../orchestrator/tools/registry/tool-context";
import { BridgeWatchStore } from "./watch-store";
import { BridgeWatchEngine, isBridgeWatchEventCurrent } from "./watch-engine";
import { listBridgeTargets, isBridgeContextOwner, resolveBridgeRequesterContext, validateBridgeTarget, deliverBridgeNotification } from "./routing";
import { BRIDGE_CHANNELS, BridgeTargetError, type BridgeChannel, type BridgeSnapshot, type BridgeTarget, type BridgeWatch, type BridgeWatchEvent } from "./types";
import { dispatchConversationBridgeMessage, steerConversationRun } from "./dispatch";
import { hasPendingApprovalForRun } from "../permission";
import { hasPendingChoiceForRun } from "../user-choice";
import { hasPendingQuizForRun } from "../orchestrator/pop-quiz";

type Args = Record<string, unknown>;
const EVENTS: BridgeWatchEvent[] = ["completed", "failed", "cancelled", "interrupted", "waiting_user"];
const fail = (message: string): never => { throw new Error(message); };
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const publicTarget = (target: BridgeTarget) => ({ targetId: target.id, label: target.label, kind: target.kind,
  conversationId: target.conversationId, ...(target.channel ? { channel: target.channel } : {}) });
const publicWatch = (watch: BridgeWatch) => ({ watchId: watch.id,
  state: watch.target.kind === "conversation" && watch.state === "delivered" ? "written" as const : watch.state,
  conversationId: watch.sourceConversationId, runId: watch.sourceRunId, target: publicTarget(watch.target),
  events: watch.events, ...(watch.error ? { error: watch.error } : {}) });

const channelLabels: Record<BridgeChannel, string> = { wechat: "微信", feishu: "飞书", qq: "QQ (NapCat)", qqbot: "QQ 官方机器人" };

const sourceDescription = String.raw`(?:当前|这个|该|本)\s*(?:work|任务|会话|对话)`;
const destinationPrefix = String.raw`(?:我的\s*|(?:${sourceDescription}\s*的?\s*)?(?:对应的?\s*)?(?:已(?:经)?)?(?:绑定|关联|连接|链接)的?\s*|对应的?\s*)?`;
const destinationName = String.raw`${destinationPrefix}(飞书|feishu\b|微信|wechat\b|qq\s*官方(?:机器人)?|qqbot\b|qq\b|手机(?:渠道|端|上)?|桌面(?:会话)?|本机(?:对话)?|这里)`;
const deliveryRequest = new RegExp([
  String.raw`(?:发(?:送)?|转发|推送|通知)(?:到|至)\s*${destinationName}`,
  String.raw`(?:通过|在|用|给|从|去)\s*${destinationName}\s*(?:上\s*)?(?:发给我|发(?:一?[条个])?(?:消息|信息)|通知我|告诉我|提醒我)`,
].join("|"), "i");
const sourceMention = new RegExp(sourceDescription, "i");

function assertMobileDestination(query: string, target: BridgeTarget | undefined, sourceId: string): void {
  // Use clear delivery requests only to reject a mismatched tool argument.
  // The destination still comes from the host-issued target and account grant.
  const clauses = query.replace(/“[^“”]*”|「[^「」]*」|『[^『』]*』|"[^"\n]*"|\x60[^\x60]*\x60/g, " ").split(/[，。！？；,;!?\r\n]/);
  const destinations = new Set<string>();
  let boundToSource = false;
  for (const fragment of clauses) {
    const clause = fragment.replace(/\s+/g, " ");
    const match = deliveryRequest.exec(clause);
    if (!match || /不要|不用|别(?!忘)|不能|没|未|如何|怎么|是否|能否|能不能|如果|或者/.test(clause.slice(0, match.index))
      || /^\s*(?:或|和|及|、|\/)/.test(clause.slice(match.index + match[0].length))) continue;
    const name = (match[1] ?? match[2]).toLowerCase().replace(/\s+/g, "");
    if (/桌面|本机|这里/.test(name)) return;
    destinations.add(name);
    boundToSource ||= sourceMention.test(match[0]);
  }
  if (destinations.size !== 1) return;
  const [name] = destinations;
  const channels: readonly BridgeChannel[] = /飞书|feishu/.test(name) ? ["feishu"]
    : /微信|wechat/.test(name) ? ["wechat"]
    : /qqbot|qq官方/.test(name) ? ["qqbot"]
    : name === "qq" ? ["qq", "qqbot"] : BRIDGE_CHANNELS;
  if (target?.kind === "channel" && channels.includes(target.channel as BridgeChannel)
    && (!boundToSource || target.conversationId === sourceId)) return;
  throw new BridgeTargetError("channel_target_mismatch", "用户指定了手机通知位置。请用对应的 channel，或从 list_conversations 选择匹配的本人私聊 targetId。指定当前会话绑定的渠道时，请核对目标的 conversationId。");
}

function noChannelTarget(channel: BridgeChannel): string {
  return `当前没有可用于通知的${channelLabels[channel]}本人私聊。请核对渠道账号，先从该私聊给机器人发一条消息，再到设置的「跨端本人关联」确认本人并开启事实记忆。`;
}

function selectChannelTarget(targets: BridgeTarget[], channel: unknown, targetId?: string): BridgeTarget {
  if (!BRIDGE_CHANNELS.includes(channel as BridgeChannel)) fail("请选择支持的手机渠道");
  const name = channel as BridgeChannel;
  const candidates = targets.filter(target => target.kind === "channel" && target.channel === name);
  if (targetId) {
    const target = candidates.find(item => item.id === targetId);
    if (target) return target;
    throw new BridgeTargetError("channel_target_mismatch", `所选目标不是当前可用的${channelLabels[name]}本人私聊。请按该渠道重新查找收件目标。`);
  }
  if (!candidates.length) throw new BridgeTargetError("channel_not_linked", noChannelTarget(name)
    + (name === "qq" && targets.some(t => t.channel === "qqbot") ? "本机另有 QQ 官方机器人，可通过 channel=qqbot 查询该本人私聊。" : ""));
  if (candidates.length > 1) {
    throw new BridgeTargetError("channel_target_ambiguous", `有多个${channelLabels[name]}本人私聊。请按该渠道查找并确认收件目标。`);
  }
  return candidates[0];
}

export interface BridgeRuntimeDeps {
  store: BridgeWatchStore;
  isOwner(ctx: ToolContext): boolean | Promise<boolean>;
  requesterContext(conversationId: string, scope: string): Promise<ToolContext | null>;
  targets(ctx: ToolContext): Promise<BridgeTarget[]>;
  validateTarget(target: BridgeTarget): Promise<boolean>;
  snapshot(id: string, runId?: string): Promise<BridgeSnapshot | null>;
  heads?(ids: string[]): Promise<BridgeSnapshot[]>;
  active?(id: string, runId: string): Promise<boolean>;
  deliver(target: BridgeTarget, message: string, operationId: string, guard?: { signal?: AbortSignal; canContinue?: () => Promise<boolean> }): Promise<"delivered" | "pending" | "unknown">;
  enqueue(id: string, messageId: string, message: string): Promise<{ ok: boolean; error?: string }>;
  instructionExists(id: string, messageId: string): Promise<boolean>;
  steer: typeof steerConversationRun;
  kick(id: string, messageId: string): Promise<unknown>;
  changed(): void;
}

/** The model supplies references, never recipient addresses or execution permissions. */
export function createConversationBridge(deps: BridgeRuntimeDeps) {
  const immediateSignals = new Map<string, AbortSignal>();
  const requester = (ctx: ToolContext) => ({ conversationId: ctx.conversationId!, scope: ctx.memoryScope || "owner" });
  async function authorized(ctx: ToolContext, mutation = false) {
    ctx.signal?.throwIfAborted();
    if (!ctx.conversationId || !await deps.isOwner(ctx)) throw new BridgeTargetError("owner_required", "仅本人普通对话或已关联且允许事实共享的本人私聊可跨会话协作，请核对跨端本人关联。");
    if (mutation && (ctx.readOnly || !ctx.runId)) fail("当前运行不能创建跨会话操作");
    const targets = await deps.targets(ctx);
    ctx.signal?.throwIfAborted();
    return targets;
  }
  async function source(ctx: ToolContext, id: string, runId?: string) {
    const targets = await authorized(ctx);
    if (!targets.some(item => item.conversationId === id)) fail("该对话不在当前可访问范围，请先查找对话");
    const result = await deps.snapshot(id, runId);
    const current = await authorized(ctx);
    if (!current.some(item => item.conversationId === id)) fail("对话访问范围已改变，请重新查找");
    if (!result || (runId && result.runId !== runId)) throw new BridgeTargetError("source_changed", "对话或指定运行已不存在，请重新查找。");
    return result!;
  }
  const live = (row: BridgeSnapshot) => row.status === "running" || row.status === "waiting_user";
  async function index(ctx: ToolContext, targets: BridgeTarget[]) {
    const ids = [...new Set(targets.map(t => t.conversationId))];
    const rows: BridgeSnapshot[] = [];
    if (deps.heads) return deps.heads(ids);
    for (const id of ids) {
      ctx.signal?.throwIfAborted();
      const row = await deps.snapshot(id);
      if (row) rows.push(row);
    }
    return rows;
  }
  const authorizeWatch = async (watch: BridgeWatch) => {
      if (immediateSignals.get(watch.id)?.aborted) return false;
      // Reconstruct only the authenticated scope. No model-supplied permissions survive here.
      const ctx = await deps.requesterContext(watch.requesterConversationId, watch.requesterScope);
      if (!ctx || !await deps.isOwner(ctx)) return false;
      const targets = await deps.targets(ctx);
      return targets.some(target => target.conversationId === watch.sourceConversationId)
        && await deps.validateTarget(watch.target);
  };
  const engine = new BridgeWatchEngine({ store: deps.store, snapshot: deps.snapshot, active: deps.active,
    authorize: authorizeWatch,
    deliver: (watch, message) => deps.deliver(watch.target, message, `bridge:watch:${watch.id}`, {
      signal: immediateSignals.get(watch.id), canContinue: async () => await authorizeWatch(watch)
        && (watch.report !== undefined || isBridgeWatchEventCurrent(watch, await deps.snapshot(watch.sourceConversationId, watch.sourceRunId))),
    }),
    onError: () => console.warn("[ConversationBridge] 通知检查暂时失败，已保留约定"),
  });
  const operationId = (ctx: ToolContext, args: unknown) => `bridge:${createHash("sha256")
    .update(JSON.stringify([ctx.conversationId, ctx.runId, args])).digest("hex")}`;
  return {
    start: () => engine.start(), stop: () => engine.stop(), pump: () => engine.pump(),
    async list(ctx: ToolContext, args: Args) {
      const targets = await authorized(ctx);
      const channel = BRIDGE_CHANNELS.find(item => item === args.channel);
      const query = text(args.query).toLowerCase();
      // Only complete mode phrases are aliases. "workbench" is still a title.
      const alias = /^(?:(当前|正在(?:运行|工作)?|运行中|进行中|active|running|current)的?\s*)?(work|chat|learn|code|工作任务)(?:\s*(?:会话|对话|任务))?(?:\s*(运行中|进行中|active|running))?$/i.exec(query);
      const mode = args.mode || (alias?.[2] === "工作任务" ? "work" : alias?.[2]);
      const keyword = alias ? "" : query;
      const active = args.status === "active" || Boolean(alias?.[1] || alias?.[3]);
      const recipientsOnly = channel && !mode && !args.status && !keyword;
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(20, Math.floor(args.limit))) : 10;
      const rows = recipientsOnly ? [] : await index(ctx, targets);
      const current = await authorized(ctx);
      const allowed = new Set(current.map(t => t.conversationId));
      const candidates = rows.filter(row => allowed.has(row.conversationId)
        && (!mode || row.mode === mode) && (!keyword || text(row.title).toLowerCase().includes(keyword))
        && (active ? live(row) : !args.status || row.status === args.status));
      candidates.sort((a, b) => Number(live(b)) - Number(live(a)) || b.updatedAt - a.updatedAt);
      const found = candidates.slice(0, limit);
      const foundIds = new Set(found.map(row => row.conversationId));
      const destinations = current.filter(t => channel
        ? t.channel === channel
        : t.kind === "channel" || foundIds.has(t.conversationId) || t.conversationId === ctx.conversationId);
      const activeCount = candidates.filter(live).length;
      const note = [
        !recipientsOnly && (activeCount > 1 ? "有多个活动任务，先核对标题或请用户指定。" :
          !found.length ? "本实例的可见范围内无匹配项。可去掉标题或状态再查，不能据此判断已完成或查询其他设备的独立实例。" :
            "查具体进展用 read_conversation_status，订阅带上 conversationId 和 runId。"),
        channel && !destinations.length ? noChannelTarget(channel)
          + (channel === "qq" && current.some(t => t.channel === "qqbot") ? "另有已关联的 QQ 官方机器人，用 channel=qqbot 查询。" : "")
          : "多个候选时先确认对象。",
      ].filter(Boolean).join("");
      return { conversations: found, activeCount, matchedCount: candidates.length, targets: destinations.slice(0, 100).map(publicTarget), note };
    },
    async read(ctx: ToolContext, args: Args) {
      return { ...await source(ctx, text(args.conversationId), text(args.runId) || undefined), note: "公开进展摘录；不含隐藏思考，不代表未经验证的整体目标已完成。" };
    },
    async send(ctx: ToolContext, args: Args) {
      const targets = await authorized(ctx, true);
      const message = text(args.message);
      if (!message || message.length > 16_000 || !["instruction", "report"].includes(text(args.kind))) fail("请指定 instruction 或 report 以及有效消息");
      const target = args.channel !== undefined
        ? selectChannelTarget(targets, args.channel, text(args.targetId))
        : text(args.targetId) ? targets.find(item => item.id === args.targetId)
          : targets.find(item => item.kind === "conversation" && item.conversationId === args.conversationId);
      if (args.kind === "report") assertMobileDestination(ctx.userQuery, target, ctx.conversationId!);
      if (!target || !await deps.validateTarget(target)) fail("目标不可用，请先查找对话与收件目标");
      if (target!.conversationId === ctx.conversationId && args.kind === "instruction") fail("当前对话请直接继续处理，无需给自己转发任务");
      const expected = text(args.runId);
      const timing = args.timing ?? (expected ? "steer" : "auto");
      const id = operationId(ctx, [target!.id, args.kind, message, ...(args.kind === "instruction" ? [timing, expected] : [])]);
      if (args.kind === "report") {
        await authorized(ctx, true);
        const watch = await engine.watch({ requesterConversationId: ctx.conversationId!, requesterScope: ctx.memoryScope || "owner",
          sourceConversationId: ctx.conversationId!, sourceRunId: ctx.runId!, target: target!, events: ["completed"], report: message }, { idempotencyKey: id });
        if (ctx.signal) immediateSignals.set(watch.id, ctx.signal);
        try {
          if (ctx.signal?.aborted) { await engine.cancel(watch.id, requester(ctx)); ctx.signal.throwIfAborted(); }
          await engine.pump();
          const current = await engine.get(watch.id, requester(ctx));
          return publicWatch(current ?? watch);
        } finally {
          if (ctx.signal?.aborted) await engine.cancel(watch.id, requester(ctx));
          immediateSignals.delete(watch.id);
        }
      }
      if (target!.kind !== "conversation") fail("执行要求只能交给本地对话；外部渠道可发送报告或通知");
      if (await deps.instructionExists(target!.conversationId, id)) return { operationId: id, state: "already_recorded" };
      await authorized(ctx, true);
      const from = await deps.snapshot(ctx.conversationId!);
      const forwarded = `[使用者从另一个对话转交的要求；来源：${JSON.stringify(from?.title ?? ctx.conversationId)}。沿用本对话已有工作区和权限。]\n${message}`;
      await authorized(ctx, true);
      if (!await deps.validateTarget(target!)) fail("目标已变更，消息未入队");
      ctx.signal?.throwIfAborted();
      const current = timing === "queue" ? null : await deps.snapshot(target!.conversationId, expected || undefined);
      const steer = current && live(current) && current.mode !== "chat" && current.runId;
      if (timing === "steer" && !steer || expected && steer !== expected)
        throw new BridgeTargetError("source_changed", "指定运行已结束或不支持插话，未转交到下一轮。请重新核对。");
      await authorized(ctx, true);
      if (!await deps.validateTarget(target!)) fail("目标已变更，消息未入队");
      ctx.signal?.throwIfAborted();
      const result = steer
        ? await deps.steer(target!.conversationId, id, steer, forwarded)
        : await deps.enqueue(target!.conversationId, id, forwarded);
      if (!result.ok) {
        if (steer && result.error === "no-active-run") throw new BridgeTargetError("source_changed", "运行已变更，未改投下一轮。");
        fail(`消息未能入队：${result.error ?? "unknown"}`);
      }
      deps.changed();
      if (!steer) void deps.kick(target!.conversationId, id).catch(() => console.warn("[ConversationBridge] 消息已保留，等待目标对话继续处理"));
      return { operationId: id, state: "queued", target: publicTarget(target!), timing: steer ? "steer" : "queue",
        ...(steer ? { runId: steer } : {}), note: steer
          ? "已登记本轮插话。已派发的操作仍可能完成，下一步会读取新要求。" : "已排入后续轮次，未改变当前运行。" };
    },
    async watch(ctx: ToolContext, args: Args) {
      const targets = await authorized(ctx, true);
      let sourceId = text(args.conversationId) || ctx.conversationId!;
      let runId = text(args.runId);
      // A phone Chat is a requester, never an implicit source. Prefer a pinned reference.
      const implicit = !args.conversationId || sourceId === ctx.conversationId;
      const requestingChat = ctx.privateChannelChat || ctx.mode === "chat" || (!!ctx.channelContext && !ctx.mode);
      const workRequested = args.sourceMode === "work" || /(?:^|[^a-z0-9_])work(?![a-z0-9_])/i.test(ctx.userQuery);
      const currentWork = workRequested || (implicit && requestingChat && !args.sourceMode);
      if (implicit && requestingChat) {
        if (runId || args.sourceMode === "chat") throw new BridgeTargetError("source_changed", "请明确指定要订阅的另一会话及其运行。");
        const mode = workRequested ? "work" : args.sourceMode ?? "work";
        const work = (await index(ctx, targets)).filter(row => row.mode === mode && live(row) && row.conversationId !== ctx.conversationId && row.runId);
        if (work.length > 1) throw new BridgeTargetError("source_ambiguous", `有多个活动 ${mode === "work" ? "Work" : mode}，请先用 list_conversations 核对标题，让用户指定。`);
        if (!work.length) throw new BridgeTargetError("source_unavailable", `当前实例没有可见的活动 ${mode === "work" ? "Work" : mode}，请核对会话。未订阅手机聊天本身。`);
        sourceId = work[0].conversationId;
        runId ||= work[0].runId ?? "";
      }
      const target = args.channel !== undefined
        ? selectChannelTarget(targets, args.channel, text(args.targetId))
        : targets.find(item => item.id === args.targetId);
      assertMobileDestination(ctx.userQuery, target, sourceId);
      if (!target) fail("请使用查找对话返回的 targetId 明确通知位置");
      const snapshot = await source(ctx, sourceId, runId || undefined);
      if ((args.sourceMode && snapshot.mode !== args.sourceMode) ||
        (currentWork && (snapshot.mode !== "work" || (!runId && !live(snapshot))))) {
        throw new BridgeTargetError("source_changed", "未定位到正在进行的 Work，请重新查询并指定运行。");
      }
      if (!snapshot.runId) fail("该对话尚无可订阅的运行");
      const events = Array.isArray(args.events) ? [...new Set(args.events)] : ["completed", "failed", "cancelled", "interrupted"];
      if (!events.length || events.some(event => !EVENTS.includes(event as BridgeWatchEvent))) fail("不支持的通知事件");
      const watch = await engine.watch({ requesterConversationId: ctx.conversationId!, requesterScope: ctx.memoryScope || "owner",
        sourceConversationId: snapshot.conversationId, sourceRunId: snapshot.runId!, target: target!, events: events as BridgeWatchEvent[] },
      { idempotencyKey: operationId(ctx, [snapshot.conversationId, snapshot.runId, target!.id, [...events].sort()]), reusePending: true });
      return publicWatch(watch);
    },
    async manage(ctx: ToolContext, args: Args) {
      await authorized(ctx, args.action === "cancel");
      if (args.action === "list") {
        const visible: BridgeWatch[] = [];
        for (const watch of await deps.store.list()) if (await authorizeWatch(watch)) visible.push(watch);
        await authorized(ctx);
        return { watches: visible.map(publicWatch) };
      }
      if (args.action !== "cancel" || !text(args.watchId)) fail("请指定 list 或 cancel 与 watchId");
      const existing = await deps.store.get(text(args.watchId));
      if (!existing || (!await authorizeWatch(existing) && ctx.memoryScope !== "owner")) fail("找不到可管理的通知约定");
      const watch = await engine.cancel(existing!.id, { conversationId: existing!.requesterConversationId, scope: existing!.requesterScope });
      if (!watch) fail("找不到可管理的通知约定");
      return publicWatch(watch!);
    },
  };
}

export async function readBridgeSnapshot(id: string, runId?: string): Promise<BridgeSnapshot | null> {
  const meta = await chats.getSessionRecord(id);
  if (!meta) return null;
  const run = await getConversationDatabase(app.getPath("userData")).call<{
    runId: string; status: string; updatedAt: number; summary?: string; waitingUser?: boolean; work?: BridgeSnapshot["work"];
  } | null>("runs.bridgeLatest", id, runId);
  if (runId && !run) return null;
  const status = run?.status === "prepared" ? "running" : run?.status ?? "idle";
  const waiting = status === "running" && run && (run.waitingUser || run.work?.phase === "waiting_user" || hasPendingApprovalForRun(run.runId)
    || hasPendingChoiceForRun(run.runId) || hasPendingQuizForRun(run.runId));
  const summary = run?.summary ?? "";
  return { conversationId: id, title: meta.title, mode: meta.mode ?? "work", runId: run?.runId,
    ...(run?.work && { work: run.work }),
    status: waiting ? "waiting_user" : status as BridgeSnapshot["status"], updatedAt: run?.updatedAt ?? meta.updatedAt, summary };
}

let shared: ReturnType<typeof createConversationBridge> | undefined;
export function getConversationBridge() {
  return shared ??= createConversationBridge({
    store: new BridgeWatchStore(path.join(app.getPath("userData"), "conversation-bridge-watches.json")),
    isOwner: isBridgeContextOwner, requesterContext: resolveBridgeRequesterContext, targets: listBridgeTargets, validateTarget: validateBridgeTarget,
    snapshot: readBridgeSnapshot, deliver: deliverBridgeNotification,
    active: (id, runId) => getConversationDatabase(app.getPath("userData")).call<boolean>("runs.bridgeActive", id, runId),
    heads: async ids => {
      const rows = await getConversationDatabase(app.getPath("userData")).call<
        Array<Omit<BridgeSnapshot, "summary" | "status"> & { status: BridgeSnapshot["status"] | "prepared" }>
      >("runs.bridgeHeads", ids);
      return rows.map(({ runId, status, ...meta }) => ({
        ...meta, runId: runId ?? undefined, summary: "",
        status: (status === "prepared" || status === "running")
          ? runId && (hasPendingApprovalForRun(runId) || hasPendingChoiceForRun(runId) || hasPendingQuizForRun(runId)) ? "waiting_user" : "running"
          : status,
      }));
    },
    enqueue: (id, messageId, message) => chats.enqueuePendingMessage(id, { id: messageId, rawContent: message, visibleContent: message }),
    instructionExists: (id, messageId) => getConversationDatabase(app.getPath("userData")).call<boolean>("runs.bridgeInstructionExists", id, messageId),
    steer: steerConversationRun,
    kick: dispatchConversationBridgeMessage, changed: () => broadcastChatsChanged(),
  });
}
