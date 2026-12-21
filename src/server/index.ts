import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdir, opendir, readFile, readdir, stat, lstat, writeFile, realpath } from "node:fs/promises";
import type { Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import { hasTurnReceipt } from "../shared/web-realtime";
import { CoreSocketSessions } from "./core-socket-sessions";
import { AuthStore, hashSessionToken } from "./auth-store";
import type { AuthStatus } from "./auth-types";
import { WebStore } from "./web-store";
import { WebFeatureStore } from "./web-feature-store";
import type { ChatMessage, ConversationMode } from "../shared/chat-types";
import { EMPTY_BROWSER_PANEL_STATE, type BrowserPanelState } from "../shared/browser-panel-types";
import { emptyCodeGitStatus, type CodeGitStatus } from "../shared/code-git-types";
import { WebChannelRuntime } from "./web-channel-runtime";
import type { OutgoingMessage } from "../main/channels/types";
import { WebMediaStore } from "./web-media-store";
import { modelConfig, modelError, requestSessionModel, resolveWebModel, testModel, testVisionModel } from "./web-model-service";
import { getAdapterForConfig } from "../main/orchestrator/vendors";
import { normalizeReasoningPreference, resolveReasoningModel } from "../shared/reasoning";
import { resolveVendorRuntimeSettings } from "../main/orchestrator/vendors/runtime-settings";
import { WebPersonaRuntime } from "./web-persona-runtime";
import { SharedCoreClient } from "./shared-core-client";
import { createReadinessProbe } from "./readiness";
import { inlinePluginPanelAssets } from "./plugin-panel-document";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { IPC } from "../shared/ipc-channels";
import { reviveWebBinary } from "./web-binary";
import { receiveMomentImage, removeMomentUploads, resolveMomentUploads } from "./moment-uploads";
import { buildChannelAttachmentInputs, formatChannelAttachmentContext } from "../main/channels/agent-input";
import type { RemoteOwnerSecurityContext } from "../shared/owner-capabilities";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4317;
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_COOKIE = "cyrene_session";
const AUTH_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const AUTH_CAPTCHA_AFTER_FAILURES = 2;
const AUTH_MAX_FAILURES = 5;
const AUTH_LOCKOUT_MS = 60 * 1000;
const MAX_LOGIN_CHALLENGES = 2_000;
const MAX_ACTIVE_RUNS_PER_SESSION = 2;
const MAX_RUNS_PER_MINUTE = 30;
/** Web IPC is an authenticated remote boundary. Keep this list explicit and
 * default-deny so a newly registered desktop handler is never exposed by
 * accident. */
export const WEB_CORE_INVOKE_CHANNELS = new Set<string>([
  "web:audio-get", "web:audio-state", "web:asr-transcribe", "web:browser-input", "web:browser-screenshot", "web:call-release", "web:system-theme", "web:user-activity",
  IPC.OPEN_EXTERNAL,
  IPC.AGUI_RUN, IPC.AGUI_CANCEL, IPC.AGUI_LIST_TASKS,
  IPC.SECURITY_GET_STATE,
  IPC.CALL_OPEN, IPC.CALL_START, IPC.CALL_AUDIO_FRAME, IPC.CALL_TURN_END, IPC.CALL_TTS_DONE, IPC.CALL_STOP,
  IPC.CHAT_INGEST_FILES, IPC.CHAT_CAPTION_IMAGE, IPC.CHAT_GET_IMAGE_PREVIEW, IPC.CHAT_SAVE_GENERATED_IMAGE, IPC.CHAT_GET_IMAGE_SEND_STRATEGY,
  IPC.CHAT_GET_REASONING_STATE, IPC.CHAT_SET_REASONING,
  IPC.BROWSER_PANEL_GET_STATE, IPC.BROWSER_PANEL_SET_BOUNDS, IPC.BROWSER_PANEL_NAVIGATE, IPC.BROWSER_PANEL_BACK, IPC.BROWSER_PANEL_FORWARD,
  IPC.BROWSER_PANEL_RELOAD, IPC.BROWSER_PANEL_STOP, IPC.BROWSER_PANEL_CLEAR_COOKIES, IPC.BROWSER_PANEL_NEW_TAB,
  IPC.BROWSER_PANEL_OPEN_IN_NEW_TAB, IPC.BROWSER_PANEL_OPEN_EXAM, IPC.BROWSER_PANEL_ACTIVATE_TAB, IPC.BROWSER_PANEL_CLOSE_TAB,
  IPC.BROWSER_PANEL_START_ELEMENT_PICKER, IPC.BROWSER_PANEL_CANCEL_ELEMENT_PICKER,
  IPC.CODE_GIT_STATUS, IPC.CODE_GIT_WATCH, IPC.CODE_GIT_UNWATCH, IPC.CODE_GIT_SWITCH_BRANCH, IPC.CODE_GIT_COMMIT, IPC.CODE_GIT_PUSH,
  IPC.MOMENTS_LIST, IPC.MOMENTS_GET_POST, IPC.MOMENTS_CREATE_POST, IPC.MOMENTS_DELETE_POST, IPC.MOMENTS_CREATE_COMMENT, IPC.MOMENTS_TOGGLE_LIKE, IPC.MOMENTS_LIST_CHARACTERS,
  IPC.SETTINGS_REQUEST_SWITCH_SECTION, IPC.SETTINGS_GET_CONFIG, IPC.SETTINGS_SAVE_CONFIG, IPC.SETTINGS_MODEL_PROFILES_LIST,
  IPC.SETTINGS_MODEL_PROFILE_SAVE, IPC.SETTINGS_MODEL_PROFILE_DELETE, IPC.SETTINGS_MODEL_PROFILE_SET_DEFAULT, IPC.SETTINGS_MODELS_DISCOVER, IPC.SETTINGS_TEST_CONNECTION, IPC.SETTINGS_RESPONSES_VERSION,
  IPC.SETTINGS_PREVIEW_REASONING, IPC.SETTINGS_TEST_VISION, IPC.SETTINGS_GET_GENERAL, IPC.SETTINGS_GET_PROACTIVE_STATUS,
  IPC.SETTINGS_SAVE_GENERAL, IPC.SETTINGS_GET_TIMEOUT_SETTINGS, IPC.SETTINGS_SAVE_TIMEOUT_SETTINGS, IPC.UI_THEME_GET, IPC.UI_THEME_RADIUS_GET,
  IPC.SETTINGS_PREVIEW_RUNTIME_SYNC, IPC.SETTINGS_OPEN_CUSTOM_STYLE_PROMPT,
  IPC.MAIL_DRAFT_UPDATE, IPC.MAIL_DRAFT_DELETE, IPC.MAIL_DRAFT_SEND,
  IPC.CHATS_LIST, IPC.CHATS_CHECK_REFERENCE, IPC.CHATS_GET, IPC.TASK_SESSION_GET, IPC.CHATS_GET_PAGE, IPC.CHATS_CREATE, IPC.CTA_PRESENTATION_CHECKPOINT,
  IPC.CHATS_OPEN_FOLDER,
  IPC.CHATS_COMPACT, IPC.CHATS_RENAME, IPC.CHATS_DELETE, IPC.CHATS_PENDING_ENQUEUE, IPC.CHATS_PENDING_LIST, IPC.CHATS_PENDING_REMOVE,
  IPC.CHATS_PENDING_CLAIM, IPC.CHATS_PENDING_COMPLETE_DISPATCH, IPC.CHATS_PENDING_EDIT, IPC.CHATS_PENDING_ADJUST, IPC.CHATS_SET_PINNED,
  IPC.CHATS_SET_MODEL_PROFILE, IPC.CHATS_SET_SESSION_MODEL, IPC.CHATS_OPEN_WORKSPACE, IPC.CHATS_MIGRATE_LEGACY,
  IPC.CHATS_SIDEBAR_ORGANIZATION_GET, IPC.CHATS_SIDEBAR_ORGANIZATION_APPLY, IPC.CHATS_SET_ACTIVE_SESSION, IPC.CHATS_GET_ACTIVE_SESSION,
  IPC.CHATS_SET_WORKSPACE, IPC.CHATS_GET_WORKSPACE, IPC.CHATS_CLEAR_WORKSPACE, IPC.CHATS_RECENT_PROJECTS, IPC.CHATS_VALIDATE_WORKSPACE, IPC.CHATS_REGISTER_PROJECT,
  IPC.CHATS_INIT_LEARN_WORKSPACE, IPC.REVIEW_GET, IPC.REVIEW_RESTORE, IPC.REVIEW_CONFIRM_DELIVERY,
  IPC.WORKSPACE_FILES_LIST, IPC.WORKSPACE_FILES_READ,
  IPC.MODEL_CONFIG_GET, IPC.RUNTIME_STATE_GET,
  IPC.EMBEDDING_SET_MODEL, IPC.RERANKER_SET_MODE, IPC.RERANKER_GET_STATUS, IPC.MODEL_GET_INSTALL_STATUS,
  IPC.RERANKER_GET_LOCAL_STATUS, IPC.RERANKER_START_LOCAL_SETUP,
  IPC.COMPANION_GET, IPC.COMPANION_DAILY_RECAPS, IPC.COMPANION_WORLD_GET, IPC.COMPANION_WORLD_CONFIGURE, IPC.COMPANION_WORLD_HISTORY, IPC.COMPANION_WORLD_ARTIFACT, IPC.COMPANION_WORLD_UPDATE, IPC.COMPANION_UPDATE, IPC.COMPANION_EXPORT,
  IPC.COMPANION_WORLD_SUGGESTIONS_GET, IPC.COMPANION_WORLD_SUGGESTION_ADD, IPC.COMPANION_WORLD_SUGGESTION_WITHDRAW,
  IPC.COMPANION_WORLD_STORY_PAGE, IPC.COMPANION_WORLD_STORY_FOCUS,
  IPC.COMPANION_LIFE_GET, IPC.COMPANION_LIFE_CHANGE,
  IPC.MEMORY_GOVERNANCE_EXPLAIN, IPC.MEMORY_GOVERNANCE_CHANGE, IPC.MEMORY_GOVERNANCE_EXPORT,
  IPC.USER_GET_PROFILE, IPC.USER_SAVE_PROFILE, IPC.USER_GET_AVATAR, IPC.CYRENE_AVATAR_GET, IPC.CYRENE_AVATAR_UPLOAD, IPC.CYRENE_AVATAR_RESET,
  IPC.MEMORY_PANEL_GET_DATA, IPC.MEMORY_PANEL_GET_GRAPH, IPC.MEMORY_PANEL_GET_SUMMARY, IPC.MEMORY_PANEL_SAVE_L0, IPC.MEMORY_PANEL_SAVE_L1,
  IPC.MEMORY_PANEL_GET_VECTOR_INDEX, IPC.MEMORY_PANEL_START_VECTOR_REPAIR,
  IPC.MEMORY_WIKI_LIST_PAGES, IPC.MEMORY_WIKI_SEARCH, IPC.MEMORY_WIKI_READ_PAGE, IPC.MEMORY_WIKI_LIST_CONFLICTS,
  IPC.MEMORY_WIKI_CORRECT_CLAIM, IPC.MEMORY_WIKI_DELETE_CLAIM, IPC.MEMORY_EXPORT_OBSIDIAN_VAULT,
  IPC.OBSIDIAN_VAULT_BIND, IPC.OBSIDIAN_VAULT_UNBIND, IPC.OBSIDIAN_VAULT_GET_CONFIG, IPC.OBSIDIAN_VAULT_SET_AUTO_SYNC, IPC.OBSIDIAN_VAULT_SYNC_NOW,
  IPC.KNOWLEDGE_GET_STATE, IPC.KNOWLEDGE_SET_ENABLED, IPC.KNOWLEDGE_LIST_WORKSPACES, IPC.KNOWLEDGE_CREATE_COLLECTION, IPC.KNOWLEDGE_DELETE_COLLECTION,
  IPC.KNOWLEDGE_SET_COLLECTION_ENABLED, IPC.KNOWLEDGE_PICK_PATHS, IPC.KNOWLEDGE_ADD_PATHS, IPC.KNOWLEDGE_REMOVE_PATH, IPC.KNOWLEDGE_REFRESH_COLLECTION,
  IPC.KNOWLEDGE_LIST_DOCUMENTS, IPC.KNOWLEDGE_SEARCH, IPC.KNOWLEDGE_OPEN_SOURCE,
  IPC.MCP_ADD_SERVER, IPC.MCP_REMOVE_SERVER, IPC.MCP_LIST_SERVERS, IPC.MCP_RECONNECT_SERVER, IPC.MCP_LIST_SERVER_CONFIGS,
  IPC.TOOL_SET_ENABLED, IPC.TOOL_GET_ENABLED, IPC.TOOL_GET_MODE_OVERRIDES, IPC.TOOL_SET_MODE_OVERRIDE, IPC.TOOL_CLEAR_MODE_OVERRIDE, IPC.TOOL_GET_CATALOG,
  IPC.SKILL_LIST, IPC.SKILL_SET_ENABLED, IPC.SKILL_GET_MODE_OVERRIDES, IPC.SKILL_SET_MODE_OVERRIDE, IPC.SKILL_CLEAR_MODE_OVERRIDE,
  IPC.SKILL_GET_CATALOG, IPC.SKILL_GET_SUGGESTIONS, IPC.SKILL_RESCAN, IPC.SKILL_INSTALL, IPC.SKILL_DIRECTORY_ACTION,
  IPC.SCHEDULER_LIST, IPC.SCHEDULER_ADD, IPC.SCHEDULER_UPDATE, IPC.SCHEDULER_DELETE, IPC.SCHEDULER_TOGGLE, IPC.SCHEDULER_FIRE_NOW,
  IPC.SCHEDULER_GET_HISTORY, IPC.SCHEDULER_GET_TOOLS, IPC.TOKEN_USAGE_GET, IPC.TOKEN_USAGE_CLEAR,
  IPC.TTS_SESSION_START, IPC.TTS_SESSION_CANCEL, IPC.TTS_CLONE, IPC.TTS_SYNTHESIZE, IPC.TTS_SYNTHESIZE_CACHED,
  IPC.TTS_STREAM_START, IPC.TTS_SAVE_SETTINGS, IPC.TTS_LOAD_SETTINGS,
  IPC.TTS_SYNTHESIZE_GSVI, IPC.TTS_LIST_GSVI_MODELS,
  IPC.TTS_SYNTHESIZE_CUSTOM_CLOUD, IPC.TTS_SYNTHESIZE_CACHED_CUSTOM_CLOUD,
  IPC.TTS_SYNTHESIZE_MOSSLAND, IPC.TTS_SYNTHESIZE_CACHED_MOSSLAND, IPC.TTS_LIST_MOSSLAND_VOICES,
  IPC.PERMISSION_GET_LEVEL, IPC.PERMISSION_SET_LEVEL, IPC.PERMISSION_APPROVAL_RESOLVE,
  IPC.PLAN_SET_MODE, IPC.PLAN_GET_STATE, IPC.CHOICE_RESOLVE, IPC.POP_QUIZ_RESOLVE, IPC.POP_QUIZ_SKIP,
  IPC.LEARN_EXAM_LIST, IPC.LEARN_EXAM_GET, IPC.LEARN_EXAM_SAVE_ANSWER, IPC.LEARN_EXAM_SAVE_NAVIGATION, IPC.LEARN_EXAM_SUBMIT,
  IPC.LEARN_EXAM_RETRY, IPC.LEARN_EXAM_MARK_GRADING_FAILED, IPC.LEARN_EXAM_PAGE_GET, IPC.LEARN_EXAM_PAGE_SAVE_ANSWER,
  IPC.LEARN_EXAM_PAGE_SAVE_NAVIGATION, IPC.LEARN_EXAM_PAGE_SUBMIT, IPC.LEARN_EXAM_PAGE_RETRY,
  IPC.CHANNELS_GET_CONFIG, IPC.CHANNELS_SAVE_CONFIG, IPC.CHANNELS_LIST, IPC.CHANNELS_RESTART, IPC.CHANNELS_GET_STATUS,
  IPC.CHANNELS_WECHAT_INSTALL, IPC.CHANNELS_WECHAT_LOGIN_START, IPC.CHANNELS_WECHAT_LOGIN_CANCEL, IPC.CHANNELS_WECHAT_LOGIN_RESULT,
  IPC.CHANNELS_WECHAT_PAIRING_LIST, IPC.CHANNELS_WECHAT_PAIRING_APPROVE, IPC.CHANNELS_WECHAT_LOGOUT, IPC.CHANNELS_WECHAT_RUNTIME_DETECT,
  IPC.CHANNELS_WECHAT_RUNTIME_INSTALL, IPC.CHANNELS_WECHAT_RUNTIME_UPDATE, IPC.CHANNELS_FEISHU_TEST_CONNECTION, IPC.CHANNELS_FEISHU_TEST_WEBHOOK_REACHABLE,
  IPC.CHANNELS_QQ_TEST_CONNECTION, IPC.CHANNELS_QQ_RESOLVE_AUTH_REQUIREMENT, IPC.CHANNELS_QQBOT_TEST_CONNECTION, IPC.CHANNELS_LOG_GET,
  IPC.CHANNELS_LOG_CLEAR, IPC.CHANNELS_RECOVERY_LIST, IPC.CHANNELS_RECOVERY_RETRY, IPC.CHANNELS_RECOVERY_RESOLVE, IPC.CHANNELS_RECOVERY_CANCEL,
  IPC.CHANNELS_CONTEXT_BINDINGS_GET, IPC.CHANNELS_CONTEXT_BIND, IPC.CHANNELS_CONTEXT_UNBIND,
  IPC.CHANNELS_IDENTITY_LIST, IPC.CHANNELS_IDENTITY_SAVE, IPC.CHANNELS_IDENTITY_REVOKE,
  IPC.MUSIC_GET_STATUS, IPC.MUSIC_BEGIN_LOGIN, IPC.MUSIC_CANCEL_LOGIN, IPC.MUSIC_LOGOUT, IPC.MUSIC_GET_DAILY, IPC.MUSIC_SEARCH,
  IPC.MUSIC_PLAY_TRACK, IPC.MUSIC_PLAY_PLAYLIST, IPC.MUSIC_DETECT_PLAYER, IPC.MUSIC_GET_OPENAPI_CONFIG, IPC.MUSIC_SAVE_OPENAPI_CONFIG,
  IPC.MUSIC_PLAYBACK_PLAY, IPC.MUSIC_PLAYBACK_PAUSE, IPC.MUSIC_PLAYBACK_TOGGLE, IPC.MUSIC_PLAYBACK_SEEK, IPC.MUSIC_PLAYBACK_VOLUME,
  IPC.MUSIC_PLAYBACK_STOP, IPC.MUSIC_PLAYBACK_NEXT, IPC.MUSIC_PLAYBACK_PREV, IPC.MUSIC_GET_PLAYBACK_SESSION, IPC.MUSIC_PLAY_SESSION_TRACK,
  IPC.MUSIC_SYNC_PLAYBACK_SESSION, IPC.MUSIC_GET_LYRICS, IPC.MUSIC_TOGGLE_FAVORITE, IPC.MUSIC_GET_MY_PLAYLISTS, IPC.MUSIC_GET_PLAYLIST_DETAIL,
  IPC.MUSIC_GET_CACHED_TRACKS, IPC.MUSIC_REMOVE_CACHED_TRACK, IPC.MUSIC_IMPORT_LOCAL_TRACKS,
  IPC.PLUGINS_LIST, IPC.PLUGINS_PANEL_INVOKE, IPC.PLUGINS_SET_ENABLED, IPC.PLUGINS_OPEN, IPC.PLUGINS_RESCAN, IPC.PLUGINS_IMPORT_ZIP, IPC.PLUGINS_UNINSTALL, IPC.PLUGINS_MARKET_LIST, IPC.PLUGINS_MARKET_DETAILS,
  IPC.PLUGINS_MARKET_INSTALL, IPC.NEWS_GET, IPC.STICKERS_GET_CONFIG, IPC.STICKERS_SET_ENABLED, IPC.STICKERS_ADD, IPC.STICKERS_DELETE, IPC.STICKERS_GET_ENABLED,
  IPC.TOAST_GET_ALL,
]);
export const WEB_CORE_SEND_CHANNELS = new Set<string>([
  IPC.AGUI_RUN_PERSISTED, IPC.TOAST_CLICKED, IPC.TOAST_DISMISSED, IPC.TOAST_RESIZE,
  IPC.CALL_OPEN, IPC.CALL_START, IPC.CALL_AUDIO_FRAME, IPC.CALL_TURN_END, IPC.CALL_TTS_DONE, IPC.CALL_STOP,
]);
export function isWebCoreChannelAllowed(operation: string, channel: unknown): channel is string {
  if (typeof channel !== "string") return false;
  return operation === "invoke" ? WEB_CORE_INVOKE_CHANNELS.has(channel) : operation === "send" && WEB_CORE_SEND_CHANNELS.has(channel);
}

export const MAX_CORE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_CORE_DIRECTORY_ENTRIES = 2_000;
const execFileAsync = promisify(execFile);

interface LoginAttemptState {
  failures: number;
  blockedUntil: number;
}

interface LoginChallenge {
  id: string;
  ip: string;
  expiresAt: number;
  captchaRequired: boolean;
  captchaAnswer?: string;
}

export interface WebServerOptions {
  /** Legacy transport exists only for migration regression fixtures. Production uses the shared core. */
  sharedCore?: boolean;
  host?: string;
  port?: number;
  dataDir?: string;
  /** 生产环境应保持 true；本地 HTTP 开发或接口测试可显式设为 false。 */
  secureCookies?: boolean;
  /** 首次初始化令牌；未提供时由服务启动时随机生成并打印一次。 */
  setupToken?: string;
  /** Built Vite output root, usually dist/renderer. Omit to disable static serving. */
  staticRoot?: string;
  /** Original shared prompt assets; defaults to the repository's shipped prompts. */
  promptRoot?: string;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

export interface WebServerHandle {
  server: Server;
  auth: AuthStore;
  /** Only for the local startup process; never sent over HTTP. */
  initialSetupToken: string;
  startChannels(): Promise<void>;
  close(): Promise<void>;
}

function defaultDataDir(): string {
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return process.env.CYRENE_DATA_DIR || path.join(dataHome, "cyrene-agent");
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseCookies(request: IncomingMessage): Record<string, string> {
  const raw = headerValue(request.headers.cookie) || "";
  const result: Record<string, string> = {};
  for (const item of raw.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0) continue;
    const key = item.slice(0, separator).trim();
    const value = item.slice(separator + 1).trim();
    if (key) {
      try { result[key] = decodeURIComponent(value); } catch { /* malformed cookie is ignored */ }
    }
  }
  return result;
}

function writeJson(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(body);
}

function writeNoContent(response: ServerResponse, headers: Record<string, string> = {}): void {
  response.writeHead(204, headers);
  response.end();
}

async function readJson(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers["content-length"] || 0);
  if (Number.isFinite(contentLength) && contentLength > limit) throw new Error("REQUEST_TOO_LARGE");

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(buffer);
  }
  if (total === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON_OBJECT_REQUIRED");
  return parsed as Record<string, unknown>;
}

function validCredentials(payload: Record<string, unknown>): payload is { username: string; password: string } {
  return typeof payload.username === "string"
    && payload.username.length <= 64
    && typeof payload.password === "string"
    && payload.password.length <= 512;
}

function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}; Max-Age=0`;
}

function contentType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return ({
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
  } as Record<string, string>)[extension] ?? "application/octet-stream";
}

function pathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function corePathError(code: string): Error {
  const error = new Error(code);
  (error as Error & { code?: string }).code = code;
  return error;
}

export function validateCoreDirectoryEntryCount(count: number): void {
  if (!Number.isInteger(count) || count < 0 || count > MAX_CORE_DIRECTORY_ENTRIES) throw corePathError("CORE_DIRECTORY_TOO_LARGE");
}

export function validateCoreFileTransferSize(size: number, responseSize: number, ranged: boolean): void {
  if (!Number.isFinite(size) || !Number.isFinite(responseSize) || size < 0 || responseSize < 0) throw corePathError("CORE_FILE_TOO_LARGE");
  if ((size > MAX_CORE_FILE_BYTES && !ranged) || responseSize > MAX_CORE_FILE_BYTES) throw corePathError("CORE_FILE_TOO_LARGE");
}

async function readBoundedCoreDirectory(directory: string): Promise<Dirent[]> {
  const handle = await opendir(directory);
  const entries: Dirent[] = [];
  try {
    for await (const entry of handle) {
      if (entries.length >= MAX_CORE_DIRECTORY_ENTRIES) throw corePathError("CORE_DIRECTORY_TOO_LARGE");
      entries.push(entry);
    }
    return entries;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Resolve a path requested by the Web file endpoints against dataDir and all
 * session-bound workspaces. Both the lexical path and realpath must remain in
 * one authorized root, and every existing path component must be a real file
 * system entry (symlinks are rejected even when they point back into a root).
 */
export async function resolveAuthorizedWebPath(
  requestedPath: string | undefined,
  dataDir: string,
  workspaceRoots: readonly string[] = [],
): Promise<{ path: string; root: string }> {
  const requested = requestedPath || dataDir;
  if (!path.isAbsolute(requested)) throw corePathError("CORE_PATH_FORBIDDEN");
  const lexicalPath = path.resolve(requested);
  const rootCandidates = [dataDir, ...workspaceRoots].filter((value): value is string => Boolean(value));
  const roots: string[] = [];
  for (const candidate of rootCandidates) {
    const resolved = await realpath(candidate).catch(() => null);
    if (resolved && !roots.includes(resolved)) roots.push(resolved);
  }
  if (!roots.length) throw corePathError("CORE_PATH_FORBIDDEN");
  const canonicalPath = await realpath(lexicalPath).catch(() => null);
  if (!canonicalPath) throw corePathError("CORE_PATH_NOT_FOUND");
  for (const root of roots) {
    if (!pathWithin(root, lexicalPath)) continue;
    const relative = path.relative(root, lexicalPath);
    let current = root;
    for (const part of relative ? relative.split(path.sep) : []) {
      current = path.join(current, part);
      const entry = await lstat(current).catch(() => null);
      if (entry?.isSymbolicLink()) throw corePathError("CORE_SYMLINK_FORBIDDEN");
    }
    if (!pathWithin(root, canonicalPath)) continue;
    return { path: canonicalPath, root };
  }
  throw corePathError("CORE_PATH_FORBIDDEN");
}

async function authorizedWorkspaceRoots(store: WebStore): Promise<string[]> {
  const sessions = await store.list();
  return [...new Set(sessions.map(session => session.workspaceRoot).filter((root): root is string => typeof root === "string" && root.length > 0 && path.isAbsolute(root)))];
}

async function serveStatic(
  response: ServerResponse,
  request: IncomingMessage,
  requestPath: string,
  staticRoot: string | undefined,
): Promise<boolean> {
  if (!staticRoot) return false;
  const root = path.resolve(staticRoot);
  const entry = path.join(root, "web", "index.html");
  let relative = requestPath === "/" || requestPath === "/web" || requestPath === "/web/"
    ? path.join("web", "index.html")
    : requestPath.replace(/^\/+/, "");
  try {
    relative = decodeURIComponent(relative);
  } catch {
    return false;
  }
  const candidate = path.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) return false;

  let filePath = candidate;
  try {
    if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, "index.html");
  } catch {
    if (path.extname(relative)) { writeJson(response, 404, { error: "ASSET_NOT_FOUND" }); return true; }
    filePath = entry;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("STATIC_FILE_REQUIRED");
    const cacheControl = filePath === entry || !/[.-][a-zA-Z0-9_-]{8,}\.[^.]+$/.test(path.basename(filePath))
      ? "no-cache"
      : "public, max-age=31536000, immutable";
    // The SPA entry is deliberately revalidated so deployments take effect
    // immediately, while hashed assets stay edge-cacheable for a year. An
    // entity tag makes the revalidation cheap over a high-latency tunnel:
    // Cloudflare can turn repeated index requests into a small 304 exchange
    // without transferring the HTML again.
    const etag = `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
    const lastModified = info.mtime.toUTCString();
    const ifNoneMatch = headerValue(request.headers["if-none-match"]);
    const ifModifiedSince = headerValue(request.headers["if-modified-since"]);
    const modifiedAtSecond = Math.floor(info.mtimeMs / 1000) * 1000;
    const notModified = ifNoneMatch === etag || ifNoneMatch === "*"
      || (!ifNoneMatch && Boolean(ifModifiedSince) && Date.parse(ifModifiedSince || "") >= modifiedAtSecond);
    if (notModified) {
      response.writeHead(304, { "Cache-Control": cacheControl, ETag: etag, "Last-Modified": lastModified });
      response.end();
      return true;
    }
    response.writeHead(200, {
      "Content-Type": contentType(filePath),
      "Cache-Control": cacheControl,
      ETag: etag,
      "Last-Modified": lastModified,
      "Content-Length": String(info.size),
    });
    await pipeline(createReadStream(filePath), response);
    return true;
  } catch {
    if (response.headersSent || response.destroyed) return true;
    if (path.extname(relative)) { writeJson(response, 404, { error: "ASSET_NOT_FOUND" }); return true; }
    if (filePath === entry) return false;
    try {
      const info = await stat(entry);
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        ETag: `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`,
        "Last-Modified": info.mtime.toUTCString(),
        "Content-Length": String(info.size),
      });
      await pipeline(createReadStream(entry), response);
      return true;
    } catch {
      if (response.headersSent || response.destroyed) return true;
      return false;
    }
  }
}

function sameSecret(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function remoteAddress(request: IncomingMessage): string {
  return request.socket.remoteAddress || "unknown";
}

function isLoopbackAddress(address: string): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * Only loopback HTTP is allowed for direct local checks. Remote authentication
 * must arrive through TLS, either directly or from a trusted local reverse proxy.
 */
function isSecureRequest(request: IncomingMessage): boolean {
  if ("encrypted" in request.socket && Boolean((request.socket as { encrypted?: boolean }).encrypted)) return true;
  const forwarded = headerValue(request.headers["x-forwarded-proto"])?.toLowerCase();
  return forwarded === "https" && (isLoopbackAddress(remoteAddress(request)) || process.env.CYRENE_TRUST_PROXY === "1");
}

function applySecurityHeaders(response: ServerResponse, secure: boolean): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=()");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  if (secure) response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
}

function captchaSvg(answer: string): string {
  const bars = Array.from({ length: 5 }, (_, index) => `<path d="M${index * 48 + 12} 8L${index * 37 + 18} 52" stroke="#ff5b8a" stroke-width="2" opacity=".45"/>`).join("");
  const safeAnswer = answer.replace(/[&<>\"]/g, (value) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[value] || value));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="60" viewBox="0 0 240 60"><rect width="240" height="60" rx="10" fill="#fff3f7"/>${bars}<text x="120" y="40" text-anchor="middle" font-family="monospace" font-size="28" font-weight="700" letter-spacing="8" fill="#33252b">${safeAnswer}</text></svg>`;
}

function randomCaptcha(): { answer: string; image: string } {
  const answer = randomBytes(4).toString("hex").slice(0, 5).toUpperCase();
  return { answer, image: `data:image/svg+xml,${encodeURIComponent(captchaSvg(answer))}` };
}

function authStatus(auth: AuthStore, request: IncomingMessage): Promise<AuthStatus> {
  const session = auth.getSession(parseCookies(request)[SESSION_COOKIE]);
  return auth.isInitialized().then((initialized) => ({
    initialized,
    authenticated: session !== null,
    ...(session ? { username: session.username } : {}),
  }));
}

function routeParts(pathname: string, prefix: string): string[] | null {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
  return rest ? rest.split("/").map((part) => decodeURIComponent(part)) : [];
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function modeValue(value: unknown): ConversationMode {
  return value === "chat" || value === "work" || value === "code" || value === "learn" ? value : "work";
}

async function runGit(root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args, { cwd: root, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
}

async function collectTextFiles(root: string, limit = 1000): Promise<Array<{ path: string; size: number }>> {
  const result: Array<{ path: string; size: number }> = [];
  const visit = async (directory: string): Promise<void> => {
    if (result.length >= limit) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (result.length >= limit || entry.name.startsWith(".")) continue;
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) { await visit(candidate); continue; }
      if (!entry.isFile() || !/\.(txt|md|mdx|json|ya?ml|toml|ini|cfg|conf|js|jsx|ts|tsx|py|sh|bash|html|css|csv)$/i.test(entry.name)) continue;
      const info = await stat(candidate).catch(() => null); if (info) result.push({ path: candidate, size: info.size });
    }
  };
  await visit(path.resolve(root));
  return result;
}

async function gitStatus(sessionId: string, root: string): Promise<CodeGitStatus> {
  try {
    const [{ stdout: version }, { stdout: porcelain }, { stdout: branches }] = await Promise.all([
      runGit(root, ["--version"]), runGit(root, ["status", "--porcelain=v1", "-b"]), runGit(root, ["branch", "--format=%(refname:short)"]),
    ]);
    const lines = porcelain.split(/\r?\n/).filter(Boolean);
    const header = lines.shift() ?? "";
    const branchMatch = /^##\s+(.+?)(?:\.\.\.(.*))?$/.exec(header);
    const currentRaw = branchMatch?.[1]?.trim() ?? "";
    const detached = currentRaw.startsWith("HEAD (detached");
    const current = detached || !currentRaw ? null : currentRaw;
    const files = lines.map((line) => {
      const x = line[0] ?? " "; const y = line[1] ?? " "; const raw = line.slice(3);
      const renamed = raw.includes(" -> ") ? raw.split(" -> ").map((value) => value.trim()) : [raw];
      const kind = x === "?" || y === "?" ? "added" : x === "D" || y === "D" ? "deleted" : x === "R" || y === "R" ? "renamed" : "modified";
      return { path: renamed[renamed.length - 1], ...(renamed.length > 1 ? { fromPath: renamed[0] } : {}), kind, staged: x !== " " && x !== "?", unstaged: y !== " " && y !== "?", insertions: 0, deletions: 0 } as const;
    });
    const summary = { added: 0, modified: 0, deleted: 0, renamed: 0, conflicted: 0 };
    for (const file of files) summary[file.kind] += 1;
    let ahead = 0; let behind = 0;
    if (branchMatch?.[2]) {
      const counts = await runGit(root, ["rev-list", "--left-right", "--count", `${current}...${branchMatch[2].trim()}`]).catch(() => ({ stdout: "", stderr: "" }));
      const values = counts.stdout.trim().split(/\s+/).map(Number); ahead = Number.isFinite(values[0]) ? values[0] : 0; behind = Number.isFinite(values[1]) ? values[1] : 0;
    }
    return { sessionId, state: "ready", executable: { source: "system", version: version.trim() }, branch: { current, detached, branches: branches.split(/\r?\n/).map((value) => value.trim()).filter(Boolean), tracking: branchMatch?.[2]?.trim() ?? null }, files: [...files], summary, lines: { insertions: 0, deletions: 0 }, ahead, behind };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Git 状态读取失败";
    return emptyCodeGitStatus(sessionId, /not a git repository/i.test(message) ? "not_repository" : "git_unavailable", message);
  }
}

export function createWebServer(options: WebServerOptions = {}): WebServerHandle {
  const logger = options.logger ?? console;
  const dataDir = options.dataDir ?? defaultDataDir();
  const auth = new AuthStore(dataDir);
  const store = new WebStore(dataDir);
  const features = new WebFeatureStore(dataDir);
  const persona = new WebPersonaRuntime(dataDir, { features, promptRoot: options.promptRoot, store });
  const media = new WebMediaStore(dataDir);
  const secureCookies = options.secureCookies ?? process.env.CYRENE_SECURE_COOKIES !== "0";
  const setupToken = options.setupToken ?? process.env.CYRENE_SETUP_TOKEN ?? randomSetupToken();
  const core = options.sharedCore === false ? null : new SharedCoreClient(dataDir, process.env.CYRENE_APP_ROOT || path.resolve(__dirname, "..", "..", ".."), logger);
  const realtime = new CoreSocketSessions(token => !!auth.getSession(token), id => core?.disconnect(id));
  const probeReadiness = createReadinessProbe(() => core?.isReady() ?? Promise.resolve(false));
  const running = new Map<string, { cancelled: boolean; sessionId: string; assistantId: string; controller: AbortController }>();
  const runHistory = new Map<string, number[]>();
  const browserStates = new Map<string, BrowserPanelState>();
  const loginAttempts = new Map<string, LoginAttemptState>();
  const loginChallenges = new Map<string, LoginChallenge>();
  const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false });
  const broadcast = (event: unknown): void => {
    const encoded = JSON.stringify(event);
    for (const socket of websocketServer.clients) if (socket.readyState === socket.OPEN) socket.send(encoded);
  };
  core?.on("event", event => realtime.publish(event));
  core?.on("unavailable", () => realtime.revoke());
  store.onChanged((section) => {
    if (section === "sessions") broadcast({ type: "CHAT_SESSIONS_CHANGED" });
    if (section === "sidebar") broadcast({ type: "SIDEBAR_CHANGED" });
  });
  const channels = new WebChannelRuntime(dataDir, {
    channels: {},
    getChannels: () => features.getChannelsRaw(),
    patchChannels: (patch) => features.patchChannels(patch),
  });
  channels.setEventHandler((event) => broadcast(event));
  channels.setMessageHandler(async (message) => {
    const externalSessionId = await channels.rememberIncoming(message);
    let conversationId = await channels.resolveContext(externalSessionId);
    if (!conversationId || !await store.get(conversationId)) {
      const created = await store.create({ identityId: null, mode: message.channel === "feishu" ? "work" : "chat", title: `${message.channel} · ${message.senderName || message.chatId}` });
      conversationId = created.id;
      await channels.bindContext(externalSessionId, conversationId, async (id) => Boolean(await store.get(id)));
    }
    const userMessageId = `channel-${Date.now()}-${randomBytes(6).toString("hex")}`;
    const attachmentInputs = await buildChannelAttachmentInputs(message);
    const attachmentContext = formatChannelAttachmentContext(attachmentInputs.attachments);
    const modelPrompt = attachmentContext ? `${message.text}\n\n${attachmentContext}` : message.text;
    await store.patchMessage(conversationId, userMessageId, {
      role: "user",
      content: message.text,
      at: message.at.getTime(),
      modelContext: modelPrompt,
      channelSource: { channel: message.channel, chatType: message.chatType ?? "private", senderName: message.senderName },
    } as never);
    let result: Awaited<ReturnType<typeof requestSessionModel>>;
    try {
      result = await requestSessionModel(store, conversationId, modelPrompt, {
        persona,
        channel: message.channel,
        currentUserText: message.chatType === "group" ? undefined : message.text,
        media,
        imageAttachments: attachmentInputs.imageAttachments,
      });
    } catch (error) {
      const text = `模型请求失败：${modelError(error)}`;
      result = {
        text,
        assistantMessage: { role: "assistant", content: text },
        toolCalls: [],
        finishReason: "error",
        raw: null,
      };
    }
    const text = result.text;
    await store.addAssistantMessage(conversationId, {
      id: `channel-${Date.now()}-${randomBytes(6).toString("hex")}`,
      role: "model",
      content: text,
      at: Date.now(),
      ...(result.generatedAttachments?.length ? { attachments: result.generatedAttachments } : {}),
    });
    const generatedParts: OutgoingMessage["parts"] = [];
    for (const attachment of result.generatedAttachments ?? []) {
      const preview = attachment.previewUrl ?? "";
      const marker = "/api/media/files/";
      if (!preview.startsWith(marker)) continue;
      let file = "";
      try { file = decodeURIComponent(preview.slice(marker.length)); } catch { continue; }
      const filePath = await media.resolveFilePath(file);
      if (filePath) generatedParts.push({ kind: "image", filePath, caption: attachment.name });
    }
    const outgoing: OutgoingMessage = { channel: message.channel, chatType: message.chatType, targetId: message.chatId, threadId: message.threadId, parts: [{ kind: "text", text }, ...generatedParts] };
    await channels.rememberOutgoing(outgoing);
    broadcast({ type: "CHANNEL_MESSAGE", direction: "incoming", sessionId: externalSessionId, conversationId, message: message.text, channel: message.channel });
    return outgoing;
  });
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || "/", "http://cyrene.local");
      const method = request.method || "GET";
      applySecurityHeaders(response, isSecureRequest(request));
      const origin = headerValue(request.headers.origin);
      if (origin && new URL(origin).host !== request.headers.host) { writeJson(response, 403, { error: "ORIGIN_FORBIDDEN" }); return; }
      const cookies = parseCookies(request);
      const session = auth.getSession(cookies[SESSION_COOKIE]);

      if (method === "GET" && url.pathname === "/healthz") {
        writeJson(response, 200, { ok: true, service: "cyrene-web", initialized: await auth.isInitialized() });
        return;
      }
      if (method === "GET" && url.pathname === "/readyz") {
        const ready = await probeReadiness();
        response.setHeader("Cache-Control", "no-store");
        writeJson(response, ready ? 200 : 503, { ready });
        return;
      }

      if (method === "GET" && url.pathname === "/api/auth/status") {
        writeJson(response, 200, await authStatus(auth, request));
        return;
      }

      if (method === "GET" && url.pathname === "/api/auth/challenge") {
        const ip = remoteAddress(request);
        const now = Date.now();
        for (const [id, challenge] of loginChallenges) if (challenge.expiresAt <= now) loginChallenges.delete(id);
        const attempt = loginAttempts.get(ip) ?? { failures: 0, blockedUntil: 0 };
        const captchaRequired = attempt.failures >= AUTH_CAPTCHA_AFTER_FAILURES;
        const challenge: LoginChallenge = {
          id: randomBytes(18).toString("base64url"),
          ip,
          expiresAt: now + AUTH_CHALLENGE_TTL_MS,
          captchaRequired,
        };
        const captcha = captchaRequired ? randomCaptcha() : null;
        if (captcha) challenge.captchaAnswer = captcha.answer;
        if (loginChallenges.size >= MAX_LOGIN_CHALLENGES) {
          const oldest = loginChallenges.keys().next().value;
          if (typeof oldest === "string") loginChallenges.delete(oldest);
        }
        loginChallenges.set(challenge.id, challenge);
        writeJson(response, 200, {
          challengeId: challenge.id,
          expiresAt: challenge.expiresAt,
          captchaRequired,
          ...(captcha ? { captchaImage: captcha.image } : {}),
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/bootstrap") {
        if (await auth.isInitialized()) {
          writeJson(response, 409, { ok: false, error: "ALREADY_INITIALIZED" });
          return;
        }
        if (!isSecureRequest(request) && !isLoopbackAddress(remoteAddress(request))) {
          writeJson(response, 426, { ok: false, error: "HTTPS_REQUIRED" });
          return;
        }
        if (!sameSecret(headerValue(request.headers["x-cyrene-setup-token"]), setupToken)) {
          writeJson(response, 403, { ok: false, error: "SETUP_TOKEN_REQUIRED" });
          return;
        }
        const payload = await readJson(request);
        if (!validCredentials(payload)) {
          writeJson(response, 400, { ok: false, error: "CREDENTIALS_REQUIRED" });
          return;
        }
        try {
          await auth.bootstrap(payload.username, payload.password);
        } catch (error) {
          const code = error instanceof Error ? error.message : "BOOTSTRAP_FAILED";
          const status = code === "ALREADY_INITIALIZED" ? 409 : 400;
          writeJson(response, status, { ok: false, error: code });
          return;
        }
        writeJson(response, 201, { ok: true });
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/login") {
        const ip = remoteAddress(request);
        const now = Date.now();
        const attempt = loginAttempts.get(ip) ?? { failures: 0, blockedUntil: 0 };
        if (attempt.blockedUntil > now) {
          writeJson(response, 429, { ok: false, error: "LOGIN_RATE_LIMITED", retryAfter: Math.ceil((attempt.blockedUntil - now) / 1000) }, { "Retry-After": String(Math.ceil((attempt.blockedUntil - now) / 1000)) });
          return;
        }
        // A password-bearing login is accepted only on loopback or TLS. The
        // existing JSON protocol remains compatible, but cannot leak a remote
        // password over direct HTTP.
        if (!isSecureRequest(request) && !isLoopbackAddress(ip)) {
          writeJson(response, 426, { ok: false, error: "HTTPS_REQUIRED" });
          return;
        }
        const payload = await readJson(request);
        const challengeId = stringValue(payload.challengeId);
        const challenge = challengeId ? loginChallenges.get(challengeId) : undefined;
        if (challengeId) loginChallenges.delete(challengeId);
        const captchaRequired = attempt.failures >= AUTH_CAPTCHA_AFTER_FAILURES;
        const captchaValid = !captchaRequired
          || Boolean(challenge && challenge.ip === ip && challenge.expiresAt > now && challenge.captchaRequired && sameSecret(stringValue(payload.captcha).toUpperCase(), challenge.captchaAnswer || ""));
        if (!captchaValid) {
          attempt.failures += 1;
          if (attempt.failures >= AUTH_MAX_FAILURES) attempt.blockedUntil = now + AUTH_LOCKOUT_MS;
          loginAttempts.set(ip, attempt);
          writeJson(response, 400, { ok: false, error: "CAPTCHA_REQUIRED" });
          return;
        }
        if (!validCredentials(payload) || !(await auth.verify(payload.username, payload.password))) {
          attempt.failures += 1;
          if (attempt.failures >= AUTH_MAX_FAILURES) attempt.blockedUntil = now + AUTH_LOCKOUT_MS;
          loginAttempts.set(ip, attempt);
          writeJson(response, 401, { ok: false, error: "INVALID_CREDENTIALS" });
          return;
        }
        loginAttempts.delete(ip);
        const created = auth.createSession(payload.username);
        logger.info(`[web-auth] login username=${payload.username} session=${hashSessionToken(created.token)}`);
        writeJson(response, 200, { ok: true, username: created.username }, { "Set-Cookie": sessionCookie(created.token, secureCookies) });
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/logout") {
        auth.revokeSession(cookies[SESSION_COOKIE]);
        if (cookies[SESSION_COOKIE]) realtime.revoke(cookies[SESSION_COOKIE]);
        writeNoContent(response, { "Set-Cookie": clearSessionCookie(secureCookies) });
        return;
      }

      if (method === "GET" && url.pathname === "/api/auth/me") {
        if (!session) {
          writeJson(response, 401, { ok: false, error: "UNAUTHENTICATED" });
          return;
        }
        writeJson(response, 200, { ok: true, username: session.username });
        return;
      }

      if (method === "GET" && !url.pathname.startsWith("/api/") && await serveStatic(response, request, url.pathname, options.staticRoot)) {
        return;
      }

      if (!session) {
        writeJson(response, 401, { ok: false, error: "UNAUTHENTICATED" });
        return;
      }

      if (core && method === "GET" && url.pathname === "/api/core/files") {
        const resolved = await resolveAuthorizedWebPath(url.searchParams.get("path") || undefined, dataDir, await authorizedWorkspaceRoots(store));
        const info = await lstat(resolved.path);
        if (!info.isDirectory()) throw corePathError("CORE_DIRECTORY_REQUIRED");
        const entries = await readBoundedCoreDirectory(resolved.path);
        validateCoreDirectoryEntryCount(entries.length);
        const parent = path.dirname(resolved.path);
        const parentEntry = pathWithin(resolved.root, parent) ? [{ name: "..", path: parent, directory: true }] : [];
        writeJson(response, 200, {
          path: resolved.path,
          entries: [...parentEntry, ...entries.filter(entry => !entry.isSymbolicLink()).map(entry => ({ name: entry.name, path: path.join(resolved.path, entry.name), directory: entry.isDirectory() })).sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))],
        }); return;
      }
      if (core && method === "GET" && url.pathname === "/api/core/file") {
        const resolved = await resolveAuthorizedWebPath(url.searchParams.get("path") || undefined, dataDir, await authorizedWorkspaceRoots(store));
        const info = await lstat(resolved.path);
        if (!info.isFile()) throw corePathError("CORE_FILE_REQUIRED");
        const size = info.size;
        const range = /^bytes=(\d*)-(\d*)$/.exec(headerValue(request.headers.range) || "");
        let start = 0, end = size - 1;
        if (range) { start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2])); end = range[1] && range[2] ? Math.min(end, Number(range[2])) : end; }
        if (range && (start > end || start >= size)) { response.writeHead(416, { "Content-Range": `bytes */${size}` }); response.end(); return; }
        const responseSize = Math.max(0, end - start + 1);
        validateCoreFileTransferSize(size, responseSize, Boolean(range));
        response.writeHead(range ? 206 : 200, { "Content-Type": contentType(resolved.path), "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(resolved.path))}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Accept-Ranges": "bytes", "Content-Length": String(responseSize), ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
        await pipeline(createReadStream(resolved.path, size ? { start, end } : {}), response); return;
      }
      if (core && method === "GET" && url.pathname === "/api/core/audio") {
        const uri = await core.request(0, "invoke", { channel: "web:audio-source", args: [url.searchParams.get("id")] });
        if (typeof uri !== "string") { response.writeHead(404); response.end(); return; }
        if (!/^https?:\/\//.test(uri)) { response.writeHead(302, { Location: `/api/core/file?path=${encodeURIComponent(uri)}` }); response.end(); return; }
        const abort = new AbortController(); response.on("close", () => abort.abort());
        const upstream = await fetch(uri, { signal: abort.signal, headers: { ...(request.headers.range ? { Range: String(request.headers.range) } : {}) } });
        const headers: Record<string, string> = { "Cache-Control": "no-store" };
        for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) if (upstream.headers.has(key)) headers[key] = upstream.headers.get(key)!;
        response.writeHead(upstream.status, headers);
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body as any), response); else response.end(); return;
      }
      if (core && method === "POST" && url.pathname === "/api/core/moment-image") {
        writeJson(response, 200, { id: await receiveMomentImage(dataDir, request) }); return;
      }
      if (core && method === "POST" && url.pathname === "/api/core/moment-image/cleanup") {
        const input = await readJson(request);
        if (!Array.isArray(input.ids)) throw new Error("INVALID_MOMENT_UPLOAD");
        await removeMomentUploads(dataDir, input.ids); writeJson(response, 200, { ok: true }); return;
      }
      if (core && method === "POST" && url.pathname === "/api/core/upload") {
        const input = await readJson(request, 18 * 1024 * 1024);
        const name = path.basename(stringValue(input.name)).replace(/[^\p{L}\p{N}_.-]/gu, "_");
        const match = /^data:([^;,]*)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(stringValue(input.dataUrl));
        if (!match || !name || name === "." || name === "..") throw new Error("INVALID_UPLOAD");
        const buffer = Buffer.from(match[2], "base64"); if (buffer.length > 12 * 1024 * 1024) throw new Error("REQUEST_TOO_LARGE");
        const directory = path.join(dataDir, "uploads"); await mkdir(directory, { recursive: true, mode: 0o700 });
        const file = path.join(directory, `${randomBytes(12).toString("hex")}-${name}`);
        await writeFile(file, buffer, { flag: "wx", mode: 0o600 }); writeJson(response, 200, { path: file }); return;
      }
      if (core && method === "GET" && url.pathname === "/api/core/resource") {
        if (!/^(?:local-sticker|moment-media):/.test(url.searchParams.get("url") || "")) { writeJson(response, 403, { error: "RESOURCE_SCHEME_FORBIDDEN" }); return; }
        const resource = await core.request(0, "resource", { url: url.searchParams.get("url") });
        response.writeHead(resource.status, { "Content-Type": resource.contentType || "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" }); response.end(Buffer.from(resource.base64, "base64")); return;
      }
      if (core && method === "GET" && url.pathname.startsWith("/api/plugin-panel/")) {
        const relative = url.pathname.slice("/api/plugin-panel/".length);
        const resource = await core.request(0, "resource", { url: `cyrene-plugin://${relative}` });
        let body = Buffer.from(resource.base64, "base64");
        const nonce = randomBytes(18).toString("base64");
        if (resource.contentType?.includes("text/html")) body = Buffer.from(await inlinePluginPanelAssets({
          html: body.toString("utf8"), url: `cyrene-plugin://${relative}`, nonce,
          read: url => core.request(0, "resource", { url }),
        }));
        response.writeHead(resource.status, { "Content-Type": resource.contentType || "application/octet-stream", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Cache-Control": "no-store", "Content-Security-Policy": `frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads; default-src 'self' data:; script-src 'nonce-${nonce}'; connect-src 'none'; form-action 'none'; img-src 'self' data: https://*.hdslb.com https://*.bilibili.com; style-src 'self' 'unsafe-inline'` }); response.end(body); return;
      }
      if (core && url.pathname.startsWith("/api/core/")) {
        if (method !== "POST") { writeJson(response, 405, { error: "METHOD_NOT_ALLOWED" }); return; }
        const clientToken = headerValue(request.headers["x-cyrene-client"]);
        const client = realtime.find(clientToken ?? "", cookies[SESSION_COOKIE]);
        if (!client) { writeJson(response, 409, { error: "REALTIME_CLIENT_REQUIRED" }); return; }
        const input = await readJson(request, 16 * 1024 * 1024);
        if (realtime.find(clientToken ?? "", cookies[SESSION_COOKIE]) !== client) {
          writeJson(response, 409, { error: "REALTIME_CLIENT_REQUIRED" });
          return;
        }
        const operation = url.pathname.slice("/api/core/".length);
        const receiptId = headerValue(request.headers["x-cyrene-run-receipt"]) ?? "";
        if (operation === "run-receipt") {
          const pending = realtime.receipt(client, receiptId);
          if (!pending) { writeJson(response, 404, { error: "RUN_RECEIPT_NOT_FOUND" }); return; }
          writeJson(response, 200, await pending);
          return;
        }
        if (!["invoke", "send", "capabilities", "dialog"].includes(operation)) { writeJson(response, 404, { error: "CORE_OPERATION_NOT_FOUND" }); return; }
        if ((operation === "invoke" || operation === "send") && (typeof input.channel !== "string" || !Array.isArray(input.args))) throw new Error("INVALID_CORE_REQUEST");
        if ((operation === "invoke" || operation === "send") && !isWebCoreChannelAllowed(operation, input.channel)) throw new Error("CORE_CHANNEL_FORBIDDEN");
        const restored = reviveWebBinary(input);
        if (restored.channel === IPC.MOMENTS_CREATE_POST) restored.args = await resolveMomentUploads(dataDir, restored.args);
        const securityContext: RemoteOwnerSecurityContext = {
          kind: "web-owner",
          username: session.username,
          sessionHash: hashSessionToken(cookies[SESSION_COOKIE] || ""),
          deviceId: hashSessionToken(cookies[SESSION_COOKIE] || ""),
          clientHash: hashSessionToken(clientToken || ""),
          issuedAt: Date.now(),
        };
        const invoke = () => core.request(client.id, operation, restored, undefined, securityContext);
        const pending = receiptId && hasTurnReceipt(operation, restored.channel)
          ? realtime.receipt(client, receiptId, invoke) : invoke();
        if (!pending) { writeJson(response, 400, { error: "INVALID_RUN_RECEIPT" }); return; }
        writeJson(response, 200, await pending); return;
      }

      if (core) { writeJson(response, 410, { error: "LEGACY_WEB_API_RETIRED", message: "请使用共享核心接口 /api/core/invoke" }); return; }
      await store.load();
      await features.load();

      if (method === "POST" && url.pathname === "/api/models/test") { const input = await readJson(request); const settings = await store.getSettings(); writeJson(response, 200, await testModel(input, Number(settings.timeout.testTimeout) || 30_000, settings.config)); return; }
      if (method === "POST" && url.pathname === "/api/models/test-vision") {
        const input = await readJson(request);
        const settings = await store.getSettings();
        writeJson(response, 200, await testVisionModel(input, Number(settings.timeout.testTimeout) || 30_000, settings.modelProfiles));
        return;
      }
      if (method === "POST" && url.pathname === "/api/models/preview") { const settings = await store.getSettings(); const config = modelConfig(await readJson(request), settings.config); const built = getAdapterForConfig(config).buildRequest({ model: config.model, messages: [{ role: "user", content: "Hello" }], stream: false }, config); writeJson(response, 200, JSON.parse(built.body)); return; }
      if (method === "POST" && url.pathname === "/api/models/reasoning") {
        const input = await readJson(request); const { settings, profile, config } = await resolveWebModel(store, { sessionId: typeof input.sessionId === "string" ? input.sessionId : undefined, modelProfileId: typeof input.modelProfileId === "string" ? input.modelProfileId : undefined, model: typeof input.model === "string" ? input.model : undefined });
        const runtime = resolveVendorRuntimeSettings({ ...settings.config, provider: config.provider });
        const adapter = getAdapterForConfig(config);
        const reasoningModel = resolveReasoningModel(config.model, config.baseUrl, adapter.transport);
        writeJson(response, 200, { providerKey: config.provider, providerId: adapter.id, model: config.model, ...(reasoningModel !== config.model ? { reasoningModel } : {}), preference: config.reasoning, manualReasoning: config.manualReasoning, transport: config.explicitTransport, modelProfileId: profile.id, thinkingOverride: runtime.thinkingOverride }); return;
      }
      if (method === "PATCH" && url.pathname === "/api/models/reasoning") {
        const input = await readJson(request); const { settings, profile, config } = await resolveWebModel(store, { sessionId: typeof input.sessionId === "string" ? input.sessionId : undefined, modelProfileId: typeof input.modelProfileId === "string" ? input.modelProfileId : undefined });
        const reasoning = normalizeReasoningPreference(input.preference); if (!reasoning || config.provider !== input.providerKey) throw new Error("推理设置或模型档案无效");
        await store.setModelProfiles(settings.modelProfiles.map(item => item.id === profile.id ? { ...item, reasoning } : item), settings.defaultModelProfileId); writeJson(response, 200, { ok: true }); broadcast({ type: "SETTINGS_CHANGED" }); return;
      }
      if (method === "GET" && url.pathname === "/api/stickers") { writeJson(response, 200, await media.list()); return; }
      if (method === "GET" && url.pathname === "/api/stickers/enabled") { writeJson(response, 200, (await media.list()).filter(item => item.enabled)); return; }
      if (method === "POST" && url.pathname === "/api/stickers") { const input = await readJson(request, 12 * 1024 * 1024); writeJson(response, 200, await media.add({ id: stringValue(input.id), description: stringValue(input.description), phrases: Array.isArray(input.phrases) ? input.phrases.map(String) : [], dataUrl: stringValue(input.dataUrl) })); broadcast({ type: "STICKERS_CHANGED" }); return; }
      const stickerParts = routeParts(url.pathname, "/api/stickers/");
      if (stickerParts?.length === 1 && method === "PATCH") { const input = await readJson(request); writeJson(response, 200, await media.setEnabled(stickerParts[0], input.enabled === true)); broadcast({ type: "STICKERS_CHANGED" }); return; }
      if (stickerParts?.length === 1 && method === "DELETE") { writeJson(response, 200, await media.delete(stickerParts[0])); broadcast({ type: "STICKERS_CHANGED" }); return; }
      const avatarParts = routeParts(url.pathname, "/api/media/avatar/");
      if (avatarParts?.length === 1 && (avatarParts[0] === "cyrene" || avatarParts[0] === "user")) {
        const kind = avatarParts[0];
        if (method === "GET") { writeJson(response, 200, { src: await media.avatar(kind) }); return; }
        if (method === "POST") { const input = await readJson(request, 12 * 1024 * 1024); writeJson(response, 200, { ok: true, src: await media.setAvatar(kind, stringValue(input.dataUrl)) }); broadcast({ type: "AVATAR_CHANGED", kind }); return; }
        if (method === "DELETE") { await media.resetAvatar(kind); writeJson(response, 200, { ok: true }); broadcast({ type: "AVATAR_CHANGED", kind }); return; }
      }
      const mediaParts = routeParts(url.pathname, "/api/media/files/");
      if (method === "GET" && mediaParts?.length === 1) { const body = await media.readFile(mediaParts[0]); if (!body) { writeJson(response, 404, { error: "MEDIA_NOT_FOUND" }); return; } response.writeHead(200, { "Content-Type": contentType(mediaParts[0]), "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" }); response.end(body); return; }

      if (method === "GET" && url.pathname === "/api/channels/config") { writeJson(response, 200, await features.getChannelsPublic()); return; }
      if (method === "PATCH" && url.pathname === "/api/channels/config") {
        const patch = await readJson(request);
        await features.patchChannels(patch);
        if (Object.keys(patch).some((key) => ["wechat", "feishu", "qq", "qqbot"].includes(key))) await channels.restart();
        writeJson(response, 200, await features.getChannelsPublic()); return;
      }
      if (method === "GET" && url.pathname === "/api/channels/status") { writeJson(response, 200, channels.getStatuses()); return; }
      if (method === "POST" && url.pathname === "/api/channels/restart") { await channels.restart(); writeJson(response, 200, { ok: true, status: channels.getStatuses() }); return; }
      const channelTestParts = routeParts(url.pathname, "/api/channels/");
      if (channelTestParts?.length === 2 && channelTestParts[1] === "test" && method === "POST") {
        const input = channelTestParts[0] === "qqbot" ? await readJson(request) : undefined;
        writeJson(response, 200, await channels.test(channelTestParts[0], input));
        return;
      }
      if (method === "POST" && url.pathname === "/api/channels/wechat/login") { writeJson(response, 200, await channels.startWechatLogin()); return; }
      if (method === "POST" && url.pathname === "/api/channels/wechat/logout") { writeJson(response, 200, await channels.logoutWechat()); return; }
      if (method === "GET" && url.pathname === "/api/channels/logs") { writeJson(response, 200, await channels.getLogs(Number(url.searchParams.get("limit") ?? 100))); return; }
      if (method === "DELETE" && url.pathname === "/api/channels/logs") { await channels.clearLogs(); writeNoContent(response); return; }
      if (method === "GET" && url.pathname === "/api/channels/context") { writeJson(response, 200, await channels.getContext(await store.list())); return; }
      if (method === "POST" && url.pathname === "/api/channels/context") { const body = await readJson(request); writeJson(response, 200, await channels.bindContext(stringValue(body.sessionId), stringValue(body.conversationId), async (id) => Boolean(await store.get(id)))); return; }
      if (method === "DELETE" && url.pathname === "/api/channels/context") { const body = await readJson(request); writeJson(response, 200, await channels.unbindContext(stringValue(body.sessionId))); return; }
      if (method === "POST" && url.pathname === "/api/channels/qq/auth-requirement") { const body = await readJson(request); writeJson(response, 200, channels.getAuthRequirement({ listenMode: body.listenMode, customHost: body.customHost })); return; }
      if (method === "GET" && url.pathname === "/api/memory") { writeJson(response, 200, await features.getMemory()); return; }
      if (method === "PATCH" && url.pathname === "/api/memory") { writeJson(response, 200, await features.patchMemory(await readJson(request) as never)); return; }
      if (method === "GET" && url.pathname === "/api/profile") { writeJson(response, 200, await features.getProfile()); return; }
      if (method === "PATCH" && url.pathname === "/api/profile") { writeJson(response, 200, await features.patchProfile(await readJson(request))); return; }
      if (method === "GET" && url.pathname === "/api/token-usage") { writeJson(response, 200, await features.getUsage()); return; }
      if (method === "DELETE" && url.pathname === "/api/token-usage") { await features.clearUsage(); writeNoContent(response); return; }

      if (method === "GET" && url.pathname === "/api/knowledge") { writeJson(response, 200, await features.getKnowledge()); return; }
      if (method === "PATCH" && url.pathname === "/api/knowledge") { writeJson(response, 200, await features.setKnowledge(await readJson(request) as never)); return; }
      if (method === "POST" && url.pathname === "/api/knowledge/collections") {
        const body = await readJson(request); writeJson(response, 201, await features.createCollection({ name: stringValue(body.name, "资料集"), scope: stringValue(body.scope) })); return;
      }
      const knowledgeParts = routeParts(url.pathname, "/api/knowledge/collections/");
      if (knowledgeParts?.length === 1 && method === "DELETE") { writeJson(response, (await features.deleteCollection(knowledgeParts[0])) ? 200 : 404, { ok: true }); return; }
      if (knowledgeParts?.length === 1 && method === "PATCH") {
        const body = await readJson(request);
        const patch: Record<string, unknown> = {};
        if (typeof body.name === "string") patch.name = body.name;
        if (typeof body.scope === "string") patch.scope = body.scope;
        if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
        if (body.paths !== undefined) {
          if (!Array.isArray(body.paths)) throw new Error("KNOWLEDGE_PATHS_INVALID");
          const roots = await authorizedWorkspaceRoots(store);
          const paths: Array<Record<string, unknown>> = [];
          for (const entry of body.paths) {
            if (!entry || typeof entry !== "object" || typeof (entry as Record<string, unknown>).path !== "string") throw new Error("KNOWLEDGE_PATHS_INVALID");
            const record = entry as Record<string, unknown>;
            const resolved = await resolveAuthorizedWebPath(record.path as string, dataDir, roots);
            paths.push({ path: resolved.path, ...(typeof record.label === "string" ? { label: record.label.slice(0, 200) } : {}), addedAt: Number(record.addedAt) || Date.now() });
          }
          patch.paths = paths;
        }
        const updated = await features.updateCollection(knowledgeParts[0], patch as never);
        writeJson(response, updated ? 200 : 404, updated ?? { ok: false, error: "COLLECTION_NOT_FOUND" }); return;
      }
      if (knowledgeParts?.length === 2 && knowledgeParts[1] === "documents" && method === "GET") {
        const state = await features.getKnowledge(); const collection = state.collections.find((item) => item.id === knowledgeParts[0]);
        if (!collection) { writeJson(response, 404, { ok: false, error: "COLLECTION_NOT_FOUND" }); return; }
        const documents: Array<Record<string, unknown>> = [];
        for (const source of collection.paths) {
          const info = await stat(source.path).catch(() => null); if (!info) continue;
          if (info.isDirectory()) for (const file of await collectTextFiles(source.path)) documents.push({ id: file.path, path: file.path, name: path.basename(file.path), size: file.size, updatedAt: Date.now() });
          else documents.push({ id: source.path, path: source.path, name: path.basename(source.path), size: info.size, updatedAt: Date.now() });
        }
        await features.updateCollection(collection.id, { fileCount: documents.length, errorCount: 0, scanning: false });
        writeJson(response, 200, { items: documents, total: documents.length }); return;
      }
      if (knowledgeParts?.length === 2 && knowledgeParts[1] === "search" && method === "GET") {
        const query = (url.searchParams.get("q") ?? "").trim().toLowerCase(); const state = await features.getKnowledge(); const collection = state.collections.find((item) => item.id === knowledgeParts[0]);
        if (!collection || !query) { writeJson(response, 200, { items: [], total: 0 }); return; }
        const matches: Array<Record<string, unknown>> = [];
        for (const source of collection.paths) for (const file of await collectTextFiles(source.path, 200)) {
          if (matches.length >= 100) break;
          const content = await readFile(file.path, "utf8").catch(() => ""); const index = content.toLowerCase().indexOf(query); if (index >= 0) matches.push({ path: file.path, name: path.basename(file.path), snippet: content.slice(Math.max(0, index - 120), index + query.length + 240), score: 1 });
        }
        writeJson(response, 200, { items: matches, total: matches.length }); return;
      }

      if (method === "GET" && url.pathname === "/api/scheduler") { writeJson(response, 200, { ok: true, value: await features.listSchedules() }); return; }
      if (method === "POST" && url.pathname === "/api/scheduler") { writeJson(response, 201, { ok: true, value: await features.createSchedule(await readJson(request) as never) }); return; }
      if (method === "GET" && url.pathname === "/api/scheduler/history") { const taskId = url.searchParams.get("taskId"); const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50))); const history = (await features.scheduleHistory()).filter((item) => !taskId || item.taskId === taskId).slice(0, limit); writeJson(response, 200, { ok: true, value: history }); return; }
      const schedulerParts = routeParts(url.pathname, "/api/scheduler/");
      if (schedulerParts?.length === 1 && method === "PATCH") { const item = await features.updateSchedule(schedulerParts[0], await readJson(request) as never); writeJson(response, item ? 200 : 404, item ? { ok: true, value: item } : { ok: false, error: "SCHEDULE_NOT_FOUND" }); return; }
      if (schedulerParts?.length === 1 && method === "DELETE") { writeJson(response, (await features.deleteSchedule(schedulerParts[0])) ? 200 : 404, { ok: true }); return; }
      if (schedulerParts?.length === 2 && schedulerParts[1] === "fire" && method === "POST") {
        const schedules = await features.listSchedules(); const item = schedules.find((entry) => entry.id === schedulerParts[0]);
        if (!item) { writeJson(response, 404, { ok: false, error: "SCHEDULE_NOT_FOUND" }); return; }
        const firedAt = new Date().toISOString(); await features.addScheduleHistory({ id: randomBytes(8).toString("hex"), taskId: item.id, taskTitle: item.title ?? item.name, status: "running", firedAt, effectiveToolIds: [] });
        const updated = await features.updateSchedule(item.id, { lastFiredAt: Date.now(), runCount: (item.runCount ?? 0) + 1 });
        writeJson(response, 200, { ok: true, value: updated ?? item }); return;
      }

      if (method === "GET" && url.pathname === "/api/plugins") {
        const enabled = await features.getPluginEnabled();
        const roots = [path.resolve(process.cwd(), "plugins"), path.join(options.dataDir ?? defaultDataDir(), "plugins")]; const plugins = new Map<string, Record<string, unknown>>();
        for (const root of roots) for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) {
          const manifest: Record<string, unknown> = await readFile(path.join(root, entry.name, "manifest.json"), "utf8").then((value) => JSON.parse(value) as Record<string, unknown>).catch(() => ({} as Record<string, unknown>));
          const id = typeof manifest.id === "string" ? manifest.id : entry.name; plugins.set(id, { id, name: typeof manifest.name === "string" ? manifest.name : id, description: typeof manifest.description === "string" ? manifest.description : "", enabled: enabled[id] ?? manifest.defaultEnabled !== false, source: root });
        }
        for (const [id, isEnabled] of Object.entries(enabled)) if (!plugins.has(id)) plugins.set(id, { id, name: id, enabled: isEnabled, source: "web" });
        writeJson(response, 200, { plugins: [...plugins.values()], issues: [] }); return;
      }
      if (method === "GET" && url.pathname === "/api/moments") { writeJson(response, 200, await features.listMoments(Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50))))); return; }
      if (method === "POST" && url.pathname === "/api/moments") { writeJson(response, 200, await features.createMoment(await readJson(request))); return; }
      const momentParts = routeParts(url.pathname, "/api/moments/");
      if (momentParts?.length === 1 && method === "GET") { const items = await features.listMoments(100); writeJson(response, 200, items.find((item) => (item.post as Record<string, unknown>)?.id === momentParts[0]) ?? null); return; }
      if (momentParts?.length === 1 && method === "DELETE") { writeJson(response, 200, await features.deleteMoment(momentParts[0])); return; }
      if (momentParts?.length === 2 && momentParts[1] === "comment" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await features.commentMoment({ ...body, postId: momentParts[0] })); return; }
      if (momentParts?.length === 2 && momentParts[1] === "like" && method === "POST") { writeJson(response, 200, await features.toggleMomentLike(momentParts[0])); return; }
      if (method === "PATCH" && url.pathname === "/api/plugins") {
        const body = await readJson(request); const id = stringValue(body.id); if (!id) { writeJson(response, 400, { ok: false, error: "PLUGIN_ID_REQUIRED" }); return; }
        writeJson(response, 200, { ok: true, enabled: await features.setPluginEnabled(id, body.enabled === true) }); return;
      }
      if (method === "GET" && url.pathname === "/api/skills") {
        const roots = [path.resolve(process.cwd(), "skills"), path.resolve(process.cwd(), ".agents", "skills")]; const entries: Array<Record<string, unknown>> = [];
        for (const root of roots) { for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) { const text = await readFile(path.join(root, entry.name, "SKILL.md"), "utf8").catch(() => ""); const name = /^name:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? entry.name; const description = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "服务端技能"; entries.push({ id: entry.name, name, description, enabled: true, source: root, modes: null, references: [] }); } }
        writeJson(response, 200, entries); return;
      }

      const gitParts = routeParts(url.pathname, "/api/code-git/");
      if (gitParts && gitParts.length >= 2) {
        const [sessionId, operation] = gitParts;
        const sessionValue = await store.get(sessionId); const root = sessionValue?.workspaceBinding?.workspaceRoot;
        if (!root) { writeJson(response, 200, { ok: false, error: "NO_WORKSPACE" }); return; }
        if (operation === "status" && method === "GET") { writeJson(response, 200, await gitStatus(sessionId, root)); return; }
        if (operation === "switch" && method === "POST") {
          const body = await readJson(request); const branch = stringValue(body.branch).trim();
          if (!/^[\w./-]{1,120}$/.test(branch)) { writeJson(response, 400, { ok: false, error: "INVALID_BRANCH" }); return; }
          await runGit(root, body.create === false ? ["switch", branch] : ["switch", "-c", branch]); writeJson(response, 200, { ok: true }); broadcast({ type: "CODE_GIT_CHANGED", sessionId }); return;
        }
        if (operation === "commit" && method === "POST") {
          const body = await readJson(request); const message = stringValue(body.message).trim(); if (!message) { writeJson(response, 400, { ok: false, error: "COMMIT_MESSAGE_REQUIRED" }); return; }
          const paths = Array.isArray(body.paths) ? body.paths.map((value) => String(value)).filter((value) => value && !value.includes("..") && !path.isAbsolute(value)) : [];
          await runGit(root, ["add", "--", ...(paths.length ? paths : ["."])]); await runGit(root, ["commit", "-m", message]); writeJson(response, 200, { ok: true }); broadcast({ type: "CODE_GIT_CHANGED", sessionId }); return;
        }
        if (operation === "push" && method === "POST") { await runGit(root, ["push"]); writeJson(response, 200, { ok: true }); broadcast({ type: "CODE_GIT_CHANGED", sessionId }); return; }
      }

      if (method === "GET" && url.pathname === "/api/settings") {
        writeJson(response, 200, await store.getPublicSettings());
        return;
      }
      const settingsParts = routeParts(url.pathname, "/api/settings/");
      if (settingsParts?.length === 1 && method === "PATCH") {
        const section = settingsParts[0];
        if (section !== "general" && section !== "config" && section !== "timeout") {
          writeJson(response, 404, { ok: false, error: "UNKNOWN_SETTINGS_SECTION" });
          return;
        }
        const saved = await store.patchSettings(section, await readJson(request));
        writeJson(response, 200, section === "config" ? await store.getPublicSettings() : saved); broadcast({ type: "SETTINGS_CHANGED" });
        return;
      }
      if (method === "GET" && url.pathname === "/api/model-profiles") {
        const settings = await store.getSettings();
        writeJson(response, 200, { profiles: await store.getPublicModelProfiles(), defaultModelProfileId: settings.defaultModelProfileId });
        return;
      }
      if (method === "PUT" && url.pathname === "/api/model-profiles") {
        const body = await readJson(request);
        const profiles = Array.isArray(body.profiles) ? body.profiles.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : [];
        const settings = await store.setModelProfiles(profiles, typeof body.defaultModelProfileId === "string" ? body.defaultModelProfileId : undefined);
        writeJson(response, 200, { profiles: await store.getPublicModelProfiles(), defaultModelProfileId: settings.defaultModelProfileId });
        broadcast({ type: "SETTINGS_CHANGED" });
        return;
      }
      if (method === "PATCH" && url.pathname === "/api/permission-level") {
        const body = await readJson(request);
        const level = stringValue(body.level, "ask");
        writeJson(response, 200, { ok: true, level: await store.setPermissionLevel(level) });
        return;
      }
      if (method === "GET" && url.pathname === "/api/permission-level") {
        writeJson(response, 200, { level: (await store.getSettings()).permissionLevel });
        return;
      }

      if (method === "GET" && url.pathname === "/api/chat/sessions") {
        const requestedMode = url.searchParams.get("mode");
        writeJson(response, 200, { sessions: await store.list(requestedMode ? modeValue(requestedMode) : undefined) });
        return;
      }
      if (method === "POST" && url.pathname === "/api/chat/sessions") {
        const body = await readJson(request);
        const created = await store.create({ identityId: null, mode: modeValue(body.mode), title: typeof body.title === "string" ? body.title : undefined });
        writeJson(response, 201, created);
        return;
      }
      const sessionParts = routeParts(url.pathname, "/api/chat/sessions/");
      if (sessionParts?.length === 1) {
        const sessionId = sessionParts[0];
        if (method === "GET") {
          writeJson(response, 200, await store.get(sessionId));
          return;
        }
        if (method === "PATCH") {
          const body = await readJson(request);
          if (typeof body.title === "string") {
            const renamed = await store.rename(sessionId, body.title);
            if (!renamed) { writeJson(response, 404, { ok: false, error: "SESSION_NOT_FOUND" }); return; }
          }
          if (typeof body.pinned === "boolean") await store.setPinned(sessionId, body.pinned);
          const updated = await store.updateSession(sessionId, body);
          if (!updated) { writeJson(response, 404, { ok: false, error: "SESSION_NOT_FOUND" }); return; }
          writeJson(response, 200, updated);
          return;
        }
        if (method === "DELETE") {
          writeJson(response, (await store.delete(sessionId)) ? 204 : 404, {});
          return;
        }
      }
      if (sessionParts?.length === 2) {
        const [sessionId, action] = sessionParts;
        if (action === "pending" && method === "GET") { writeJson(response, 200, { queue: await store.pendingList(sessionId) }); return; }
        if (action === "pending" && method === "POST") {
          const body = await readJson(request);
          const result = await store.enqueue(sessionId, {
            id: stringValue(body.id, randomBytes(12).toString("hex")),
            rawContent: stringValue(body.rawContent),
            visibleContent: stringValue(body.visibleContent, stringValue(body.rawContent)),
            ...(Array.isArray(body.attachments) ? { attachments: body.attachments as never } : {}),
            ...(typeof body.userSticker === "string" ? { userSticker: body.userSticker } : {}),
          });
          writeJson(response, result.ok ? 200 : 404, result); return;
        }
        if (action === "pending-remove" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await store.pendingRemove(sessionId, stringValue(body.messageId))); return; }
        if (action === "pending-edit" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await store.pendingEdit(sessionId, stringValue(body.messageId), { rawContent: stringValue(body.rawContent), visibleContent: stringValue(body.visibleContent, stringValue(body.rawContent)), ...(typeof body.userSticker === "string" ? { userSticker: body.userSticker } : {}) })); return; }
        if (action === "pending-adjust" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await store.pendingAdjust(sessionId, stringValue(body.messageId))); return; }
        if (action === "claim" && method === "POST") { writeJson(response, 200, await store.claim(sessionId)); return; }
        if (action === "dispatch-complete" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await store.completeDispatch(sessionId, stringValue(body.messageId))); return; }
        if (action === "checkpoint" && method === "POST") { const body = await readJson(request); writeJson(response, 200, await store.checkpointPresentation(sessionId, stringValue(body.messageId), stringValue(body.mutationKey), body.patch)); return; }
      }

      if (method === "GET" && url.pathname === "/api/sidebar") { writeJson(response, 200, await store.sidebar()); return; }
      if (method === "PUT" && url.pathname === "/api/sidebar") { const body = await readJson(request); writeJson(response, 200, await store.applySidebar(Number(body.expectedRevision ?? 0), (body.draft ?? body) as never)); return; }
      if (method === "GET" && url.pathname === "/api/workspaces/default") { writeJson(response, 200, { path: process.cwd(), displayName: path.basename(process.cwd()) || process.cwd() }); return; }
      if (method === "GET" && url.pathname === "/api/workspaces/recent") { writeJson(response, 200, { paths: await store.recentProjects() }); return; }
      if (method === "POST" && url.pathname === "/api/workspaces/validate") { const body = await readJson(request); const candidate = stringValue(body.path); const info = await stat(candidate).catch(() => null); writeJson(response, 200, info?.isDirectory() ? { ok: true, path: path.resolve(candidate) } : { ok: false, error: "WORKSPACE_NOT_DIRECTORY" }); return; }
      const workspaceParts = routeParts(url.pathname, "/api/workspaces/");
      if (workspaceParts?.length === 2 && workspaceParts[1] === "learn-init" && method === "POST") {
        const sessionValue = await store.get(workspaceParts[0]); const root = sessionValue?.workspaceBinding?.workspaceRoot;
        if (!root) { writeJson(response, 200, { ok: false, error: "NO_WORKSPACE" }); return; }
        const entries = ["materials", "notes", "exercises", "templates", "learn/progress.md"]; const created: string[] = []; const skipped: string[] = [];
        for (const rel of entries) { const target = path.join(root, rel); const existing = await stat(target).catch(() => null); if (existing) { skipped.push(rel); continue; } if (rel.includes("/")) await mkdir(path.dirname(target), { recursive: true }); else if (!path.extname(rel)) await mkdir(target, { recursive: true }); else await mkdir(path.dirname(target), { recursive: true }); if (path.extname(rel)) await writeFile(target, "# 学习进度\n\n", { flag: "wx" }).catch(() => undefined); created.push(rel); }
        writeJson(response, 200, { ok: true, created, skipped }); return;
      }
      if (workspaceParts?.length === 2 && (method === "GET" || method === "POST")) {
        const [sessionId, operation] = workspaceParts;
        const bound = await store.get(sessionId);
        const root = bound?.workspaceBinding?.workspaceRoot;
        if (!root) { writeJson(response, 200, { ok: false, code: "NO_WORKSPACE" }); return; }
        const relative = operation === "list" ? (url.searchParams.get("path") ?? "") : stringValue((await readJson(request)).path);
        const candidate = path.resolve(root, relative);
        if (candidate !== root && !candidate.startsWith(`${path.resolve(root)}${path.sep}`)) { writeJson(response, 200, { ok: false, code: "OUT_OF_ROOT" }); return; }
        if (operation === "list" && method === "GET") {
          try {
            const entries = await readdir(candidate, { withFileTypes: true });
            writeJson(response, 200, { ok: true, entries: entries.filter((entry) => !entry.name.startsWith(".")).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).map((entry) => ({ name: entry.name, relPath: path.relative(root, path.join(candidate, entry.name)).replaceAll(path.sep, "/"), isDir: entry.isDirectory() })) });
          } catch { writeJson(response, 200, { ok: false, code: "LIST_FAILED" }); }
          return;
        }
        if (operation === "read" && method === "POST") {
          try {
            const info = await stat(candidate); if (info.isDirectory()) { writeJson(response, 200, { ok: false, code: "IS_DIRECTORY" }); return; }
            if (info.size > 1024 * 1024) { writeJson(response, 200, { ok: false, code: "TOO_LARGE" }); return; }
            const content = await readFile(candidate, "utf8"); writeJson(response, 200, { ok: true, content, size: info.size });
          } catch { writeJson(response, 200, { ok: false, code: "READ_FAILED" }); }
          return;
        }
      }

      if (method === "POST" && url.pathname === "/api/agui/run") {
        const body = await readJson(request);
        const sessionId = stringValue(body.sessionId);
        const assistantId = stringValue(body.assistantTurnId, randomBytes(12).toString("hex"));
        const user = body.currentUser && typeof body.currentUser === "object" ? body.currentUser as Record<string, unknown> : {};
        const text = stringValue(user.text, stringValue(user.visibleContent));
        const session = await store.get(sessionId);
        if (!session) { writeJson(response, 404, { success: false, error: "SESSION_NOT_FOUND" }); return; }
        const last = session.messages.at(-1);
        const visible = last?.role === "user" && (!user.turnId || last.id === user.turnId) && last.content.trim() === text.trim()
          ? last.content : "";
        const currentUserText = body.transcriptRewind ? undefined : stringValue(user.visibleContent, visible);
        if (session.messages.some((message) => message.id === assistantId) || [...running.values()].some((run) => run.sessionId === sessionId && run.assistantId === assistantId)) {
          writeJson(response, 409, { success: false, error: "ASSISTANT_TURN_ALREADY_EXISTS" });
          return;
        }
        const activeRuns = [...running.values()].filter((run) => run.sessionId === sessionId).length;
        if (activeRuns >= MAX_ACTIVE_RUNS_PER_SESSION) {
          writeJson(response, 429, { success: false, error: "SESSION_RUN_LIMIT_REACHED" }, { "Retry-After": "5" });
          return;
        }
        const now = Date.now();
        const recentRuns = (runHistory.get(sessionId) ?? []).filter((at) => at > now - 60_000);
        if (recentRuns.length >= MAX_RUNS_PER_MINUTE) {
          writeJson(response, 429, { success: false, error: "RUN_RATE_LIMITED" }, { "Retry-After": "60" });
          return;
        }
        recentRuns.push(now);
        runHistory.set(sessionId, recentRuns);
        const runId = randomBytes(16).toString("hex");
        const runState = { cancelled: false, sessionId, assistantId, controller: new AbortController() };
        try {
          await store.patchMessage(sessionId, assistantId, { role: "model", content: "", at: Date.now(), runSnapshot: { runId, status: "running", updatedAt: Date.now() } });
        } catch (error) {
          running.delete(runId);
          throw error;
        }
        running.set(runId, runState);
        writeJson(response, 200, { success: true, runId });
        void (async () => {
          // Give the browser time to finish the authenticated WebSocket upgrade
          // before the first AG-UI event is published.
          await new Promise((resolve) => setTimeout(resolve, 100));
          const emit = (event: Record<string, unknown>) => broadcast({ ...event, runId, sessionId });
          emit({ type: "RUN_STARTED" });
          emit({ type: "TEXT_MESSAGE_START", messageId: assistantId });
          let accumulated = "";
          let reasoning = "";
          let reasoningStarted = false;
          const state = running.get(runId)!;
          try {
            let recordWebTurn: (() => Promise<void>) | undefined;
            const result = await requestSessionModel(store, sessionId, text.trim(), { persona, currentUserText, styleId: body.styleId, legacyStyle: body.style, signal: state.controller.signal, media,
              webRun: { runId, assistantId, afterCommit: record => { recordWebTurn = record; } },
              onRetryStatus: status => {
                if (state.cancelled) return;
                if (status.discardDraft) {
                  if (reasoningStarted) emit({ type: "REASONING_MESSAGE_END", messageId: `${assistantId}-reasoning` });
                  accumulated = reasoning = "";
                  reasoningStarted = false;
                  status = { ...status, reasoningMessageId: `${assistantId}-reasoning` };
                }
                emit({ type: "CUSTOM", name: "cyrene.model.retry", value: status });
              }, onDelta: (delta) => {
              if (state.cancelled) return;
              if (delta.type === "text_delta") { accumulated += delta.delta; emit({ type: "TEXT_MESSAGE_CONTENT", messageId: assistantId, delta: delta.delta }); }
              if (delta.type === "reasoning_delta") {
                if (!reasoningStarted) { reasoningStarted = true; emit({ type: "REASONING_MESSAGE_START", messageId: `${assistantId}-reasoning` }); }
                reasoning += delta.delta; emit({ type: "REASONING_MESSAGE_CONTENT", messageId: `${assistantId}-reasoning`, delta: delta.delta });
              }
            } });
            if (reasoningStarted) emit({ type: "REASONING_MESSAGE_END", messageId: `${assistantId}-reasoning` });
            const terminalStatus = state.cancelled ? "cancelled" : "success";
            const currentSession = await store.get(sessionId);
            const settings = await store.getSettings();
            const sticker = state.cancelled || currentSession?.mode === "code" ? null : await media.matchReply(result.text, text, {
              enabled: settings.config.stickerEnabled !== false,
              threshold: typeof settings.config.stickerSimilarityThreshold === "number" ? settings.config.stickerSimilarityThreshold : undefined,
            });
            await store.patchMessage(sessionId, assistantId, { content: result.text, reasoning: result.thinking ?? reasoning, sticker, ...(result.generatedAttachments?.length ? { attachments: result.generatedAttachments } : {}), runSnapshot: { runId, status: "terminal", terminalStatus, updatedAt: Date.now() } });
            if (terminalStatus === "success" && !state.cancelled) await recordWebTurn?.();
            emit({ type: "TEXT_MESSAGE_END", messageId: assistantId });
            if (result.generatedAttachments?.length) emit({ type: "CUSTOM", name: "cyrene.image_attachments", value: { messageId: assistantId, attachments: result.generatedAttachments } });
            emit({ type: "CUSTOM", name: "cyrene.sticker", value: sticker });
            emit({ type: "RUN_FINISHED", status: terminalStatus, result: { status: terminalStatus, externalEffectsMayContinue: false } });
          } catch (error) {
            const message = modelError(error);
            const terminalStatus = state.cancelled ? "cancelled" : "runtime_error";
            await store.patchMessage(sessionId, assistantId, { content: accumulated || (state.cancelled ? "" : `模型请求失败：${message}`), reasoning, runSnapshot: { runId, status: "terminal", terminalStatus, updatedAt: Date.now() } });
            if (state.cancelled) emit({ type: "RUN_FINISHED", status: "cancelled", result: { status: "cancelled", externalEffectsMayContinue: false } });
            else emit({ type: "RUN_ERROR", message, code: "MODEL_REQUEST_FAILED", result: { status: "runtime_error", reason: message, externalEffectsMayContinue: false } });
          } finally { running.delete(runId); }
        })().catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          broadcast({
            type: "RUN_ERROR",
            runId,
            sessionId,
            status: "runtime_error",
            message,
            result: { status: "runtime_error", reason: message, externalEffectsMayContinue: true },
          });
          running.delete(runId);
        });
        return;
      }
      if (method === "POST" && url.pathname === "/api/agui/cancel") { const body = await readJson(request); const runId = stringValue(body.runId); const run = running.get(runId); if (run) { run.cancelled = true; run.controller.abort(); } writeJson(response, 200, { ok: true }); return; }

      if (method === "GET" && url.pathname === "/api/browser/state") { writeJson(response, 200, browserStates.get(session.username) ?? EMPTY_BROWSER_PANEL_STATE); return; }
      if (method === "POST" && url.pathname === "/api/browser/navigate") {
        const body = await readJson(request); const target = stringValue(body.url);
        if (!/^https?:\/\//i.test(target)) { writeJson(response, 200, { ok: false, error: "invalid_url" }); return; }
        const id = randomBytes(8).toString("hex"); const state: BrowserPanelState = { activeTabId: id, tabs: [{ id, kind: "web", url: target, title: target, loading: false, canGoBack: false, canGoForward: false, crashed: false }] };
        browserStates.set(session.username, state); writeJson(response, 200, { ok: true }); broadcast({ type: "BROWSER_STATE", state }); return;
      }
      if (method === "POST" && url.pathname === "/api/browser/new-tab") { const id = randomBytes(8).toString("hex"); const state = browserStates.get(session.username) ?? { activeTabId: id, tabs: [] }; state.tabs.push({ id, kind: "web", url: "", title: "", loading: false, canGoBack: false, canGoForward: false, crashed: false }); state.activeTabId = id; browserStates.set(session.username, state); writeJson(response, 200, { ok: true }); return; }
      if (method === "POST" && url.pathname === "/api/browser/action") { writeJson(response, 200, { ok: true }); return; }

      if (method === "GET" && url.pathname === "/api/runtime") { writeJson(response, 200, { ok: true, platform: "linux-web", username: session.username, live2d: false }); return; }

      writeJson(response, 404, { ok: false, error: "ROUTE_NOT_IMPLEMENTED" });
    } catch (error) {
      const code = error instanceof Error ? error.message : "REQUEST_FAILED";
      const status = code === "REQUEST_TOO_LARGE" || code === "CORE_FILE_TOO_LARGE" || code === "CORE_DIRECTORY_TOO_LARGE" ? 413
        : code === "E_LEARN_EXAM_PAGE_FORBIDDEN" || code === "CORE_CHANNEL_FORBIDDEN" || code === "CORE_PATH_FORBIDDEN" || code === "CORE_SYMLINK_FORBIDDEN" ? 403
          : code === "CORE_PATH_NOT_FOUND" ? 404 : 400;
      logger.warn(`[web] request failed code=${code}`);
      if (!response.headersSent) writeJson(response, status, { ok: false, error: code }); else response.destroy();
    }
  });
  // Cloudflare Tunnel commonly reuses one origin connection for several
  // browser requests. Node's five-second default keep-alive is too short for
  // that path and causes avoidable TCP/TLS handshakes during SPA navigation.
  // Keep idle connections warm for one minute while leaving the header timeout
  // slightly larger so slow clients cannot hold a socket indefinitely.
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
  server.maxRequestsPerSocket = 1_000;

  websocketServer.on("connection", (socket, request) => {
    realtime.connect(socket, parseCookies(request)[SESSION_COOKIE]);
    logger.info(`[web] websocket connected path=${request.url || "/ws"}`);
  });

  server.on("upgrade", (request, socket, head) => {
    try {
      const url = new URL(request.url || "/", "http://cyrene.local");
      if (url.pathname !== "/ws") { socket.destroy(); return; }
      const session = auth.getSession(parseCookies(request)[SESSION_COOKIE]);
      const origin = headerValue(request.headers.origin);
      if (origin && new URL(origin).host !== request.headers.host) { socket.destroy(); return; }
      if (!session) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      websocketServer.handleUpgrade(request, socket, head, (websocket) => {
        websocketServer.emit("connection", websocket, request);
      });
    } catch {
      socket.destroy();
    }
  });

  return {
    server,
    auth,
    initialSetupToken: setupToken,
    startChannels: () => core ? core.start() : channels.start(),
    close: async () => {
      for (const run of running.values()) { run.cancelled = true; run.controller.abort(); }
      await channels.stop();
      await core?.close();
      realtime.revoke();
      for (const socket of websocketServer.clients) socket.close(1001, "server shutting down");
      await new Promise<void>((resolve) => websocketServer.close(() => resolve()));
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

export async function startWebServer(options: WebServerOptions = {}): Promise<WebServerHandle> {
  const host = options.host ?? process.env.CYRENE_WEB_HOST ?? DEFAULT_HOST;
  const port = options.port ?? Number(process.env.CYRENE_WEB_PORT || DEFAULT_PORT);
  const staticRoot = options.staticRoot ?? path.resolve(__dirname, "..", "..", "renderer");
  const handle = createWebServer({ ...options, staticRoot });
  if (!(await handle.auth.isInitialized())) {
    const setupToken = options.setupToken ?? process.env.CYRENE_SETUP_TOKEN;
    if (setupToken) {
      (options.logger ?? console).info("[web-auth] server is uninitialized; use CYRENE_SETUP_TOKEN or the configured setup token to bootstrap");
    } else {
      (options.logger ?? console).info("[web-auth] server is uninitialized; one-time setup token:", handle.initialSetupToken);
    }
  }
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      handle.server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      handle.server.off("error", onError);
      resolve();
    };
    handle.server.once("error", onError);
    handle.server.once("listening", onListening);
    handle.server.listen(port, host);
  });
  (options.logger ?? console).info(`[web] listening on http://${host}:${port}`);
  // Connector startup is intentionally after the authenticated Web server is listening,
  // so a failed external connection never prevents the browser from opening settings.
  await handle.startChannels();
  return handle;
}

function randomSetupToken(): string {
  return randomBytes(24).toString("base64url");
}

if (require.main === module) {
  void startWebServer().then(handle => {
    let closing = false;
    const shutdown = () => { if (closing) return; closing = true; void handle.close().then(() => process.exit(0), error => { console.error("[web] shutdown failed", error); process.exit(1); }); };
    process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  }).catch((error) => {
    console.error("[web] startup failed", error);
    process.exitCode = 1;
  });
}
