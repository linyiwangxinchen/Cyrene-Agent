import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink, readdir, lstat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { openSkyVersion } from "../opensky/agent";
import { promisify } from "node:util";
import path from "node:path";

import { isSelectionId } from "../../shared/profile-selection";
import type { ResponsesClientConfig } from "../../shared/responses-client";
import {
  freefallDefaults,
  type FreefallPrefs,
  type FreefallRuntime,
  type FreefallRecord,
} from "../../shared/freefall";
export const isWindowsHost = (platform: string, arch: string, electron?: string) =>
  platform === "win32" && arch === "x64" && !!electron;
export function clientEnv() {
  const { SystemRoot, TEMP, TMP } = process.env;
  return { SystemRoot, windir: SystemRoot, TEMP, TMP };
}
const shortcut = /^(?:Ctrl|Alt)(?:\+Shift|\+Alt)?\+(?:[A-Z0-9]|F[1-9]|F1[0-2])$/;
export function parsePrefs(raw: unknown, language = "zh"): FreefallPrefs {
  const p = (raw && typeof raw === "object" ? raw : {}) as Omit<Partial<FreefallPrefs>, "source"> & {
    source?: unknown;
    engine?: string;
  };
  const migrated = p.engine !== "freefall" && p.engine !== "opensky";
  const validProfile =
    p.source !== "local" &&
    isSelectionId(p.profileId) &&
    (p.modelId === undefined || isSelectionId(p.modelId));
  return {
    ...freefallDefaults,
    execution: p.engine === "opensky" && p.execution === "foreground" ? "foreground" : "background",
    language: p.language === "en" || (p.language == null && language.startsWith("en")) ? "en" : "zh",
    activation: !migrated && p.activation === "voice" ? "voice" : "text",
    source: p.source === "local" || p.source === "profile" ? "profile" : "cyrene",
    profileId: validProfile ? p.profileId : undefined,
    modelId: validProfile ? p.modelId : undefined,
    shortcut:
      typeof p.shortcut === "string" && shortcut.test(p.shortcut) && !p.shortcut.startsWith("Alt+Alt")
        ? p.shortcut
        : freefallDefaults.shortcut,
    tools: !migrated && p.tools === true,
    browserHelp: p.browserHelp === undefined ? freefallDefaults.browserHelp : p.browserHelp === true,
    allowPaintFocus: p.engine === "opensky" && p.allowPaintFocus === true,
    generateReference: p.engine === "opensky" && p.generateReference === true,
    send: migrated || p.send !== false,
    delete: migrated || p.delete !== false,
    pay: migrated || p.pay !== false,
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
  chatRequestTimeoutSec?: number;
  onVisionWait?: (message: string) => void;
  renderReference?: import("../opensky/reference-image").ReferenceRenderer;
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

const recordName = /^\d{13}-[0-9a-f-]{36}\.json$/;
export async function localRecords(root: string, clear = false, now = Date.now()): Promise<FreefallRecord[]> {
  const rows: FreefallRecord[] = [];
  if ((await lstat(root).catch(() => undefined))?.isDirectory() !== true) return rows;
  for (const file of (await readdir(root))
    .filter((f) => recordName.test(f))
    .sort()
    .reverse()) {
    const name = path.join(root, file);
    const info = await lstat(name).catch(() => undefined);
    if (!info?.isFile()) continue;
    const time = Number(file.slice(0, 13));
    if (clear || now - time > 14 * 86400000) {
      await unlink(name);
      continue;
    }
    if (info.size > 32768 || rows.length >= 200) continue;
    try {
      const { title, status, steps } = JSON.parse(await readFile(name, "utf8"));
      if (
        typeof title === "string" &&
        typeof status === "string" &&
        Array.isArray(steps) &&
        steps.every((s) => typeof s === "string")
      )
        rows.push({ id: file, title, status, steps });
    } catch {
      /* Ignore incomplete records. */
    }
  }
  return rows;
}
export class FreefallRuntimeHost {
  readonly runs: string;
  constructor(
    root: string,
    readonly exe: string,
    readonly nativePaper?: () => { paint: string; folder: string },
  ) {
    this.runs = path.join(root, "freefall-runs");
  }
  async detect(): Promise<FreefallRuntime> {
    const data = await readFile(this.exe).catch(() => undefined);
    const hash = await readFile(path.join(path.dirname(this.exe), "SHA256"), "utf8").catch(() => "");
    const verified = !!data && createHash("sha256").update(data).digest("hex") === hash.trim();
    const compatible =
      verified &&
      (await promisify(execFile)(this.exe, ["--capabilities"], {
        windowsHide: true,
        timeout: 2500,
        encoding: "utf8",
        maxBuffer: 1024,
        env: clientEnv(),
      }).then(
        ({ stdout }) => stdout.trim() === "cyrene-dual-input-v3",
        () => false,
      ));
    return { installed: !!data, compatible, version: compatible ? openSkyVersion : undefined };
  }
  async prepare() {
    if (!(await this.detect()).compatible) throw Error("桌面输入组件缺失或校验失败，请重新安装昔涟");
    return this.exe;
  }
  async preparePencil() {
    return this.drawingHelper("cyrene-paint.exe", "RPaint-SHA256");
  }
  async prepareColor() {
    return this.drawingHelper("cyrene-color.exe", "Color-SHA256");
  }
  private async drawingHelper(file: string, checksum: string) {
    const root = path.dirname(this.exe);
    const exe = path.join(root, file);
    const data = await readFile(exe).catch(() => undefined);
    const digest = await readFile(path.join(root, checksum), "utf8").catch(() => "");
    if (!data || createHash("sha256").update(data).digest("hex") !== digest.trim())
      throw Error("绘图组件缺失或校验失败，请重新安装桌面组件");
    return exe;
  }
  // Store action types, never the typed text, screenshots, titles or model output.
  async record(title: string, status: string, steps: string[]) {
    await mkdir(this.runs, { recursive: true });
    if (!(await lstat(this.runs)).isDirectory()) return;
    await writeFile(
      path.join(this.runs, Date.now() + "-" + randomUUID() + ".json"),
      JSON.stringify({ title, status, steps }),
      { flag: "wx" },
    );
    await localRecords(this.runs);
  }
}
