import { app, clipboard, dialog, globalShortcut, net, powerMonitor } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { IPC } from "../../shared/ipc-channels";
import { findSelectedModel, isSelectionId } from "../../shared/profile-selection";
import {
  approvals,
  running,
  type KalinoAction,
  type KalinoPrefs,
  type KalinoReply,
} from "../../shared/kalino";
import type { IpcScope } from "../application/ipc-scope";
import { getActiveChatSessionId } from "../chats/chat-ui-ipc";
import { getSessionRecord } from "../chats/chats-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { toolRegistry } from "../orchestrator/tools/registry/tool-registry";
import { loadGeneralSettings } from "../settings/settings-facade";
import {
  loadModelSettings,
  resolveSelectedModel,
  resolveSessionModelSettings,
} from "../settings/model-settings";
import { reactChatWindow } from "../windows/window-state";
import { KalinoOverlay } from "../windows/kalino-overlay";
import { toastEvents } from "../toast/toast-events";
import type { DesktopControlMenu } from "../tray";
import { KalinoRuntimeHost, isWindowsHost, localRecords, parsePrefs, type Endpoint } from "./kalino-runtime";
import { KalinoService } from "./kalino-service";

const stopKey = "Ctrl+Shift+F12";
const names = { send: "发送", delete: "删除", pay: "付款" };
const replyActions = ["replyHover", "replyHeight", "copyReply", "followUp"];
// Keep unrelated profiles and their credentials out of the run's lifetime.
function desktopEndpoint({
  provider,
  baseUrl,
  apiKey,
  model,
  explicitTransport,
  multimodal,
  responsesClient,
}: Endpoint): Endpoint {
  return { provider, baseUrl, apiKey, model, explicitTransport, multimodal, responsesClient };
}

export function registerKalino(ipc: IpcScope, menu?: (entry?: DesktopControlMenu) => void) {
  if (!isWindowsHost(process.platform, process.arch, process.versions.electron)) return;
  const data = app.getPath("userData"),
    root = join(data, "desktop-control"),
    file = join(root, "settings.json");
  let saved: unknown;
  try {
    if (existsSync(file)) saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* safe defaults */
  }
  const prefs = parsePrefs(saved, loadGeneralSettings().language);
  const host = new KalinoRuntimeHost(
    root,
    join(
      app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"),
      "bin/kalino/cyrene-kalino.exe",
    ),
    (url, opts) => net.fetch(String(url), { ...opts, credentials: "omit" }),
  );
  const stop = () => {
    followUp = undefined;
    void service.stop();
  };
  const overlay = new KalinoOverlay(stop);
  let followUp: { text: string; session?: string } | undefined;
  let origin: { session?: string; prefs: KalinoPrefs } | undefined;
  let background = false;
  let disposed = false,
    shortcut = "",
    stopRegistered = false,
    configuring = false;
  const service = new KalinoService(
    prefs,
    host,
    async (id, prefs) => {
      const settings = loadModelSettings();
      if (prefs.source === "profile") {
        const selected = resolveSelectedModel(settings, prefs);
        if (selected.error) throw Error(selected.error);
        return desktopEndpoint(selected.settings);
      }
      const session = id ? await getSessionRecord(id) : undefined;
      return desktopEndpoint(resolveSessionModelSettings(settings, session ?? {}));
    },
    (state) => {
      if (stopRegistered && !running(state.phase) && state.phase !== "paused") {
        globalShortcut.unregister(stopKey);
        stopRegistered = false;
      }
      overlay.update(state);
      const reply = state.reply;
      if (state.approval) background = false;
      if (background && reply) {
        background = false;
        if (!disposed && !overlay.visible && reply.kind !== "stopped") {
          toastEvents.publishDesktopReply({
            title: reply.kind === "done" ? "桌面操控已完成" : "桌面操控未完成",
            summary: reply.text.replace(/\s+/g, " ").slice(0, 88),
            open: () => {
              if (disposed || service.state.reply !== reply) return;
              overlay.show();
              overlay.update(service.state);
            },
          });
        }
      }
    },
  );
  const state = service.state;
  function begin(task: string, voice: boolean, session?: string, signal?: AbortSignal, replace = false) {
    if (disposed) throw Error("程序正在退出");
    if (!voice && (!task.trim() || task.length > 2000 || task.includes("\0")))
      throw Error("请输入 1 到 2000 字的指令");
    if (service.state.installing || signal?.aborted) throw Error("当前无法启动桌面操控");
    if (!replace && running(state.phase)) throw Error("已有桌面操作正在进行");
    if (!stopRegistered) {
      stopRegistered = globalShortcut.register(stopKey, stop);
      if (!stopRegistered) throw Error("终止快捷键 Ctrl+Shift+F12 被占用，请先释放");
    }
    background = false;
    origin = { session: session ?? getActiveChatSessionId() ?? undefined, prefs: state.prefs };
    const previous = replace && !voice && followUp?.session === origin.session ? followUp?.text : undefined;
    followUp = undefined;
    overlay.show();
    return service.start(task, voice, signal, replace, origin.session, previous);
  }
  function tools() {
    if (!state.prefs.tools) {
      toolRegistry.unregister("desktop_control");
      return;
    }
    toolRegistry.register({
      id: "desktop_control",
      name: "桌面操控",
      category: "system",
      description: "在当前 Windows 桌面完成一次明确的文字指令。会读取屏幕，需要本人在本机批准。",
      risk: "input-control",
      requiresApproval: true,
      needsContext: true,
      enabled: true,
      modes: ["work", "code"],
      restrictToModes: true,
      effectKind: "external_side_effect",
      isConcurrencySafe: () => false,
      sensitiveArgs: true,
      sensitiveOutput: true,
      inputSchema: {
        type: "object",
        properties: { task: { type: "string", description: "要执行的单次桌面任务" } },
        required: ["task"],
      },
      execute: async (args, ctx) => {
        if (
          !state.prefs.tools ||
          !ctx?.conversationId ||
          !["work", "code"].includes(ctx.mode ?? "") ||
          ctx.readOnly ||
          ctx.writeRoot ||
          ctx.channelContext ||
          ctx.privateChannelChat ||
          ctx.securityContext ||
          ctx.allowUserInteraction === false ||
          ctx.permissionMode === "allow_all" ||
          ctx.signal?.aborted ||
          typeof args.task !== "string"
        )
          throw Error("仅支持本机前台的工作或代码任务");
        const session = await getSessionRecord(ctx.conversationId);
        if (!session || session.mode !== ctx.mode || !state.prefs.tools) throw Error("桌面任务已失效");
        const outcome = await begin(args.task, false, ctx.conversationId, ctx.signal);
        if (state.phase !== "stopped" || !service.succeeded) throw Error(outcome);
        return outcome;
      },
    });
  }
  function text() {
    followUp = undefined;
    background = false;
    overlay.show();
    void service.stop("text", "");
    overlay.edit();
  }
  function wake() {
    if (disposed) return;
    if (running(state.phase) || state.phase === "paused") {
      stop();
      return;
    }
    if (overlay.visible) {
      overlay.hide();
      return;
    }
    if (state.prefs.activation === "text") text();
    else void begin("", true).catch(() => service.set({ phase: "error", message: "语音暂时无法启动" }));
  }
  function openFromTray() {
    if (disposed) return;
    if (running(state.phase) || state.phase === "paused" || state.phase === "voice_prompt") {
      background = false;
      overlay.show();
      overlay.update(state);
    } else if (state.prefs.activation === "text") text();
    else if (!overlay.visible) wake();
  }
  const refreshMenu = () => menu?.({ shortcut, open: openFromTray });
  function bind(next: string) {
    if (next === shortcut) return;
    if (
      next === stopKey ||
      !globalShortcut.register(next, () => {
        try {
          wake();
        } catch {
          service.set({ phase: "error", message: "快捷键不可用" });
        }
      })
    )
      throw Error("快捷键被占用，请换一个组合");
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut = next;
    service.set({ shortcutError: undefined });
  }
  try {
    bind(prefs.shortcut);
  } catch {
    service.set({ shortcutError: "唤起快捷键被占用，请更换" });
  }
  refreshMenu();
  tools();
  powerMonitor.on("lock-screen", stop);
  powerMonitor.on("suspend", stop);
  app.on("before-quit", stop);
  const confirm = async (message: string, detail: string) => {
    const w = reactChatWindow;
    if (!w || w.isDestroyed() || disposed) return false;
    const result = await dialog.showMessageBox(w, {
      type: "warning",
      buttons: ["取消", "确认"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message,
      detail,
    });
    return !disposed && result.response === 1;
  };
  async function configure(key: keyof KalinoPrefs, value: unknown) {
    if (configuring || running(state.phase) || state.installing || state.phase === "paused")
      throw Error("请先停止操控");
    if (typeof key !== "string" || !Object.hasOwn(state.prefs, key)) throw Error("未知选项");
    const next = parsePrefs({
      ...state.prefs,
      [key]: value,
      ...(key === "profileId" ? { modelId: undefined } : {}),
    });
    if (next[key] !== value) throw Error("请选择有效的设置或快捷键");
    if (key === "profileId" || key === "modelId") {
      if (!isSelectionId(value) || next.source !== "profile") throw Error("请先选择指定模型");
      const match = findSelectedModel(loadModelSettings().modelProfiles ?? [], next);
      if (match.error) throw Error(match.error);
      next.modelId = match.model;
    }
    configuring = true;
    try {
      if ((approvals as readonly string[]).includes(key) && value === false && state.prefs[key] === true) {
        const title = names[key as keyof typeof names];
        if (
          !(await confirm(
            "关闭" + title + "前询问？",
            "之后的桌面任务可以直接执行" + title + "。重新开启后才会再次询问。",
          ))
        )
          return;
      }
      if (disposed || running(state.phase)) throw Error("设置已失效，请重试");
      const old = shortcut;
      if (key === "shortcut") bind(next.shortcut);
      try {
        mkdirSync(root, { recursive: true });
        writeFileSync(file + ".tmp", JSON.stringify(next), "utf8");
        renameSync(file + ".tmp", file);
      } catch {
        if (old && old !== shortcut) bind(old);
        throw Error("无法保存桌面操控设置");
      }
      service.set({ prefs: next });
      followUp = undefined;
      if (key === "shortcut") refreshMenu();
      if (key === "tools") tools();
    } finally {
      configuring = false;
    }
  }
  ipc.handle(IPC.KALINO_APPROVE, (event, input: KalinoAction) => {
    if (overlay.identify(event) !== "overlay" || input?.op !== "approve" || typeof input.allow !== "boolean")
      throw Error("无效确认");
    service.approve(input.id, input.allow);
    return { state };
  });
  ipc.handle(IPC.KALINO_CONTROL, async (event, input: KalinoAction): Promise<KalinoReply> => {
    const from = overlay.identify(event);
    if (!input || typeof input !== "object" || disposed) throw Error("无效请求");
    if (
      from === "overlay" &&
      !(
        ["status", "text", "voice", "stop", "pause", "hide", "edit", "task", "cancelInstall"].includes(
          input.op,
        ) ||
        replyActions.includes(input.op) ||
        (input.op === "install" && input.what === "voice")
      )
    )
      throw Error("请在设置中操作");
    if (from !== "overlay" && replyActions.includes(input.op)) throw Error("请在桌面气泡中操作");
    try {
      switch (input.op) {
        case "status":
          return { state: from === "overlay" ? overlay.snapshot(state) : state };
        case "replyHover":
          if (typeof input.inside === "boolean") overlay.hover(input.inside);
          break;
        case "replyHeight":
          overlay.measure(input.height);
          break;
        case "copyReply": {
          const value = state.reply?.text;
          if (!value || !overlay.visible) throw Error("回复已经收起");
          const part = input.selection;
          clipboard.writeText(typeof part === "string" && part && value.includes(part) ? part : value);
          break;
        }
        case "followUp": {
          const reply = state.reply;
          if (!reply || !overlay.visible) throw Error("回复已经收起");
          text();
          if (reply.kind === "done" && origin?.prefs === state.prefs)
            followUp = { text: reply.text, session: origin.session };
          break;
        }
        case "detect":
          await service.detect();
          break;
        case "show":
          wake();
          break;
        case "stop":
          await service.stop();
          break;
        case "pause":
          await service.stop("paused", "已暂停");
          break;
        case "hide":
          followUp = undefined;
          if (
            from === "overlay" &&
            !state.voice &&
            (state.phase === "starting" || state.phase === "acting")
          ) {
            background = true;
          } else if (!state.reply) await service.stop();
          overlay.hide();
          break;
        case "text":
          text();
          break;
        case "edit":
          if (from === "overlay" && state.phase === "text" && !state.approval) overlay.edit();
          break;
        case "voice":
          void begin("", true, undefined, undefined, true).catch(() => {});
          break;
        case "configure":
          await configure(input.key, input.value);
          break;
        case "update":
          await service.detect();
          service.set({ update: await host.latest() });
          break;
        case "install":
          if (input.what !== "program" && input.what !== "voice") throw Error("未知安装项");
          await service.install(input.what);
          break;
        case "cancelInstall":
          service.cancelInstall();
          break;
        case "records":
          return { state, records: await localRecords(host.runs) };
        case "clear":
          if (await confirm("清理最近 14 天操控记录？", "将删除这些运行目录及其中的截图，无法恢复。")) {
            if (running(state.phase) || state.phase === "paused") throw Error("请先停止操控");
            await localRecords(host.runs, true);
          }
          return { state, records: await localRecords(host.runs) };
        case "task": {
          if (
            typeof input.task !== "string" ||
            !input.task.trim() ||
            input.task.length > 2000 ||
            input.task.includes("\0")
          )
            throw Error("请输入 1 到 2000 字的指令");
          const id = input.session;
          if (
            id !== undefined &&
            (from !== "main" ||
              typeof id !== "string" ||
              !id ||
              id.length > 160 ||
              !(await getSessionRecord(id)))
          )
            throw Error("无法核对会话");
          const session = id ?? getActiveChatSessionId() ?? undefined;
          const result = await begin(input.task, false, session, undefined, from === "overlay");
          if (session && !disposed && (await getSessionRecord(session))) {
            const journal = new ConversationJournalService(getConversationTranscriptStore(data));
            const messageId = randomUUID(),
              summary = "桌面操控 · " + result;
            await journal.appendBridgeNotification(session, {
              runId: "desktop-" + randomUUID(),
              assistantTurnId: messageId,
              text: summary,
            });
            return { state, result: summary, messageId };
          }
          return { state, result };
        }
        default:
          throw Error("不支持该操作");
      }
      return { state };
    } catch (e) {
      return {
        state,
        error:
          e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)
            ? e.message
            : "未能完成操作，请检查连接和本机权限",
      };
    }
  });
  return async () => {
    disposed = true;
    menu?.();
    powerMonitor.off("lock-screen", stop);
    powerMonitor.off("suspend", stop);
    app.off("before-quit", stop);
    if (shortcut) globalShortcut.unregister(shortcut);
    if (stopRegistered) globalShortcut.unregister(stopKey);
    toolRegistry.unregister("desktop_control");
    overlay.dispose();
    await service.dispose();
  };
}
