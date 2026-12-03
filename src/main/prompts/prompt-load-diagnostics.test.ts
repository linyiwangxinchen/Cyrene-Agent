import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ root: "", packaged: true }));
vi.mock("electron", () => ({ app: {
  get isPackaged() { return runtime.packaged; },
  getAppPath: () => runtime.packaged ? path.join(runtime.root, "resources", "app.asar") : runtime.root,
  getPath: (name: string) => name === "exe" ? path.join(runtime.root, "Cyrene.exe") : path.join(runtime.root, "user-data"),
} }));

import { getPromptLoadDiagnostics, loadPromptFile, readPromptFileWithDiagnostics } from "./prompt-loader";
import { buildToneInjection, getToneLoadDiagnostics } from "../orchestrator/tone-injector";
import { DEFAULT_TONE_RULES, formatToneRules } from "../orchestrator/tone-rules-core";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const shipped = (name: string) => path.join(runtime.root, "prompts", name);
const overridden = (name: string) => path.join(runtime.root, "user-data", "prompts", name);
const diagnostic = (name: string) => getPromptLoadDiagnostics().find(item => item.filename === name)!;

beforeEach(() => {
  runtime.root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-prompt-diagnostics-"));
  runtime.packaged = true;
  fs.mkdirSync(path.dirname(shipped("soul.md")), { recursive: true });
  fs.mkdirSync(path.dirname(overridden("soul.md")), { recursive: true });
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(runtime.root, { recursive: true, force: true }); });

describe("effective prompt source diagnostics", () => {
  it("preserves user-first lookup, fingerprints actual bytes and refreshes on every read without writing either file", () => {
    const custom = "  私有覆盖正文 synthetic-private-marker♪\r\n";
    fs.writeFileSync(shipped("soul.md"), "shipped soul");
    fs.writeFileSync(overridden("soul.md"), custom);
    expect(loadPromptFile("soul.md")).toBe(custom.trim());
    expect(diagnostic("soul.md")).toMatchObject({ status: "loaded", source: "user-override", filePath: overridden("soul.md"),
      sourceDirectory: path.dirname(overridden("soul.md")), sha256: digest(custom), bytes: Buffer.byteLength(custom) });
    expect(JSON.stringify(getPromptLoadDiagnostics())).not.toContain("synthetic-private-marker");
    const detached = diagnostic("soul.md") as { status: string };
    detached.status = "corrupted-copy";
    expect(diagnostic("soul.md").status).toBe("loaded");
    const edited = "新的私有内容\n";
    fs.writeFileSync(overridden("soul.md"), edited);
    expect(loadPromptFile("soul.md")).toBe(edited.trim());
    expect(diagnostic("soul.md").sha256).toBe(digest(edited));
    expect(fs.readFileSync(shipped("soul.md"), "utf8")).toBe("shipped soul");
    fs.unlinkSync(overridden("soul.md"));
    expect(loadPromptFile("soul.md")).toBe("shipped soul");
    expect(diagnostic("soul.md").source).toBe("packaged");
    fs.unlinkSync(shipped("soul.md"));
    expect(loadPromptFile("soul.md")).toBe("");
    expect(diagnostic("soul.md")).toEqual({ filename: "soul.md", status: "missing", source: "unresolved", bytes: 0 });
  });

  it("does not silently skip an unreadable selected override to read the shipped content", () => {
    fs.writeFileSync(shipped("broken.md"), "must not replace override");
    fs.mkdirSync(overridden("broken.md")); // exists, but reading a directory fails on supported Windows/Linux hosts.
    expect(loadPromptFile("broken.md")).toBe("");
    expect(diagnostic("broken.md")).toMatchObject({ status: "read-error", source: "user-override", filePath: overridden("broken.md"), bytes: 0 });
    expect(diagnostic("broken.md").sha256).toBeUndefined();
    expect(JSON.stringify(diagnostic("broken.md"))).not.toMatch(/EISDIR|must not replace/);
  });

  it("identifies repository and explicitly configured headless sources without changing developer override policy", () => {
    runtime.packaged = false;
    fs.writeFileSync(shipped("chat.md"), "repository source");
    fs.writeFileSync(overridden("chat.md"), "user override");
    expect(loadPromptFile("chat.md")).toBe("repository source");
    expect(diagnostic("chat.md").source).toBe("repository");
    vi.stubEnv("CYRENE_HEADLESS", "1");
    const configured = path.join(runtime.root, "configured");
    fs.mkdirSync(configured);
    fs.writeFileSync(path.join(configured, "custom.md"), "configured source");
    vi.stubEnv("CYRENE_PROMPTS_DIR", configured);
    expect(loadPromptFile("custom.md")).toBe("configured source");
    expect(diagnostic("custom.md").source).toBe("configured");
    expect(loadPromptFile("chat.md")).toBe("user override");
    expect(diagnostic("chat.md").source).toBe("user-override");
  });

  it("bounds metadata and neither retains missing content nor reads again when diagnostics are requested", () => {
    for (let index = 0; index < 140; index++) readPromptFileWithDiagnostics(`absent-${index}.md`);
    expect(getPromptLoadDiagnostics()).toHaveLength(128);
    expect(diagnostic("absent-0.md")).toBeUndefined();
    fs.writeFileSync(shipped("absent-139.md"), "not loaded yet");
    expect(diagnostic("absent-139.md").status).toBe("missing");
    expect(loadPromptFile("absent-139.md")).toBe("not loaded yet");
    expect(diagnostic("absent-139.md").status).toBe("loaded");
  });

  it("records missing, empty, frontmatter-only and unreadable tone fallbacks separately from custom tone", () => {
    const expectedDefault = { status: "builtin-default", source: "builtin-default", sha256: digest(DEFAULT_TONE_RULES), bytes: Buffer.byteLength(DEFAULT_TONE_RULES) };
    expect(buildToneInjection()).toBe(formatToneRules());
    expect(getToneLoadDiagnostics()).toMatchObject({ ...expectedDefault, attemptedFile: { status: "missing" } });
    for (const empty of [" \n\t", "---\r\nname: custom\r\n---\r\n"]) {
      fs.writeFileSync(overridden("tone-rules.md"), empty);
      expect(buildToneInjection()).toBe(formatToneRules(empty));
      expect(getToneLoadDiagnostics()).toMatchObject({ ...expectedDefault, attemptedFile: { status: "loaded", source: "user-override", sha256: digest(empty) } });
    }
    const custom = "---\nname: custom\n---\n保留原句式♪\n---";
    fs.writeFileSync(overridden("tone-rules.md"), custom);
    expect(buildToneInjection()).toBe(formatToneRules(custom));
    expect(getToneLoadDiagnostics()).toMatchObject({ status: "loaded", source: "user-override", sha256: digest(custom) });
    expect(getToneLoadDiagnostics()?.attemptedFile).toBeUndefined();
    fs.unlinkSync(overridden("tone-rules.md"));
    fs.mkdirSync(overridden("tone-rules.md"));
    expect(buildToneInjection()).toBe(formatToneRules());
    expect(getToneLoadDiagnostics()).toMatchObject({ ...expectedDefault, attemptedFile: { status: "read-error", source: "user-override" } });
    const detached = getToneLoadDiagnostics()!;
    detached.attemptedFile!.source = "unresolved";
    expect(getToneLoadDiagnostics()?.attemptedFile?.source).toBe("user-override");
  });
});
