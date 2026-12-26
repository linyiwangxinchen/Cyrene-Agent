import { createHash } from "node:crypto";
import path from "node:path";
import type { WorkCheck, WorkCheckKind, WorkProgress } from "../../../shared/work-progress";
import { CheckHistory } from "./check-history";
import { checkKinds } from "../../../shared/work-progress";
import type { ToolCallResult } from "../types";
import type { SideEffectKind, ToolCallOutcome } from "./types";
import { verificationCommandHash, workEvidenceFingerprint, type WorkEvidence } from "./work-state-machine";

type Data = Record<string, unknown>;
const WRITERS = new Set([
  "Write",
  "Edit",
  "write_file",
  "apply_patch",
  "multi_edit",
  "write_word",
  "write_pdf",
  "write_excel",
]);
const READERS = new Set(["Read", "read_file", "read_word", "read_pdf", "read_excel"]);
const MAX_TRACKED_FILES = 200;

/** The receipt is ephemeral. Never cache the call, output, arguments, or raw file names. */
export interface WorkReceipt {
  name: string;
  runId?: string;
  toolCallId?: string;
  delegatedWrite?: boolean;
  outcome: ToolCallOutcome;
  effect: SideEffectKind;
  category?: ToolCallResult["category"];
  sensitive?: boolean;
  result?: ToolCallResult;
}
export interface WorkStep {
  evidence?: WorkEvidence;
  invalidatesChecks: boolean;
  failed: boolean;
  blocked: boolean;
  mutated: boolean;
  checked?: WorkCheck;
  waiting: boolean;
  readBack: boolean;
  changed: boolean;
}

function parseObject(raw: string): Data {
  if (raw.length > 4 * 1024 * 1024 || !raw.trimStart().startsWith("{")) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

// Identify direct local checks only. A shell pipeline, --help, or test enumeration is
// not a test. This classifier never executes commands and is not used for authorization.
function shellCheck(command: string): WorkCheckKind | undefined {
  if (
    !command ||
    command.length > 2048 ||
    /[;&|<>`$\r\n]/u.test(command) ||
    /(?:^|\s)(?:-[hv]|--(?:version|help|watch|listTests|collect-only|passWithNoTests|dry-run|ignore-scripts|if-present))\b/iu.test(
      command
    )
  )
    return;
  const cmd = command.trim().replaceAll("\\", "/").replace(/\s+/gu, " ");
  const script = /^(?:npm|pnpm|yarn|bun) (?:run )?(test|typecheck|build|lint)(?: |$)/u.exec(cmd);
  if (script) return script[1] as WorkCheckKind;
  if (
    /^(?:node node_modules\/vitest\/vitest\.mjs run|(?:npx |pnpm exec )?vitest run|(?:python3? -m )?pytest|go test|cargo test|dotnet test)(?: |$)/u.test(
      cmd
    )
  )
    return "test";
  if (/^(?:node node_modules\/typescript\/bin\/tsc|(?:npx |pnpm exec )?tsc) (?:.* )?--noEmit(?: |$)/u.test(cmd))
    return "typecheck";
  if (/^(?:(?:npx |pnpm exec )?eslint|ruff check) (?!.*--fix)/u.test(cmd)) return "lint";
  return;
}

export function checkFromResult(raw: ToolCallResult, data: Data): WorkCheck | undefined {
  if (raw.toolExecuted === false || raw.deduplicated) return;
  const viaRunner = raw.toolId === "run_verification";
  let kind: WorkCheckKind | undefined;
  if (viaRunner) {
    kind = checkKinds.find((k) => k === raw.args.verificationType);
    if (kind && data.verificationType !== kind) return { kind, state: "incomplete" };
  } else if (raw.toolId === "run_shell" && typeof raw.args.command === "string") {
    if (raw.args.run_in_background || data.status === "running" || data.command !== raw.args.command) return;
    kind = shellCheck(raw.args.command);
  }
  if (!kind) return;
  if (
    data.timedOut === true ||
    !Number.isInteger(data.exitCode) ||
    (data.exitCode as number) < 0 ||
    raw.terminal === false
  )
    return { kind, state: "incomplete" };
  if (raw.status !== "succeeded" || data.exitCode !== 0 || data.passed === false || data.success === false)
    return { kind, state: "failed" };
  if (
    (viaRunner && data.passed !== true) ||
    data.captureTruncated === true ||
    data.truncated === true ||
    data.errorCode
  )
    return { kind, state: "incomplete" };
  if (
    kind === "test" &&
    /(?:no tests (?:collected|found)|no test files found|no tests ran|\b0 tests? passed\b)/iu.test(
      String(data.stdout ?? "") + "\n" + String(data.stderr ?? "")
    )
  )
    return { kind, state: "incomplete" };
  return { kind, state: "passed" };
}

function fileKey(root: string | undefined, value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > 4096 || value.includes("\0")) return;
  if (!path.isAbsolute(value) && !root) return;
  const absolute = path.resolve(root ?? "", value);
  return createHash("sha256")
    .update(process.platform === "win32" ? absolute.toLowerCase() : absolute)
    .digest("hex");
}

type ReceiptSummary = Pick<
  WorkProgress,
  "calls" | "skipped" | "failures" | "changed" | "readBack" | "checks" | "overflow"
>;

/** Reduction of committed facts only. Model plans, tool text and assistant claims
 * are never interpreted as receipts. A new edit invalidates earlier checks. */
export class WorkReceipts {
  private calls = 0;
  private skipped = 0;
  private failures = 0;
  private readonly files = new Map<string, boolean>();
  private overflow = false;
  private readonly checks = new CheckHistory();

  constructor(private readonly root?: string) {}


  observe({ name, outcome, result, effect, sensitive, runId, toolCallId, delegatedWrite }: WorkReceipt): WorkStep {
    this.calls++;
    const raw = !sensitive && result?.toolId === name ? result : undefined;
    const blocked = outcome === "not_executed" || result?.toolExecuted === false || result?.deduplicated === true;
    const reads = READERS.has(name);
    const writes = WRITERS.has(name);
    const shell = name === "run_shell" || name === "run_verification";
    const data = raw && (reads || writes || shell) && name !== "Read" ? parseObject(raw.output) : {};
    const waiting = !!raw && name === "run_shell" && data.status === "running" && typeof data.jobId === "string";
    const checked = raw && !blocked && outcome !== "unknown" ? checkFromResult(raw, data) : undefined;
    const failed =
      outcome === "failure" ||
      (shell &&
        (data.timedOut === true ||
          (typeof data.exitCode === "number" && data.exitCode !== 0) ||
          data.passed === false));
    const mutated = !blocked && effect !== "read_only" && (outcome === "unknown" || outcome === "success") && !checked;
    const invalidatesChecks = mutated && (writes || name === "run_shell" || !!delegatedWrite || outcome === "unknown");
    const step: WorkStep = { failed, blocked, mutated, checked, waiting, invalidatesChecks, changed: false, readBack: false };
    if (blocked) this.skipped++;
    else if (failed) this.failures++;

    const cwd = data.actualCwd ?? data.cwd;
    // Keep distinct checks apart even when an older tool omitted the resolved directory.
    // Missing cwd must never satisfy a required step with an explicit directory.
    const commandHash = checked && typeof data.command === "string" && data.command
      ? typeof cwd === "string" && cwd ? verificationCommandHash(data.command, cwd)
        : workEvidenceFingerprint("unknown-cwd\0" + data.command)
      : undefined;
    if (runId && toolCallId) {
      const kind = checked || name === "run_verification" ? "verification"
        : writes ? "file_change" : shell ? "command" : reads ? "readback" : "preflight";
      const status = blocked || waiting ? "incomplete" : outcome === "unknown" ? "unknown"
        : failed ? "failed" : checked?.state ?? (kind === "verification" ? "incomplete" : "passed");
      const evidenceId = `${runId}:${toolCallId}`;
      step.evidence = {
        evidenceId, runId, kind, status, sourceToolCallId: toolCallId, occurredAt: Date.now(),
        summary: `${name} ${status}`, criterionIds: [],
        // 证据只关联这一次调用，不能复用重试检测中含参数的指纹。
        fingerprint: workEvidenceFingerprint(evidenceId),
        ...(checked ? { details: { verificationType: checked.kind, commandHash,
          ...(checked.kind==="test" && typeof data.command==="string" && typeof cwd==="string" && cwd &&
            (!this.root || path.resolve(cwd)===path.resolve(this.root)) && fullTestCommand(data.command)?{fullSuite:true}:{}) } } : {}),
      };
    }

    if (blocked) return step;
    if (checked) this.checks.record(checked.kind, checked.state, commandHash);
    if (invalidatesChecks) this.checks.invalidate();
    if (!raw || outcome !== "success" || raw.status !== "succeeded" || data.success === false) return step;
    if (writes && effect !== "read_only") {
      const changed =
        Array.isArray(data.changes) && data.changes.length
          ? data.changes.map((item) => item?.file)
          : [data.path ?? data.filePath ?? data.outputPath ?? raw.args.file_path ?? raw.args.path];
      for (const file of changed) {
        const id = fileKey(this.root, file);
        if (!id) continue;
        if (this.files.size >= MAX_TRACKED_FILES && !this.files.has(id)) {
          this.overflow = true;
          continue;
        }
        this.files.set(id, false);
        step.changed = true;
      }
    } else if (reads && effect === "read_only" && raw.output.trim()) {
      const id = fileKey(this.root, data.path ?? raw.args.file_path ?? raw.args.path);
      if (id && this.files.has(id) && !this.files.get(id)) {
        this.files.set(id, true);
        step.readBack = true;
      }
    }
    return step;
  }

  summary(): ReceiptSummary {
    return {
      calls: this.calls,
      failures: this.failures,
      skipped: this.skipped,
      changed: this.files.size,
      readBack: Array.from(this.files.values()).filter(Boolean).length,
      overflow: this.overflow,
      checks: this.checks.entries().map(({ kind, state }) => ({ kind, state: state === "unknown" ? "incomplete" : state })),
    };
  }
}

// Conservative, unfiltered invocations only. Filters, file lists and unknown wrappers are not proof of a full run.
export function fullTestCommand(command:string){
  return /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node node_modules\/vitest\/vitest\.mjs run|(?:npx |pnpm exec )?vitest run|(?:python3? -m )?pytest|go test \.\/\.\.\.|cargo test(?: --workspace)?|dotnet test)$/u
    .test(command.trim().replaceAll("\\","/").replace(/\s+/gu," "));
}
