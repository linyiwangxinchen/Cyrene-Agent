import { app, clipboard, dialog, globalShortcut, powerMonitor } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { paintPath } from "./freefall-apps";
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { IPC } from "../../shared/ipc-channels";
import { findSelectedModel, isSelectionId } from "../../shared/profile-selection";
import {
  approvals,
  running,
  type FreefallAction,
  type FreefallPrefs,
  type FreefallReply,
} from "../../shared/freefall";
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
import { FreefallOverlay } from "../windows/freefall-overlay";
import { spawn } from "node:child_process";
import { getAsrConfig } from "../asr/asr-config";
import { createAsrStream, type AsrStreamSession } from "../asr/asr-dispatcher";
import { toastEvents } from "../toast/toast-events";
import type { DesktopControlMenu } from "../tray";
import {
  FreefallRuntimeHost,
  isWindowsHost,
  localRecords,
  parsePrefs,
  type Endpoint,
} from "./freefall-runtime";
import { OpenSkyService } from "../opensky/service";
import { desktopWorkTurn, type DesktopThread } from "../opensky/work-turn";
import { referenceRenderer } from "../opensky/reference-image";
import type { ImageGenerationSettings } from "../../shared/image-generation";
import { findMaterial, type Research } from "../opensky/desktop-research";
import { drawingImage, loadReference, type Sketch } from "./pencil-session";
import { writeFile } from "node:fs/promises";

const stopKey = "Ctrl+Shift+F12";
const names = { send: "发送", delete: "删除", pay: "付款" };
const overlayActions = [
  "replyHover",
  "replyHeight",
  "copyReply",
  "followUp",
  "retryForeground",
  "transcribe",
  "drawingOptions",
  "pencil",
  "openDrawing",
];
async function openPaintFile(paint: string, path: string) {
  await new Promise<void>((ok, fail) => {
    const p = spawn(paint, [path], { windowsHide: false, shell: false, stdio: "ignore" });
    p.once("spawn", () => {
      p.unref();
      ok();
    });
    p.once("error", () => fail(Error("已保存，请自行打开")));
  });
}
// Keep unrelated profiles and their credentials out of the run's lifetime.
function desktopEndpoint({
  provider,
  baseUrl,
  apiKey,
  model,
  explicitTransport,
  multimodal,
  responsesClient,
  chatRequestTimeoutSec,
  imageGeneration,
}: Endpoint & { imageGeneration?: ImageGenerationSettings }): Endpoint {
  return {
    provider,
    baseUrl,
    apiKey,
    model,
    explicitTransport,
    multimodal,
    responsesClient,
    chatRequestTimeoutSec,
    renderReference: referenceRenderer(imageGeneration),
  };
}

export function registerFreefall(
  ipc: IpcScope,
  menu?: (entry?: DesktopControlMenu) => void,
  onMissing?: () => void,
) {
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
  const host = new FreefallRuntimeHost(
    root,
    join(
      app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"),
      "bin/freefall/cyrene-freefall.exe",
    ),
    () => ({ paint: paintPath(), folder: app.getPath("pictures") }),
  );
  let speech: AsrStreamSession | undefined;
  function cancelSpeech() {
    speech?.cancel?.();
    speech = undefined;
  }
  const stop = () => {
    cancelSpeech();
    followUp = undefined;
    service.stop();
  };
  const overlay = new FreefallOverlay((problem, retry) => {
    // Losing the approval surface must always stop the old task. Recovery
    // only opens an empty editor, never replays an instruction or enables audio.
    stop();
    if (!problem || disposed) return;
    if (retry) {
      try {
        openCompatibleText(problem);
        return;
      } catch {
        /* Leave a visible diagnostic even if BrowserWindow creation fails. */
      }
    }
    service.set({ windowNotice: problem + "。请完全退出后重新打开昔涟，或重新安装当前版本。" });
  });
  let followUp: { text: string; session?: string; thread?: DesktopThread } | undefined;
  let origin: { task?: string; session?: string; prefs: FreefallPrefs; thread?: DesktopThread } | undefined;
  let background = false;
  let disposed = false,
    shortcut = "",
    stopRegistered = false,
    configuring = false;
  let menuActive = false;
  const service = new OpenSkyService(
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
      const active = running(state.phase) || state.phase === "paused";
      if (active !== menuActive) {
        menuActive = active;
        if (!disposed) refreshMenu();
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
  let sketch: Sketch | undefined;
  let picking = false;
  let exporting = false;
  function clearSketch() {
    sketch = undefined;
    if (state.target?.id === "pencil") service.set({ target: undefined });
  }
  async function researchAccess(mode: "work" | "code") {
    const settings = loadGeneralSettings();
    const { currentToolPermission } = await import("../permission.js");
    const enabled = (id: string) =>
      toolRegistry.getEnabledToolsForMode(mode, settings.toolModeOverrides).find((tool) => tool.id === id);
    const allowed = (id: string) => {
      const tool = enabled(id);
      return (
        !!tool &&
        !tool.requiresDeviceElevation &&
        tool.effectKind === "read" &&
        currentToolPermission({
          toolId: id,
          risk: tool.risk ?? "safe",
          effect: "read",
          requireApproval: tool.requiresApproval,
        }).policy === "allow"
      );
    };
    return { enabled, allowed, settings };
  }
  function materials(
    session: string | undefined,
    original: string,
    workRoot?: string,
    thread?: DesktopThread,
  ): Research {
    return async (topic, drawing, signal) => {
      const source = thread?.id ?? session;
      const record = source ? await getSessionRecord(source) : undefined;
      const mode = record?.mode === "code" ? "code" : "work";
      const workspace =
        record?.mode === "code" || record?.mode === "work"
          ? record.workspaceBinding?.workspaceRoot
          : undefined;
      const { enabled, allowed, settings } = await researchAccess(mode);
      signal.throwIfAborted();
      return findMaterial(
        original,
        topic,
        drawing,
        {
          root: !workRoot || workspace === workRoot ? workspace : undefined,
          allowed,
          search:
            settings.searchEngine !== "off"
              ? async (query, signal) => {
                  const tool = enabled("web_search");
                  if (!tool || !allowed("web_search")) throw Error("未启用联网搜索");
                  return tool.execute({ query }, { signal, userQuery: query, mode });
                }
              : undefined,
        },
        signal,
      );
    };
  }
  function begin(
    task: string,
    session?: string,
    signal?: AbortSignal,
    follow = false,
    original = task,
    workRoot?: string,
    standalone = false,
    retry = false,
  ) {
    if (disposed) throw Error("程序正在退出");
    if (!task.trim() || task.length > 2000 || task.includes("\0")) throw Error("请输入 1 到 2000 字的指令");
    if (configuring || picking || signal?.aborted) throw Error("当前无法启动桌面操控");
    const painting = state.target?.id === "pencil";
    if (painting && (!follow || !sketch)) throw Error("独立画图只能从悬浮窗发起，请重新选择");
    if (running(state.phase)) throw Error("已有桌面操作正在进行");
    if (!stopRegistered) {
      stopRegistered = globalShortcut.register(stopKey, stop);
      if (!stopRegistered) throw Error("终止快捷键 Ctrl+Shift+F12 被占用，请先释放");
    }
    background = false;
    const source = session ?? getActiveChatSessionId() ?? undefined;
    const continuation = follow && (followUp?.thread || followUp?.session === source) ? followUp : undefined;
    const thread = standalone && !painting ? (continuation?.thread ?? {}) : undefined;
    origin = {
      task: standalone && !painting ? task : undefined,
      session: continuation?.thread ? continuation.session : source,
      prefs: state.prefs,
      thread,
    };
    const previous = continuation?.thread?.lastTask
      ? "上一轮指令 · " + continuation.thread.lastTask + "\n上次结果 · " + continuation.text
      : continuation?.text;
    followUp = undefined;
    overlay.show();
    const drawing = painting ? sketch : undefined;
    sketch = undefined;
    return service.start(
      task,
      signal,
      origin.session,
      retry ? "后台输入未得到响应。重新观察当前状态，只完成缺少的步骤，禁止重复已经生效的输入。" : previous,
      drawing,
      materials(origin.session, original, workRoot, thread),
      original,
      thread
        ? desktopWorkTurn(
            thread,
            state.prefs,
            data,
            app.getPath("documents"),
            async () => {
              const { allowed, settings } = await researchAccess("work");
              const ok = allowed("web_search");
              return { api: ok && settings.searchEngine !== "off", browser: ok && state.prefs.browserHelp };
            },
            () => {
              if (reactChatWindow && !reactChatWindow.isDestroyed())
                reactChatWindow.webContents.send(IPC.CHATS_CHANGED);
            },
          )
        : undefined,
      retry,
    );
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
      description:
        "在本机 Windows 桌面连续完成整项任务。操作应用时会向视觉模型发送所有屏幕的可见画面和目标窗口控件。新建独立素描只查看画稿和参考图。可自行打开应用、定位窗口和查找参考。把完整目标交给它，不要拆成逐次点击。",
      risk: "input-control",
      // The user opts in via prefs.tools. Honor the host's live policy, including
      // per-action/explicit confirmations and denials, without a second blanket prompt.
      requiresApproval: false,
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
        const outcome = await begin(
          args.task,
          ctx.conversationId,
          ctx.signal,
          false,
          ctx.userQuery ?? "",
          ctx.resolvedWorkspaceRoot,
        );
        if (state.phase !== "stopped" || !service.succeeded) throw Error(outcome);
        return outcome;
      },
    });
  }
  function text() {
    cancelSpeech();
    followUp = undefined;
    background = false;
    overlay.show();
    service.stop("text", "");
    overlay.edit();
  }
  function openCompatibleText(problem?: string) {
    overlay.useCompatibleWindow();
    text();
    service.set({
      windowNotice: (problem ? problem + "，" : "") + "本次运行使用不透明小窗，已切回文字输入。",
    });
  }
  function wake() {
    if (disposed) return;
    if (running(state.phase) || state.phase === "paused") {
      stop();
      return;
    }
    if (overlay.visible) {
      if (state.phase === "choosing") service.stop();
      clearSketch();
      overlay.hide();
      return;
    }
    activate();
  }
  function activate() {
    if (state.prefs.activation === "voice") voice();
    else text();
  }
  function voice() {
    stop();
    overlay.show();
    if (!getAsrConfig()) {
      service.set({ phase: "error", message: "请先在设置中配置语音识别，或改用文字" });
      return;
    }
    service.set({ phase: "listening", message: "正在听", reply: undefined });
  }
  function showControl() {
    if (disposed) return;
    if (running(state.phase) || (state.phase === "choosing" && overlay.visible)) {
      background = false;
      overlay.show();
      overlay.update(state);
    } else activate();
  }
  let checking = false;
  async function trigger() {
    if (disposed) return;
    try {
      if (running(state.phase) || state.phase === "paused" || overlay.visible) {
        wake();
        return;
      }
      if (checking) return;
      checking = true;
      try {
        const runtime = await host.detect();
        if (disposed || overlay.visible || menuActive) return;
        if (!runtime.compatible) {
          service.set({ runtime });
          onMissing?.();
          return;
        }
        wake();
      } finally {
        checking = false;
      }
    } catch {
      service.set({ phase: "error", message: "未能唤起桌面操控" });
    }
  }
  function refreshMenu() {
    menu?.({ shortcut, active: menuActive, open: trigger });
  }
  function bind(next: string) {
    if (next === shortcut) return;
    if (next === stopKey || !globalShortcut.register(next, trigger))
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
  async function configure(key: keyof FreefallPrefs, value: unknown) {
    if (configuring || running(state.phase) || state.phase === "paused") throw Error("请先停止操控");
    if (typeof key !== "string" || !Object.hasOwn(state.prefs, key)) throw Error("未知选项");
    const next = parsePrefs({
      engine: "opensky",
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
      if (
        key === "execution" &&
        value === "foreground" &&
        state.prefs.execution !== "foreground" &&
        !(await confirm(
          "允许使用系统鼠标和键盘？",
          "会激活目标窗口，输入中文时可能暂用剪贴板。移动鼠标或按 Ctrl+Shift+F12 可停止。此设置也适用于已允许的工作和代码任务。",
        ))
      )
        return;
      if ((approvals as readonly string[]).includes(key) && value === false && state.prefs[key] === true) {
        const title = names[key as keyof typeof names];
        if (
          !(await confirm(
            "关闭" + title + "前询问？",
            "之后的桌面任务将不再单独询问是否" + title + "。目标不明或触发安全规则时仍需确认。",
          ))
        )
          return;
      }
      if (disposed || running(state.phase)) throw Error("设置已失效，请重试");
      const old = shortcut;
      if (key === "shortcut") bind(next.shortcut);
      try {
        mkdirSync(root, { recursive: true });
        writeFileSync(file + ".tmp", JSON.stringify({ ...next, engine: "opensky" }), "utf8");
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
  ipc.handle(IPC.FREEFALL_APPROVE, (event, input: FreefallAction) => {
    if (overlay.identify(event) !== "overlay" || input?.op !== "approve" || typeof input.allow !== "boolean")
      throw Error("无效确认");
    service.approve(input.id, input.allow);
    return { state };
  });
  ipc.handle(IPC.FREEFALL_CONTROL, async (event, input: FreefallAction): Promise<FreefallReply> => {
    const from = overlay.identify(event);
    if (!input || typeof input !== "object" || disposed) throw Error("无效请求");
    if (
      from === "overlay" &&
      !(
        ["status", "overlayReady", "text", "voice", "stop", "pause", "hide", "edit", "task"].includes(
          input.op,
        ) || overlayActions.includes(input.op)
      )
    )
      throw Error("请在设置中操作");
    if (from !== "overlay" && overlayActions.includes(input.op)) throw Error("请在桌面气泡中操作");
    try {
      switch (input.op) {
        case "overlayReady":
          if (from !== "overlay") throw Error("仅限悬浮窗确认");
          overlay.ready();
          break;
        case "compatText":
          if (running(state.phase) || state.phase === "paused") throw Error("请先停止操控");
          openCompatibleText();
          break;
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
        case "openDrawing": {
          const data = service.currentDrawing();
          if (!data || exporting || !overlay.visible) throw Error("画稿已失效");
          exporting = true;
          overlay.hover(true);
          try {
            const paint = paintPath();
            const saved = await dialog.showSaveDialog({
              title: "另存完成时的画稿并用系统画图打开",
              defaultPath: join(app.getPath("pictures"), "素描-" + Date.now() + ".png"),
              filters: [{ name: "PNG 图片", extensions: ["png"] }],
            });
            if (saved.canceled || !saved.filePath) break;
            const path = saved.filePath;
            if (disposed || data !== service.currentDrawing() || !/^[A-Za-z]:\\.*\.png$/i.test(path))
              throw Error("请选择本机上的新 PNG 文件");
            await writeFile(path, drawingImage(data).toPNG(), { flag: "wx" }).catch(() => {
              throw Error("需要可写的新文件名");
            });
            await openPaintFile(paint, path);
          } finally {
            exporting = false;
            if (!disposed) overlay.hover(false);
          }
          break;
        }
        case "retryForeground": {
          const prior = origin;
          if (
            !overlay.visible ||
            !prior?.task ||
            state.reply?.kind !== "error" ||
            !state.reply.retryForeground ||
            prior.prefs !== state.prefs ||
            running(state.phase)
          )
            throw Error("本次无法切换，请重新下达指令");
          followUp = { text: state.reply.text, session: prior.session, thread: prior.thread };
          await begin(prior.task, prior.session, undefined, true, prior.task, undefined, true, true);
          break;
        }
        case "followUp": {
          const reply = state.reply;
          if (!reply || !overlay.visible) throw Error("回复已经收起");
          text();
          if (
            origin?.prefs === state.prefs &&
            (reply.kind === "done" || (reply.kind === "error" && origin.thread?.id))
          )
            followUp = {
              text: reply.text,
              session: origin.session,
              thread: origin.thread?.id ? origin.thread : undefined,
            };
          break;
        }
        case "detect":
          await service.detect();
          break;
        case "show":
          // A button can be clicked twice, including while the renderer is still loading.
          // Only the global shortcut toggles visibility.
          showControl();
          break;
        case "stop":
          stop();
          break;
        case "pause":
          cancelSpeech();
          service.stop("paused", "已暂停");
          break;
        case "drawingOptions":
          if (running(state.phase)) throw Error("请先停止操控");
          followUp = undefined;
          overlay.show();
          service.set({ phase: "choosing", reply: undefined, message: "" });
          break;
        case "pencil": {
          if (
            state.phase !== "choosing" ||
            !overlay.visible ||
            picking ||
            typeof input.reference !== "boolean" ||
            (input.color !== undefined && typeof input.color !== "boolean") ||
            (input.color && !input.reference)
          )
            throw Error("请在绘图面板选择画图方式");
          picking = true;
          try {
            const color = input.color ? { paint: paintPath(), folder: app.getPath("pictures") } : undefined;
            if (color) await host.prepareColor();
            else await host.preparePencil();
            let reference: Electron.NativeImage | undefined;
            if (input.reference) {
              const result = await dialog.showOpenDialog({
                title: color
                  ? "彩铅参考图 · 发送给视觉模型，画稿存到图片文件夹，请保持画图在前台"
                  : "选择参考图 · 发送时会交给视觉模型",
                properties: ["openFile"],
                filters: [{ name: "图片", extensions: ["png", "jpeg", "jpg"] }],
              });
              if (result.canceled || !result.filePaths[0]) break;
              reference = await loadReference(result.filePaths[0]);
            }
            if (disposed || state.phase !== "choosing" || !overlay.visible) throw Error("绘图选择已失效");
            sketch = { reference, color };
            service.set({
              target: {
                id: "pencil",
                name: color ? "彩铅" : reference ? "参考图" : "独立画图",
                title: color
                  ? "保持画图在前台，画稿存入图片文件夹"
                  : reference
                    ? "按参考图画素描"
                    : "新建空白画纸",
              },
            });
            text();
          } finally {
            picking = false;
          }
          break;
        }
        case "hide":
          cancelSpeech();
          if (!running(state.phase)) clearSketch();
          followUp = undefined;
          if (from === "overlay" && (state.phase === "starting" || state.phase === "acting")) {
            background = true;
          } else if (!state.reply) await service.stop();
          overlay.hide();
          break;
        case "text":
          if (state.phase === "choosing") clearSketch();
          text();
          break;
        case "edit":
          if (from === "overlay" && state.phase === "text" && !state.approval) overlay.edit();
          break;
        case "voice":
          voice();
          break;
        case "transcribe": {
          const cfg = getAsrConfig();
          if (
            !cfg ||
            !overlay.visible ||
            state.phase !== "listening" ||
            speech ||
            !(input.pcm instanceof Uint8Array) ||
            !input.pcm.length ||
            input.pcm.length > 960000 ||
            input.pcm.length % 2
          )
            throw Error("录音无效，请重试");
          let transcript = "";
          const stream = (speech = createAsrStream(
            cfg,
            () => {},
            (t) => {
              transcript = t;
            },
          ));
          try {
            await stream.start();
            if (speech !== stream) throw Error();
            stream.sendAudio(Buffer.from(input.pcm));
            const result = (await stream.stop()) || transcript;
            if (speech !== stream || disposed || state.phase !== "listening") throw Error();
            speech = undefined;
            text();
            return {
              state,
              result: result.trim().slice(0, 2000),
              error: result.trim() ? undefined : "没有听清，请再试一次",
            };
          } catch {
            if (speech === stream) text();
            throw Error("语音识别未完成，请检查语音设置");
          }
        }
        case "configure":
          await configure(input.key, input.value);
          break;
        case "records":
          return { state, records: await localRecords(host.runs) };
        case "clear":
          if (await confirm("清理最近 14 天操控记录？", "将删除本机的操控步骤记录，无法恢复。")) {
            if (running(state.phase) || state.phase === "paused") throw Error("请先停止操控");
            await localRecords(host.runs, true);
          }
          return { state, records: await localRecords(host.runs) };
        case "task": {
          if (
            state.phase === "choosing" ||
            (from === "overlay" && (!overlay.visible || state.phase !== "text"))
          )
            throw Error("请先返回输入框核对指令");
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
          const result = await begin(
            input.task,
            session,
            undefined,
            from === "overlay",
            input.task,
            undefined,
            true,
          );
          if (from === "main" && session && !disposed && (await getSessionRecord(session))) {
            const journal = new ConversationJournalService(getConversationTranscriptStore(data));
            const messageId = randomUUID(),
              summary =
                "桌面操控 · " +
                (state.reply?.kind === "done"
                  ? "已完成"
                  : state.reply?.kind === "error"
                    ? "未完成"
                    : "已停止") +
                (state.reply?.steps ? " · 已执行 " + state.reply.steps + " 步" : "") +
                " · " +
                result.slice(0, 180);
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
    cancelSpeech();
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
