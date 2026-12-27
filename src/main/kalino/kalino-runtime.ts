import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  mkdir,
  stat,
  lstat,
  realpath,
  readdir,
  readFile,
  rm,
  rename,
  copyFile,
  open,
  mkdtemp,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { isSelectionId } from "../../shared/profile-selection";
import type { ResponsesClientConfig } from "../../shared/responses-client";
import {
  approvals,
  kalinoDefaults,
  type KalinoPrefs,
  type KalinoRuntime,
  type KalinoRecord,
} from "../../shared/kalino";
import release from "./release.json";
import voice from "./voice-models.json";

export const isWindowsHost = (platform: string, arch: string, electron?: string) =>
  platform === "win32" && arch === "x64" && !!electron;
const shortcut = /^(?:Ctrl|Alt)(?:\+Shift|\+Alt)?\+(?:[A-Z0-9]|F[1-9]|F1[0-2])$/;
export function parsePrefs(raw: unknown, language = "zh"): KalinoPrefs {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<KalinoPrefs>;
  const validProfile = isSelectionId(p.profileId) && (p.modelId === undefined || isSelectionId(p.modelId));
  return {
    ...kalinoDefaults,
    language: p.language === "en" || (p.language == null && language.startsWith("en")) ? "en" : "zh",
    activation: p.activation === "voice" ? "voice" : "text",
    source: p.source === "local" || p.source === "profile" ? p.source : "cyrene",
    profileId: validProfile ? p.profileId : undefined,
    modelId: validProfile ? p.modelId : undefined,
    shortcut:
      typeof p.shortcut === "string" && shortcut.test(p.shortcut) && !p.shortcut.startsWith("Alt+Alt")
        ? p.shortcut
        : kalinoDefaults.shortcut,
    tools: p.tools === true,
    send: p.send !== false,
    delete: p.delete !== false,
    pay: p.pay !== false,
  };
}
export type Endpoint = {
  baseUrl: string;
  apiKey: string;
  model: string;
  provider?: string;
  explicitTransport?: string;
  responsesClient?: ResponsesClientConfig;
  multimodal?: boolean;
};
export function checkEndpoint(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error("请先设置兼容的模型地址");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  )
    throw Error("请检查桌面操控的模型地址，不要包含凭据、查询参数或片段");
  if (/\/(?:anthropic(?:\/v1)?|messages)\/*$/i.test(url.pathname))
    throw Error("桌面操控不支持 Anthropic Messages，请选择 Chat Completions 或 Responses 视觉接口");
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw Error("远程模型地址须使用 HTTPS");
  return url.href
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/i, "")
    .replace(/\/responses$/i, "/responses");
}
export function usesResponses(endpoint: Endpoint) {
  return endpoint.explicitTransport === "responses" || /\/responses$/i.test(checkEndpoint(endpoint.baseUrl));
}

export function validateEndpoint(model?: Endpoint) {
  if (model?.explicitTransport === "anthropic")
    throw Error("桌面操控不支持 Anthropic Messages，请选择 Chat Completions 或 Responses 视觉接口");
  if (model?.multimodal === false) throw Error("所选模型未启用图片输入，请选择支持视觉的模型");
  if (!model || !/^[\w][\w./:+-]{0,190}$/.test(model.model || ""))
    throw Error("请选择支持图片输入和工具调用的视觉模型");
  return { ...model, baseUrl: checkEndpoint(model.baseUrl) };
}
export function buildArgs(p: KalinoPrefs, voiceMode: boolean, model?: Endpoint) {
  const args = ["start", "--lang", p.language, "--no-blind", "--no-stream-acts", "--act-most", "1"];
  if (!voiceMode) args.push("--no-mic");
  if (p.source !== "local") {
    const endpoint = validateEndpoint(model);
    args.push("--server", endpoint.baseUrl, "--model", endpoint.model);
  }
  const skip = approvals.filter((k) => p[k] === false);
  if (skip.length) args.push("--dangerously-skip-approvals", skip.join(","));
  return args;
}

const clean = (s: unknown) =>
  typeof s === "string" ? s.replace(/[\x00-\x1f\x7f\u202a-\u202e]/g, " ").slice(0, 240) : "";
async function readObject(file: string, max: number) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > max) return;
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return;
  }
}
// Keep native run history discoverable but never guess which result belongs to
// a task by picking the newest directory (two runs can start in one second).
export function runDirectory(root: string, date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
  const time = pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
  return path.join(root, day + "-" + time + "-" + randomUUID().slice(0, 8));
}

export async function readCompletedRun(dir: string, task: string, prefix: string, count: number) {
  try {
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== path.resolve(dir)) return;
    const record = await readObject(path.join(dir, "result.json"), 8 * 1024 * 1024);
    if (!record || record.text !== task || !["done", "replied"].includes(record.status)) return;
    const text = Array.isArray(record.says) ? (record.says.at(-1) ?? "") : "";
    if (
      typeof text !== "string" ||
      (text !== prefix && (Array.from(prefix).length !== 240 || !text.startsWith(prefix)))
    )
      return;
    const steps = Array.isArray(record.steps)
      ? record.steps.filter((s: { kind?: string; status?: string }) => s?.kind && s.status === "done")
      : [];
    if (steps.length !== count) return;
    return {
      text,
      summary: steps
        .slice(-3)
        .map((s: { label?: string }) => clean(s.label))
        .filter(Boolean)
        .join(" → "),
    };
  } catch {
    // A missing or unreadable history file must not discard a verified Result.
    return;
  }
}

export async function localRecords(root: string, clear = false, now = Date.now()): Promise<KalinoRecord[]> {
  const rows: KalinoRecord[] = [];
  if (!existsSync(root) || !(await lstat(root)).isDirectory()) return rows;
  const parent = await realpath(root);
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => b.name.localeCompare(a.name));
  for (const entry of entries) {
    const id = entry.name,
      m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-[a-f0-9]{8})?$/.exec(id);
    if (!m || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    if (at > now + 60000 || now - at > 14 * 86400000) continue;
    const dir = path.join(parent, id);
    if ((await realpath(dir)) !== dir) continue;
    const files = await readdir(dir);
    if (!files.some((name) => ["result.json", "agent.log", "trace.jsonl"].includes(name))) continue;
    if (clear) {
      if ((await lstat(dir)).isDirectory()) await rm(dir, { recursive: true });
      continue;
    }
    const data = await readObject(path.join(dir, "result.json"), 8 * 1024 * 1024);
    const steps: string[] = [];
    let performed = false;
    for (const item of (Array.isArray(data?.steps) ? data.steps : []).slice(0, 200)) {
      if (item?.kind && item.status === "done") performed = true;
      const label = clean(item?.label) || clean(item?.kind);
      if (label) steps.push(label);
    }
    rows.push({
      id,
      title: clean(data?.text) || steps[0] || "桌面会话",
      steps,
      status:
        data?.status === "replied"
          ? performed
            ? "操作后回复"
            : "仅回复"
          : data?.status === "done"
            ? "已完成"
            : data
              ? "未完成"
              : "无结果记录",
    });
  }
  return rows;
}

async function checksum(file: string) {
  const hash = createHash("sha256");
  for await (const piece of createReadStream(file)) hash.update(piece);
  return hash.digest("hex");
}
async function valid(file: string, expected: string) {
  try {
    return (await stat(file)).isFile() && (await checksum(file)) === expected;
  } catch {
    return false;
  }
}
const components = Object.entries(release.assets);
type Report = (line: string) => void;
export class KalinoRuntimeHost {
  private readonly home = os.homedir();
  private readonly env = process.env;
  private readonly config = path.join(this.env.XDG_CONFIG_HOME || path.join(this.home, ".config"), "kalino");
  readonly runs = path.join(this.env.XDG_DATA_HOME || path.join(this.home, ".local/share"), "kalino/runs");
  private readonly cache =
    this.env.HF_HUB_CACHE ||
    this.env.HUGGINGFACE_HUB_CACHE ||
    path.join(
      this.env.HF_HOME || path.join(this.env.XDG_CACHE_HOME || path.join(this.home, ".cache"), "huggingface"),
      "hub",
    );
  private readonly models = [voice.recognizer, voice.silero, voice.smart_turn].flatMap((m) =>
    Object.entries(m.files).map(([name, info]) => ({
      file: path.join(this.cache, "models--" + m.repo.replaceAll("/", "--"), "snapshots", m.revision, name),
      url: "https://huggingface.co/" + m.repo + "/resolve/" + m.revision + "/" + name,
      ...info,
    })),
  );
  private verified = new Map<string, string>();
  readonly managed: string;
  constructor(
    readonly root: string,
    readonly bridgeFile: string,
    private readonly download: typeof fetch = fetch,
  ) {
    this.managed = path.join(root, release.version);
  }
  private async hasModel(item: (typeof this.models)[number]) {
    try {
      const f = await stat(item.file);
      if (f.size !== item.bytes) return false;
      const tag = [f.size, f.mtimeMs, f.ctimeMs].join("/");
      if (this.verified.get(item.file) === tag) return true;
      if (!(await valid(item.file, item.sha256))) return false;
      this.verified.set(item.file, tag);
      return true;
    } catch {
      return false;
    }
  }
  private async locate() {
    const uv =
      this.env.UV_TOOL_DIR ||
      path.join(this.env.APPDATA || path.join(this.home, "AppData/Roaming"), "uv/tools");
    const dirs = [
      this.managed,
      path.join(this.home, ".local/bin"),
      path.join(uv, "kalino/Scripts"),
      path.join(this.home, ".local/share/uv/tools/kalino/Scripts"),
      path.join(this.env.LOCALAPPDATA || this.home, "Programs/Kalino"),
      ...(this.env.PATH || "").split(path.delimiter),
    ];
    let unknown: string | undefined;
    for (const dir of new Set(dirs)) {
      if (!path.isAbsolute(dir) || dir.startsWith("\\\\")) continue;
      const file = path.join(dir, "kalino.exe");
      if (!existsSync(file)) continue;
      unknown ??= file;
      if (!(await valid(file, release.assets["kalino.exe"]))) continue;
      const base = path.dirname(await realpath(file));
      for (const data of [base, path.join(base, "../share/kalino"), path.join(uv, "kalino/share/kalino")]) {
        if (await valid(path.join(data, "kalino-agent.exe"), release.assets["kalino-agent.exe"]))
          return { file, data };
      }
    }
    return { file: unknown, data: undefined };
  }
  private async versionOf(file: string) {
    // Verify the pinned executable directly. A different version can be
    // identified by its wheel metadata, but is never run just to query it.
    if (await valid(file, release.assets["kalino.exe"])) return release.version;
    try {
      const dir = path.dirname(await realpath(file));
      if (path.basename(dir).toLowerCase() !== "scripts") return;
      const lib = path.join(dir, "../Lib/site-packages");
      const metadata = (await readdir(lib)).filter((name) => /^kalino-\d+\.\d+\.\d+\.dist-info$/i.test(name));
      if (metadata.length !== 1) return;
      const meta = path.join(lib, metadata[0], "METADATA");
      const info = await lstat(meta);
      if (!info.isFile() || info.size > 512 * 1024) return;
      const headers = (await readFile(meta, "utf8")).split(/\r?\n\r?\n/)[0];
      if (/^Name: kalino$/im.test(headers)) return /^Version: (\d+\.\d+\.\d+)$/im.exec(headers)?.[1];
    } catch {
      /* Standalone or unrecognized install. */
    }
  }
  async detect(): Promise<KalinoRuntime> {
    const { file, data } = await this.locate();
    const provider = await readObject(path.join(this.config, "providers.json"), 1024 * 1024);
    return {
      path: file,
      installed: !!file,
      compatible: !!data,
      version: data ? release.version : file ? await this.versionOf(file) : undefined,
      bridge: existsSync(this.bridgeFile),
      configured: typeof provider?.use === "string" && !!provider.use,
      voice: (await Promise.all(this.models.map((m) => this.hasModel(m)))).every(Boolean),
    };
  }
  async prepare(voiceMode: boolean) {
    const { data } = await this.locate();
    if (!data) throw Error("请先在桌面操控设置中安装兼容版本");
    if (!existsSync(this.bridgeFile)) throw Error("缺少桌面组件，开发版请先运行 pnpm run prepare:kalino");
    const bin = path.join(this.root, "host");
    await mkdir(bin, { recursive: true });
    for (const [file, hash] of components) {
      if (file === "kalino.exe" || (!voiceMode && file.startsWith("onnx"))) continue;
      const target = path.join(bin, file);
      if (!(await valid(target, hash))) {
        if (!(await valid(path.join(data, file), hash))) throw Error("组件校验失败，请重新安装");
        await copyFile(path.join(data, file), target);
        if (!(await valid(target, hash))) throw Error("组件校验失败，请重新安装");
      }
    }
    const exe = path.join(bin, "cyrene-kalino.exe");
    if (!(await valid(exe, await checksum(this.bridgeFile)))) await copyFile(this.bridgeFile, exe);
    return exe;
  }
  private async fetchFile(
    file: string,
    url: string,
    size: number,
    hash: string,
    signal: AbortSignal,
    log: Report,
  ) {
    const tmp = file + "." + randomUUID() + ".part";
    await mkdir(path.dirname(file), { recursive: true });
    try {
      const response = await this.download(url, { signal });
      if (!response.ok || !response.body) throw Error("下载失败，请检查网络");
      const out = await open(tmp, "wx");
      let n = 0,
        last = 0;
      const sum = createHash("sha256");
      try {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          signal.throwIfAborted();
          n += value.byteLength;
          if (n > size) throw Error("下载内容过大");
          sum.update(value);
          await out.writeFile(value);
          if (Date.now() - last > 550) {
            last = Date.now();
            log(path.basename(file) + " · " + Math.floor((n * 100) / size) + "%");
          }
        }
      } finally {
        await out.close();
      }
      if (n !== size || sum.digest("hex") !== hash) throw Error("文件校验失败，请重试");
      signal.throwIfAborted();
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  async install(what: "voice" | "program", signal: AbortSignal, log: Report) {
    if (what === "voice") {
      log("正在检查本地语音模型");
      for (const m of this.models) {
        signal.throwIfAborted();
        if (!(await this.hasModel(m))) await this.fetchFile(m.file, m.url, m.bytes, m.sha256, signal, log);
      }
      return;
    }
    await mkdir(this.root, { recursive: true });
    const temp = await mkdtemp(path.join(this.root, "install-"));
    try {
      log("正在下载官方 Windows x64 版本 " + release.version);
      const file = path.join(temp, "kalino.whl");
      await this.fetchFile(file, release.url, 9418303, release.sha256, signal, log);
      log("正在校验和解包");
      await promisify(execFile)(
        path.join(process.env.SystemRoot || "C:/Windows", "System32/tar.exe"),
        ["-xf", file, "-C", temp],
        { windowsHide: true, signal },
      );
      const base = path.join(temp, "kalino-" + release.version + ".data");
      await mkdir(this.managed, { recursive: true });
      for (const [name, hash] of components.slice().reverse()) {
        const from = path.join(base, name === "kalino.exe" ? "scripts" : "data/share/kalino", name);
        if (!(await valid(from, hash))) throw Error("安装文件校验失败");
        signal.throwIfAborted();
        await rename(from, path.join(this.managed, name));
      }
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  async latest() {
    const res = await this.download("https://pypi.org/pypi/kalino/json", {
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw Error("检查更新失败");
    const v = ((await res.json()) as { info: { version: string } }).info?.version;
    if (!/^\d+\.\d+\.\d+$/.test(v)) throw Error("无法识别版本");
    return v === release.version ? "当前支持 " + v : "官方已发布 " + v + "，当前支持 " + release.version;
  }
}
