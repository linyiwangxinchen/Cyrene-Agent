import { IPC } from "../../shared/ipc-channels";
import { hasTurnReceipt, RESUME_WINDOW_MS } from "../../shared/web-realtime";
import { RealtimeClient } from "./realtime-client";
import { installRandomUuidFallback } from "./crypto-compat";
import { publishWebMoment } from "./moment-upload";

type Listener = (event: unknown, ...args: any[]) => void;
const listeners = new Map<string, Set<Listener>>();
const running = new Set<string>();
const finished = new Set<string>();

export function dispatch(channel: string, ...args: unknown[]): void {
  if (channel === IPC.AGUI_EVENT) {
    const event = args[0] as { runId?: string; type?: string } | undefined;
    if (event?.runId) {
      if (event.type === "RUN_STARTED") running.add(event.runId);
      if (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR") {
        running.delete(event.runId);
        finished.add(event.runId);
        if (finished.size > 128) finished.delete(finished.values().next().value!);
      }
    }
  }
  for (const listener of listeners.get(channel) ?? []) {
    try { listener({}, ...args); } catch (error) { console.warn("[Web IPC] 事件处理失败", channel, error); }
  }
}

const realtime = new RealtimeClient(
  (channel, args) => dispatch(channel, ...mapResources(args)),
  () => {
    for (const runId of running) dispatch(IPC.AGUI_EVENT, {
      type: "RUN_ERROR", runId, code: "E_REALTIME_INTERRUPTED",
      message: "已无法恢复完整的运行记录。工具可能已执行，请先核对工作区和会话记录，再决定是否继续。",
    });
  },
  () => { resetVoiceTransport(); dispatch(IPC.CALL_STATE, { state: "ENDED" }); },
  state => window.dispatchEvent(new CustomEvent("cyrene:realtime", { detail: state })),
);

export function connectCore(): Promise<void> { return realtime.connect(); }

const READ_ONLY = new Set<string>([
  IPC.AGUI_LIST_TASKS, IPC.WORKSPACE_FILES_LIST, IPC.WORKSPACE_FILES_READ, IPC.CHATS_GET, IPC.CHATS_GET_PAGE,
  IPC.CHATS_LIST, IPC.CHATS_PENDING_LIST, IPC.CHATS_GET_WORKSPACE, IPC.SETTINGS_GET_GENERAL, IPC.UI_THEME_GET, IPC.UI_THEME_RADIUS_GET, IPC.REVIEW_GET,
]);

function serialize(body: unknown): string {
  return JSON.stringify(body, (_key, value) => {
    if (Object.prototype.toString.call(value) !== "[object ArrayBuffer]" && !ArrayBuffer.isView(value)) return value;
    const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
    let binary = ""; for (let offset = 0; offset < bytes.length; offset += 4096) binary += String.fromCharCode(...bytes.subarray(offset, offset + 4096));
    return { __cyreneBinary: "base64", data: btoa(binary) };
  });
}

async function request(operation: string, body: string, token: string, receipt?: string, timeoutMs?: number) {
  const controller = new AbortController();
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    const response = await fetch(`/api/core/${operation}`, {
      method: "POST", credentials: "same-origin", signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-Cyrene-Client": token,
        ...(receipt ? { "X-Cyrene-Run-Receipt": receipt } : {}) },
      body,
    });
    if (response.status === 401 && realtime.token === token) realtime.expire();
    const payload = await response.json();
    return { response, payload };
  } finally {
    clearTimeout(timer);
  }
}

/** A missing HTTP reply is ambiguous. Query the original run, never resubmit it. */
async function recoverAcknowledgement(receipt: string, session: string, deadline: number): Promise<any> {
  let missing = 0;
  while (Date.now() < deadline && realtime.session === session) {
    try {
      await connectCore();
      if (realtime.session !== session || Date.now() >= deadline) break;
      const { response, payload } = await request("run-receipt", "{}", realtime.token, receipt, Math.min(8_000, deadline - Date.now()));
      if (realtime.session !== session) break;
      if (response.ok) return payload;
      if (response.status === 404 && ++missing >= 2) break;
      if (![404, 409, 502, 503, 504].includes(response.status)) break;
    } catch { /* 由 WebSocket 重新协商会话，再查询原确认 */ }
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  throw Object.assign(new Error("未能确认本次请求是否已启动。请先检查会话和工作区，再决定是否继续。"), { code: "E_RECEIPT_UNCERTAIN" });
}

function waitUntilOnline(): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("online", finish);
      resolve();
    };
    const timer = setTimeout(finish, 8_000);
    window.addEventListener("online", finish, { once: true });
    if (navigator.onLine !== false) finish();
  });
}

export async function coreRequest(operation: string, body: unknown): Promise<any> {
  const { channel, args } = (body ?? {}) as { channel?: string; args?: Array<{ mutationKey?: unknown }> };
  // Presentation patches are deduplicated by their original mutation key in the transcript journal.
  const checkpoint = channel === IPC.CTA_PRESENTATION_CHECKPOINT && typeof args?.[0]?.mutationKey === "string" && !!args[0].mutationKey;
  const canRepeat = operation === "invoke" && !!channel && (READ_ONLY.has(channel) || checkpoint);
  const previous = realtime.session;
  if (previous && navigator.onLine === false && (canRepeat || channel === IPC.CHATS_PENDING_ADJUST)) {
    await waitUntilOnline();
    if (previous !== realtime.session) throw new Error("实时会话已更换，请重新检查会话状态。");
  }
  await connectCore();
  const isRun = operation === "invoke" && channel === IPC.AGUI_RUN;
  const session = realtime.session;
  const receipt = session && hasTurnReceipt(operation, channel) ? crypto.randomUUID() : undefined;
  const deadline = Date.now() + RESUME_WINDOW_MS;
  const present = isRun ? rememberRun : mapResources;
  const timeoutMs = canRepeat || receipt ? 25_000 : undefined;
  const serialized = serialize(body);
  for (let attempt = 0; ; attempt++) {
    if (session && session !== realtime.session) throw new Error("实时会话已更换，请重新检查会话状态。");
    const token = realtime.token;
    let result;
    try {
      result = await request(operation, serialized, token, receipt, timeoutMs);
    } catch (error) {
      if (receipt) return present(await recoverAcknowledgement(receipt, session, deadline));
      if (!canRepeat || attempt || (session && realtime.session !== session)) throw error;
      if (navigator.onLine === false) await waitUntilOnline();
      await connectCore();
      continue;
    }
    const { response, payload } = result;
    if (response.ok) {
      if (session && session !== realtime.session) {
        const error = new Error("实时会话已更换，请重新检查会话状态。");
        throw receipt ? Object.assign(error, { code: "E_RECEIPT_UNCERTAIN" }) : error;
      }
      return present(payload);
    }
    // 409 is generated before reading or forwarding the RPC. Only this rejection guarantees no execution.
    if (!attempt && response.status === 409 && payload?.error === "REALTIME_CLIENT_REQUIRED" && !channel?.startsWith("call:")) {
      await realtime.reconnect(token);
      if (session && realtime.session !== session) throw new Error("实时会话已更换，请重新检查会话状态。");
      continue;
    }
    if ([502, 503, 504].includes(response.status)) {
      if (receipt) return present(await recoverAcknowledgement(receipt, session, deadline));
      if (!attempt && canRepeat) {
        await new Promise(resolve => setTimeout(resolve, 600));
        await connectCore();
        continue;
      }
    }
    throw new Error(payload?.error || `HTTP_${response.status}`);
  }
}

function rememberRun(payload: any): any {
  if (payload?.success && typeof payload.runId === "string" && !finished.has(payload.runId)) running.add(payload.runId);
  return mapResources(payload);
}

function mapResources(value: any): any {
  if (typeof value === "string") {
    if (/^(?:local-sticker|moment-media):\/\//.test(value)) return `/api/core/resource?url=${encodeURIComponent(value)}`;
    return value;
  }
  if (Array.isArray(value)) return value.map(mapResources);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapResources(item)]));
  return value;
}
let voiceQueue = Promise.resolve();
let voiceGeneration = 0;
let queuedVoiceBytes = 0;
function resetVoiceTransport() { voiceGeneration++; clearTimeout(voiceTimer); voiceTimer = undefined; voiceFrames = []; queuedVoiceBytes = 0; voiceQueue = Promise.resolve(); }
let voiceFrames: Uint8Array[] = [];
let voiceTimer: ReturnType<typeof setTimeout> | undefined;
function sendVoice(channel: string, args: unknown[]) {
  const generation = voiceGeneration;
  const size = channel === IPC.CALL_AUDIO_FRAME ? (args[0] as ArrayBuffer).byteLength : 0;
  queuedVoiceBytes += size;
  if (queuedVoiceBytes > 320_000) {
    resetVoiceTransport();
    void coreRequest("invoke", { channel: IPC.CALL_STOP, args: [] }).catch(() => {});
    dispatch(IPC.CALL_ERROR, { message: "语音上传积压，请检查网络后重新通话" }); return;
  }
  voiceQueue = voiceQueue.then(async () => {
    if (generation !== voiceGeneration) return;
    try { await coreRequest("invoke", { channel, args }); }
    finally { if (generation === voiceGeneration) queuedVoiceBytes -= size; }
  }).catch(error => { if (generation === voiceGeneration) dispatch(IPC.CALL_ERROR, { message: error.message }); });
}
function flushVoiceFrames() {
  clearTimeout(voiceTimer); voiceTimer = undefined;
  if (!voiceFrames.length) return;
  const bytes = new Uint8Array(voiceFrames.reduce((size, frame) => size + frame.length, 0));
  let offset = 0; for (const frame of voiceFrames) { bytes.set(frame, offset); offset += frame.length; }
  voiceFrames = []; sendVoice(IPC.CALL_AUDIO_FRAME, [bytes.buffer]);
}
export const ipcRenderer = {
  invoke(channel: string, ...args: unknown[]) {
    // Web authenticates through the socket. Its first real RPC can then wait
    // for the headless worker without calling the Electron-only handshake.
    if (channel === IPC.APP_RUNTIME_IPC_READY) return connectCore();
    return coreRequest("invoke", { channel, args });
  },
  send(channel: string, ...args: unknown[]) {
    if (channel === IPC.CHATS_REACT_READY || channel === IPC.LIVE2D_MOUTH_START || channel === IPC.LIVE2D_MOUTH_STOP) return;
    if (channel === IPC.CALL_STOP) { resetVoiceTransport(); void coreRequest("invoke", { channel, args }).catch(error => dispatch(IPC.CALL_ERROR, { message: error.message })); return; }
    if (channel === IPC.CALL_AUDIO_FRAME) { voiceFrames.push(new Uint8Array(args[0] as ArrayBuffer).slice()); voiceTimer ??= setTimeout(flushVoiceFrames, 80); return; }
    if (channel.startsWith("call:")) { flushVoiceFrames(); sendVoice(channel, args); return; }
    void coreRequest("send", { channel, args }).catch(error => console.warn(`[Web IPC] ${channel}:`, error.message));
  },
  on(channel: string, callback: Listener) { if (!listeners.has(channel)) listeners.set(channel, new Set()); listeners.get(channel)!.add(callback); return this; },
  off(channel: string, callback: Listener) { listeners.get(channel)?.delete(callback); return this; },
  removeListener(channel: string, callback: Listener) { return this.off(channel, callback); },
  listenerCount(channel: string) { return listeners.get(channel)?.size ?? 0; },
};
export const contextBridge = { exposeInMainWorld: (name: string, api: unknown) => { (window as any)[name] = api; } };
export const webUtils = { getPathForFile: () => { throw new Error("请先上传浏览器文件到服务器"); } };

export function stopCoreConnection(): void {
  resetVoiceTransport(); realtime.stop(); running.clear(); finished.clear();
}
export async function resumeCoreConnection(): Promise<void> {
  await realtime.start();
  await ipcRenderer.invoke("web:system-theme", matchMedia("(prefers-color-scheme: dark)").matches);
  const [theme, radius] = await Promise.all([ipcRenderer.invoke(IPC.UI_THEME_GET), ipcRenderer.invoke(IPC.UI_THEME_RADIUS_GET)]);
  dispatch(IPC.UI_THEME_CHANGED, theme); dispatch(IPC.UI_THEME_RADIUS_CHANGED, radius);
  const { applyMessageTypography } = await import("../ui/message-typography");
  applyMessageTypography((await ipcRenderer.invoke(IPC.SETTINGS_GET_GENERAL)).messageTypography);
}
export async function uploadFile(file: File): Promise<string> {
  if (file.size > 12 * 1024 * 1024) throw new Error("单个文件不能超过 12 MB");
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("文件读取失败")); reader.readAsDataURL(file);
  });
  const result = await fetch("/api/core/upload", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: file.name, dataUrl }) });
  const payload = await result.json(); if (!result.ok) throw new Error(payload.error); return payload.path;
}
let bridgeInstalled = false;
/** Web 沿用已授权的工作区文件端点。浏览器只能下载或浏览目录，不让服务器运行桌面应用。 */
export async function webWorkspaceFileAction(sessionId: string, file: string, action: "open" | "reveal") {
  const binding = await ipcRenderer.invoke(IPC.CHATS_GET_WORKSPACE, sessionId);
  if (!binding?.workspaceRoot || !file) return { ok: false, error: "NO_WORKSPACE" };
  const root = String(binding.workspaceRoot).replaceAll("\\", "/").replace(/\/+$/, "");
  const name = file.replaceAll("\\", "/");
  if (name.includes("\0") || name.split("/").includes("..")) return { ok: false, error: "OUT_OF_ROOT" };
  const path = /^(?:\/|[a-z]:\/)/i.test(name) ? name : root + "/" + name;
  if (!path.startsWith(root + "/")) return { ok: false, error: "OUT_OF_ROOT" };
  if (action === "reveal") {
    dispatch("host:open-directory", path.slice(0, path.lastIndexOf("/")) || "/", path);
    return { ok: true };
  }
  const url = "/api/core/file?path=" + encodeURIComponent(path);
  const check = await fetch(url, { credentials: "same-origin", headers: { Range: "bytes=0-0" } });
  await check.body?.cancel();
  if (!check.ok && check.status !== 416) return { ok: false, error: "READ_FAILED" };
  const link = document.createElement("a");
  link.href = url;
  link.download = path.split("/").at(-1) || "download";
  link.click();
  return { ok: true };
}

export async function installSharedBridge(): Promise<void> {
  installRandomUuidFallback();
  await import("../../preload/index");
  if (bridgeInstalled) return;
  bridgeInstalled = true;
  // Windows 的本机安装会弹 UAC，只由桌面设置入口提供。
  if (window.settings) {
    delete window.settings.getSandboxStatus;
    delete window.settings.getWorktreeSandboxStatus;
    delete window.settings.repairSandbox;
    delete window.settings.listSandboxRuntimeDirectories;
    delete window.settings.addSandboxRuntimeDirectory;
    delete window.settings.removeSandboxRuntimeDirectory;
  }
  const moments = (window as any).moments;
  const createPost = moments.createPost;
  moments.createPost = (input: import("../../shared/moments-types").MomentCreatePostInput) => publishWebMoment(input, createPost);
  (window as any).chatStore.shellFile = webWorkspaceFileAction;
  (window as any).chatStore.openInReactChatWindow = async (sessionId: string) => {
    const existing = await ipcRenderer.invoke(IPC.CHATS_GET, sessionId);
    if (!existing) throw new Error("原对话已删除");
    dispatch(IPC.CHATS_REACT_SWITCH_SESSION, sessionId);
  };
  const api = (window as any).chat;
  api.ingestDroppedFiles = async (files: File[]) => {
    const entries = await Promise.all(files.map(async file => ({ path: await uploadFile(file), mime: file.type })));
    return ipcRenderer.invoke(IPC.CHAT_INGEST_FILES, entries);
  };
  api.pasteClipboardFiles = async () => {
    const items = await navigator.clipboard.read();
    const files: File[] = [];
    for (const item of items) for (const type of item.types.filter(value => value.startsWith("image/"))) files.push(new File([await item.getType(type)], `clipboard-${Date.now()}.${type.split("/")[1]}`, { type }));
    return api.ingestDroppedFiles(files);
  };
  // The inspector remains the common React UI; native app launch is explicitly omitted on servers.
  (window as any).openInApp.listApps = async () => ({ ok: true, apps: [] });
  (window as any).openInApp.open = async (sessionId: string) => {
    const session = await ipcRenderer.invoke(IPC.CHATS_GET, sessionId);
    const root = session?.workspaceBinding?.workspaceRoot;
    return root ? ipcRenderer.invoke(IPC.CHATS_OPEN_WORKSPACE, root) : { ok: false, error: "Session has no workspace" };
  };
  (window as any).__cyreneWeb = true;
  document.documentElement.dataset.cyreneWeb = "true";
  let lastActivity = 0;
  const reportActivity = () => { if (!realtime.token || Date.now() - lastActivity < 5000) return; lastActivity = Date.now(); void ipcRenderer.invoke("web:user-activity").catch(() => {}); };
  window.addEventListener("pointerdown", reportActivity, true); window.addEventListener("keydown", reportActivity, true);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", event => { if (realtime.token) void ipcRenderer.invoke("web:system-theme", event.matches).catch(() => {}); });
  ipcRenderer.on("web:general-changed", (_event, settings) => { void import("../ui/message-typography").then(module => module.applyMessageTypography(settings.messageTypography)); });
  (window as any).__cyreneExamRequest = (token: string, channel: string, args: unknown[]) => coreRequest("invoke", { channel, args, pageToken: token });
  (window as any).__cyreneExamSubscribe = (callback: (value: unknown) => void) => {
    const listener: Listener = (_event, value) => callback(value);
    ipcRenderer.on(IPC.LEARN_EXAM_PAGE_CHANGED, listener); return () => ipcRenderer.off(IPC.LEARN_EXAM_PAGE_CHANGED, listener);
  };
}
