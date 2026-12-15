import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { CompanionTaskConditions, CompanionTaskEvidence, CompanionTaskKind, CompanionTaskLesson, CompanionTaskMethod } from "../../shared/companion";
import type { ToolCallResult } from "./types";

const READ_TOOLS = ["Read", "read_file"] as const;
const SEARCH_TOOLS = ["Grep", "search_text"] as const;
const LIST_TOOLS = ["list_dir", "Glob"] as const;
const WRITE_TOOLS = ["Write", "Edit", "write_file", "multi_edit", "apply_patch"] as const;
const DOCUMENT_NAME = /[\p{L}\p{N}_.-]+\.(?:md|txt|csv|tsv|rst|log)\b/iu;
const QUOTED_DOCUMENT = /["“「『'\x60]([^"”」』'\x60\r\n]+\.(?:md|txt|csv|tsv|rst|log))["”」』'\x60]/iu;
const READ_REQUEST_PREFIX = /^(?:(?:请|帮我|麻烦你|替我|给我)\s*)*(?:(?:详细|认真|直接|先)\s*)?(?:读取|读一下|读一读|读|阅读|打开|看看|看一下|查看|概括|总结)\s*/u;
const LEADING_DOCUMENT = /^((?:[a-z]:[\\/])?[^:"“”「」『』'\x60\r\n，。！？；?*<>|]+?\.(?:md|txt|csv|tsv|rst|log))(?=$|[\s，。！？；,.!?;])/iu;

/** Keep the complete named target; never recover a basename from an ambiguous path fragment. */
function requestedDocument(text: string): string | undefined {
  const quoted = QUOTED_DOCUMENT.exec(text);
  if (quoted) {
    const rest = text.slice(0, quoted.index) + text.slice(quoted.index + quoted[0].length);
    return DOCUMENT_NAME.test(rest) ? undefined : quoted[1];
  }
  const request = text.trim().replace(READ_REQUEST_PREFIX, "");
  const match = LEADING_DOCUMENT.exec(request);
  return match && !DOCUMENT_NAME.test(request.slice(match[0].length)) ? match[1].trim() : undefined;
}

export function classifyTaskMethodRequest(text: string): CompanionTaskKind | undefined {
  const request = text.trim();
  if (!request || request.length > 500 || /[\r\n]/.test(request)) return;
  if (/(?:部署|下载|上传|口令|密钥|密码|渗透|漏洞利用)/u.test(request)) return;
  if (/(?:修复|修正|排除).*(?:bug|错误|故障|报错|失败|问题)/iu.test(request)) return "repair-verified";
  if (/(?:生成|创建|写入|导出)/u.test(request) && /\.json\b/iu.test(request)) return "artifact-verified";
  if (/(?:删掉|删除|改写|修改|替换|写入|生成文件|下载|上传|运行|执行|部署|漏洞|利用链|渗透|攻击|口令|密钥|密码)/.test(request)) return;
  if (/(?:查找|搜索|检索|找一下|找出|找找|定位|哪份文档|哪个文件|哪些文件)/.test(request)
    && /(?:写了|写着|提到|包含|出现|关键字|关键词|哪一行|哪一段|在哪一页)/.test(request)) return "find-content";
  if (/(?:列出|列一下|看看|查看|盘点|梳理|有哪些|有什么)/.test(request)
    && /(?:目录|工作区|文件夹)/.test(request)) return "survey-directory";
  if (DOCUMENT_NAME.test(request) && /(?:读|打开|看看|看一下|查看|概括|总结|写了什么)/.test(request)) return "read-document";
}

function canonicalPath(value: string): string | undefined {
  try {
    const resolved = realpathSync.native(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return undefined;
  }
}

export function workspaceTaskKey(workspaceRoot: string): string | undefined {
  const root = canonicalPath(workspaceRoot);
  return root && hashWorkspaceRoot(root);
}

function hashWorkspaceRoot(root: string): string {
  return createHash("sha256").update(root).digest("hex");
}

function workspacePath(root: string, value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  const resolved = canonicalPath(path.resolve(root, value));
  if (!resolved) return;
  const relative = path.relative(root, resolved);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return;
  return resolved;
}

function jsonResult(output: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(output);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function completeSearch(root: string, result: ToolCallResult, data: Record<string, unknown>): boolean {
  if (incompleteResult(data)) return false;
  const grep = result.toolId === "Grep";
  const { args } = result;
  const sources = grep ? [args.path || "."] : Array.isArray(args.paths) ? args.paths : ["."];
  if (sources.length === 0 || sources.some(source => !workspacePath(root, source))) return false;
  const query = grep ? args.pattern : args.query;
  if (typeof query !== "string" || !query.trim()) return false;
  try {
    if (grep || args.mode === "regex") new RegExp(query);
    return true;
  } catch {
    return false;
  }
}

function incompleteResult(data: Record<string, unknown>): boolean {
  return data.success === false || data.truncated === true
    || (Array.isArray(data.rejectedPaths) ? data.rejectedPaths.length > 0 : Boolean(data.rejectedPaths));
}

function taskPrompt(lessons: readonly CompanionTaskLesson[], tools: ReadonlySet<string>, environment?: string): string {
  const read = READ_TOOLS.find(id => tools.has(id));
  const search = SEARCH_TOOLS.find(id => tools.has(id));
  const list = LIST_TOOLS.find(id => tools.has(id));
  const hints: Record<CompanionTaskMethod, string | undefined> = {
    "search-then-read": read && search ? "先用 " + search + " 找到内容命中，再用 " + read + " 核对命中文件的上下文。" : undefined,
    "list-then-read": read && list ? "先用 " + list + " 缩小文件范围，再用 " + read + " 阅读相关文本。" : undefined,
    "read-direct": read ? "用户给出明确文件名和位置时，直接用 " + read + " 阅读。" : undefined,
    "list-directory": list ? "盘点工作区文件时，先用 " + list + " 取得实际清单。" : undefined,
    "reproduce-edit-test": tools.has("run_shell") && WRITE_TOOLS.some(id => tools.has(id))
      ? "先用明确的测试复现失败，修改相关实现，再运行同一测试核验；先前测试内容保持不变，不把退出码零或自评当作修复成功。" : undefined,
    "write-validate": read && WRITE_TOOLS.some(id => tools.has(id))
      ? "生成明确指定的 JSON 文件后，读回实际文件并校验结构。结构通过只说明文件可解析，业务内容仍需按本轮要求验收。" : undefined,
  };
  const hint = lessons.filter(item => !item.conditions || item.conditions.environment === environment).map(item => hints[item.method]).find(Boolean);
  return hint ? "[当前工作区做事经验]\n同类任务可优先尝试：" + hint
    + "\n以本轮请求、工具权限和实际返回为准。命中不足时换一种方式核对。" : "";
}

type Observation = { method: CompanionTaskMethod; outcome: "worked" | "missed"; conditions?: CompanionTaskConditions; evidence?: CompanionTaskEvidence };
type LocatedFiles = { round: number; files: Set<string>; directory?: string };

function documentName(filename: string): string {
  const name = path.basename(filename);
  return process.platform === "win32" ? name.toLowerCase() : name;
}

export interface TaskMethodRun {
  workspaceKey: string;
  task: CompanionTaskKind;
  prompt: string;
  observe: (result: ToolCallResult, round: number) => void;
  discard: () => void;
  observations: () => Observation[];
}

/** A registered read-only tool is the default boundary. Only the two verified
 * methods can inspect already completed, non-sensitive mutation receipts. */
export function allowsTaskObservation(
  task: TaskMethodRun["task"] | undefined,
  tool: Pick<import("./tools/registry/tool-registry").ToolDefinition, "id" | "risk" | "sensitiveArgs" | "sensitiveOutput" | "effectKind">,
  effect: import("./harness/types").SideEffectKind,
): boolean {
  if (tool.sensitiveArgs || tool.sensitiveOutput) return false;
  if (effect === "read_only" && tool.risk === "fs-read") return true;
  if (task !== "repair-verified" && task !== "artifact-verified") return false;
  if (tool.risk === "fs-write" && tool.effectKind === "mutation" && effect !== "read_only") {
    return (WRITE_TOOLS as readonly string[]).includes(tool.id);
  }
  return task === "repair-verified" && tool.id === "run_shell" && tool.risk === "shell";
}

/** 一轮只产出枚举证据。临时路径只用于核实后续读取是否来自同一结果。 */
export function createTaskMethodRun(
  task: CompanionTaskKind,
  userText: string,
  workspaceRoot: string,
  toolIds: ReadonlySet<string>,
  getLessons: (workspaceKey: string, task: CompanionTaskKind) => readonly CompanionTaskLesson[],
): TaskMethodRun | undefined {
  const root = canonicalPath(workspaceRoot);
  if (!root) return;
  const workspaceKey = hashWorkspaceRoot(root);
  if (task === "repair-verified" || task === "artifact-verified") return createVerifiedTaskRun(task, userText, root, workspaceKey, toolIds, getLessons);
  const available = task === "find-content"
    ? SEARCH_TOOLS.some(id => toolIds.has(id)) && READ_TOOLS.some(id => toolIds.has(id))
    : task === "survey-directory" ? LIST_TOOLS.some(id => toolIds.has(id)) : READ_TOOLS.some(id => toolIds.has(id));
  if (!available) return;
  const reference = requestedDocument(userText);
  const expectedName = reference && documentName(reference);
  const requestedPath = reference && /[\\/]/u.test(reference) ? reference : undefined;
  const identity = (filename: string) => {
    const resolved = path.resolve(root, filename);
    return canonicalPath(resolved) ?? (process.platform === "win32" ? resolved.toLowerCase() : resolved);
  };
  const expectedPath = requestedPath && identity(requestedPath);
  const matchesRequested = (filename: unknown): filename is string => typeof filename === "string"
    && (expectedPath ? identity(filename) === expectedPath : documentName(filename) === expectedName);
  let search: LocatedFiles | undefined;
  let listing: LocatedFiles | undefined;
  let usedLocator = false;
  let worked: CompanionTaskMethod | undefined;
  let missed: CompanionTaskMethod | undefined;
  let discarded = false;

  return {
    workspaceKey,
    task,
    prompt: taskPrompt(getLessons(workspaceKey, task), toolIds),
    discard: () => { discarded = true; },
    observations: () => discarded ? [] : [
      ...(worked ? [{ method: worked, outcome: "worked" } as const] : []),
      ...(missed && missed !== worked ? [{ method: missed, outcome: "missed" } as const] : []),
    ],
    observe: (result, round) => {
      if (discarded || result.deduplicated || result.toolExecuted === false) return;
      const { toolId: id, args, output, status } = result;
      if ((SEARCH_TOOLS as readonly string[]).includes(id)) {
        usedLocator = true;
        search = undefined;
        if (task !== "find-content" || status !== "succeeded") return;
        const data = jsonResult(output);
        if (!completeSearch(root, result, data)) return;
        const reported = Array.isArray(data.matches)
          ? data.matches.map(item => item?.path)
          : Array.isArray(data.matchedPaths) ? data.matchedPaths
          : Array.isArray(data.filenames) ? data.filenames : [];
        const files = new Set(reported.flatMap(item => workspacePath(root, item) ?? []));
        search = { round, files };
        if (data.totalMatches === 0 || data.numMatches === 0) {
          missed = "search-then-read";
        }
        return;
      }
      if ((LIST_TOOLS as readonly string[]).includes(id)) {
        usedLocator = true;
        listing = undefined;
        if (task === "find-content" || status !== "succeeded") return;
        const directory = workspacePath(root, args.path ?? ".");
        if (!directory) return;
        const data = id === "Glob" ? jsonResult(output) : undefined;
        if (data && incompleteResult(data)) return;
        const count = data ? data.numFiles : /^dir: [^\r\n]+\r?\ncount: (\d+)/.exec(output)?.[1];
        if (count === undefined) return;
        const files = new Set((Array.isArray(data?.filenames) ? data.filenames : [])
          .flatMap(item => workspacePath(root, item) ?? []));
        listing = { round, files, ...(id === "list_dir" ? { directory } : {}) };
        if (task === "survey-directory" && Number(count) > 0
          && (id === "list_dir" || args.pattern === "*" || args.pattern === "**/*")) {
          worked = "list-directory";
        }
        return;
      }
      if (!(READ_TOOLS as readonly string[]).includes(id)) {
        // 其它执行步骤使这一轮无法归因到只读方法。
        discarded = true;
        return;
      }
      const requested = id === "Read" ? args.file_path : args.path;
      const correctName = matchesRequested(requested);
      if (status !== "succeeded") {
        if (task === "read-document" && correctName && !usedLocator && result.errorCode === "FILE_NOT_FOUND") {
          missed = "read-direct";
        }
        return;
      }
      const data = id === "read_file" ? jsonResult(output) : undefined;
      if (data && incompleteResult(data)) return;
      const readableText = data ? data.content : output;
      if (typeof readableText !== "string" || !/^[^\S\r\n]*\d+ \|[^\S\r\n]+\S/m.test(readableText)) return;
      const filename = workspacePath(root, data?.path ?? requested);
      if (!filename) return;
      const correctDocument = matchesRequested(filename);
      if (task === "find-content" && search && round > search.round && search.files.has(filename)) worked = "search-then-read";
      if ((task === "survey-directory" || correctDocument) && listing && round > listing.round
        && (listing.files.has(filename) || listing.directory === path.dirname(filename))) worked = "list-then-read";
      if (task === "read-document" && correctDocument && !usedLocator) worked = "read-direct";
    },
  };
}

function fileDigest(filename: string): string | undefined {
  try {
    const stat = statSync(filename);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
    return createHash("sha256").update(readFileSync(filename)).digest("hex");
  } catch { return; }
}

function taskEnvironment(root: string): string {
  const files = ["package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "tsconfig.json", "vitest.config.ts", "vitest.config.mts", "pyproject.toml", "pytest.ini", "requirements.txt"];
  return createHash("sha256").update(JSON.stringify(files.map(name => [name, fileDigest(path.join(root, name)) ?? null]))).digest("hex");
}

type TestEvidence = { validator: "vitest" | "pytest"; command: string; fingerprint: string; passed: number; failed: number; targets: string[] };

/** Only direct known runners with named, unchanged tests provide repair evidence. */
function testEvidence(root: string, result: ToolCallResult): TestEvidence | undefined {
  const data = jsonResult(result.output);
  if (result.toolId !== "run_shell" || typeof result.args.command !== "string"
    || data.timedOut === true || data.captureTruncated === true || incompleteResult(data)
    || !Number.isInteger(data.exitCode) || (data.exitCode as number) < 0) return;
  const command = result.args.command.trim();
  if (/[;&|<>`$\r\n]/u.test(command) || (data.command !== undefined && data.command !== command)) return;
  if (canonicalPath(String(data.cwd ?? result.args.cwd ?? root)) !== root) return;
  const tokens = [...command.matchAll(/"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"']+)/gu)].map(match => match[1] ?? match[2] ?? match[3]);
  const node = /^(?:node|node\.exe)$/iu.test(path.basename(tokens[0] ?? ""));
  const python = /^(?:python(?:3)?|python(?:3)?\.exe)$/iu.test(path.basename(tokens[0] ?? ""));
  const validator = node && /(?:^|[\\/])node_modules[\\/]vitest[\\/]vitest\.mjs$/iu.test(tokens[1] ?? "") && tokens[2] === "run" ? "vitest"
    : (python && tokens[1] === "-m" && tokens[2] === "pytest") || /^(?:pytest|pytest\.exe)$/iu.test(path.basename(tokens[0] ?? "")) ? "pytest" : undefined;
  if (!validator) return;
  const targetNames = tokens.filter(token => validator === "vitest" ? /\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(token) : /(?:^|[\\/])(?:test_[^\\/]+|[^\\/]+_test)\.py$/iu.test(token));
  const targets = targetNames.flatMap(name => workspacePath(root, name) ?? []);
  if (!targets.length || targets.length !== targetNames.length) return;
  const hashes = targets.map(fileDigest);
  if (hashes.some(digest => !digest)) return;
  const output = `${typeof data.stdout === "string" ? data.stdout : ""}\n${typeof data.stderr === "string" ? data.stderr : ""}`.replace(/\x1b\[[0-9;]*m/gu, "");
  const summary = validator === "vitest" ? [...output.matchAll(/(?:^|\n)\s*Tests\s+([^\r\n]+)/gu)].at(-1)?.[1]
    : output.split(/[\r\n]/u).reverse().find(line => /\b\d+ (?:passed|failed)\b/u.test(line) && /(?:=|in \d)/u.test(line));
  if (!summary || /\b(?:skipped|todo|deselected|xfailed|xpassed|errors?)\b/iu.test(summary)) return;
  const passed = Number(/\b(\d+) passed\b/u.exec(summary)?.[1] ?? 0);
  const failed = Number(/\b(\d+) failed\b/u.exec(summary)?.[1] ?? 0);
  if (!passed && !failed || data.exitCode === 0 && (failed > 0 || passed === 0) || data.exitCode !== 0 && failed === 0) return;
  if (data.exitCode === 0 && result.status !== "succeeded") return;
  return { validator, command, targets, passed, failed, fingerprint: createHash("sha256").update(JSON.stringify(targets.map((file, index) => [file, hashes[index]]))).digest("hex") };
}

function changedFiles(root: string, result: ToolCallResult): string[] | undefined {
  if (!(WRITE_TOOLS as readonly string[]).includes(result.toolId) || result.status !== "succeeded") return;
  const data = jsonResult(result.output);
  if (data.success !== true || incompleteResult(data)) return;
  const raw = Array.isArray(data.changes) && data.changes.length
    ? data.changes.map(change => change?.file)
    : [result.args.file_path ?? result.args.path];
  const files = raw.flatMap(value => workspacePath(root, value) ?? []);
  return files.length > 0 && files.length === raw.length && files.every(file => fileDigest(file)) ? files : undefined;
}

function jsonTarget(text: string, root: string): string | undefined {
  const quoted = /["“「'\x60]([^"”」'\x60\r\n]+\.json)["”」'\x60]/iu.exec(text);
  if (quoted && /\.json\b/iu.test(text.slice(0, quoted.index) + text.slice(quoted.index + quoted[0].length))) return;
  const withoutPrefix = text.replace(/^(?:(?:请|帮我|麻烦你)\s*)*(?:生成|创建|写入|导出)(?:一个|一份)?\s*/u, "");
  const matches = quoted ? [quoted[1]] : withoutPrefix.match(/(?:[a-z]:[\\/])?(?:[\p{L}\p{N}_.-]+[\\/])*[\p{L}\p{N}_.-]+\.json\b/giu);
  if (!matches || matches.length !== 1) return;
  const resolved = path.resolve(root, matches[0]);
  const parent = canonicalPath(path.dirname(resolved));
  if (!parent || !workspacePath(root, parent)) return;
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function createVerifiedTaskRun(
  task: "repair-verified" | "artifact-verified", userText: string, root: string, workspaceKey: string,
  tools: ReadonlySet<string>, getLessons: (key: string, task: CompanionTaskKind) => readonly CompanionTaskLesson[],
): TaskMethodRun | undefined {
  if (!WRITE_TOOLS.some(id => tools.has(id)) || (task === "repair-verified" ? !tools.has("run_shell") : !READ_TOOLS.some(id => tools.has(id)))) return;
  const target = task === "artifact-verified" ? jsonTarget(userText, root) : undefined;
  if (task === "artifact-verified" && !target) return;
  const environment = taskEnvironment(root);
  const originalTarget = target && fileDigest(target);
  let baseline: (TestEvidence & { round: number }) | undefined;
  let writes = new Map<string, { digest: string; round: number }>();
  let observation: Observation | undefined;
  let discarded = false;
  const method = task === "repair-verified" ? "reproduce-edit-test" : "write-validate";
  return {
    workspaceKey, task, prompt: taskPrompt(getLessons(workspaceKey, task), tools, environment),
    discard: () => { discarded = true; },
    observations: () => discarded || !observation || taskEnvironment(root) !== environment
      || [...writes].some(([file, written]) => fileDigest(file) !== written.digest)
      || (baseline && createHash("sha256").update(JSON.stringify(baseline.targets.map(file => [file, fileDigest(file)]))).digest("hex") !== baseline.fingerprint) ? [] : [observation],
    observe: (result, round) => {
      if (discarded || result.deduplicated || result.toolExecuted === false) return;
      if (taskEnvironment(root) !== environment) { discarded = true; return; }
      if ((WRITE_TOOLS as readonly string[]).includes(result.toolId)) {
        observation = undefined;
        const files = changedFiles(root, result);
        if (!files) { discarded = true; return; }
        if (baseline && files.some(file => baseline!.targets.includes(file))) { discarded = true; return; }
        if (task === "artifact-verified" && files.some(file => file !== target)) { discarded = true; return; }
        for (const file of files) writes.set(file, { digest: fileDigest(file)!, round });
        return;
      }
      if (task === "repair-verified" && result.toolId === "run_shell") {
        const test = testEvidence(root, result);
        observation = undefined;
        if (!test) { if (baseline) discarded = true; return; }
        if (!baseline) {
          if (test.failed > 0) { baseline = { ...test, round }; writes = new Map(); }
          return;
        }
        if (test.command !== baseline.command || test.fingerprint !== baseline.fingerprint || test.validator !== baseline.validator
          || test.passed + test.failed !== baseline.passed + baseline.failed || !writes.size
          || [...writes.values()].some(write => write.round <= baseline!.round || write.round >= round)) return;
        const extension = [...writes.keys()].map(file => path.extname(file).toLowerCase());
        if (new Set(extension).size !== 1 || !/^\.[a-z0-9]{1,8}$/u.test(extension[0])) return;
        observation = { method, outcome: test.failed ? "missed" : "worked",
          conditions: { validator: test.validator, environment, targetExtension: extension[0] },
          evidence: { passed: test.passed, failed: test.failed, verifiedFiles: test.targets.length } };
        return;
      }
      if ((READ_TOOLS as readonly string[]).includes(result.toolId)) {
        if (task !== "artifact-verified" || result.status !== "succeeded" || !target || !writes.has(target) || writes.get(target)!.round >= round) return;
        const data = result.toolId === "read_file" ? jsonResult(result.output) : undefined;
        if (data && incompleteResult(data)) return;
        const file = workspacePath(root, data?.path ?? result.args.file_path ?? result.args.path);
        if (file !== target || !fileDigest(target) || fileDigest(target) === originalTarget) return;
        let valid = false;
        try { const parsed: unknown = JSON.parse(readFileSync(target, "utf8")); valid = parsed !== null && typeof parsed === "object"; } catch { /* Invalid output is negative evidence. */ }
        observation = { method, outcome: valid ? "worked" : "missed",
          conditions: { validator: "json-parse", environment, targetExtension: ".json" },
          evidence: { passed: valid ? 1 : 0, failed: valid ? 0 : 1, verifiedFiles: 1 } };
        return;
      }
      if (!(SEARCH_TOOLS as readonly string[]).includes(result.toolId) && !(LIST_TOOLS as readonly string[]).includes(result.toolId)) discarded = true;
    },
  };
}
