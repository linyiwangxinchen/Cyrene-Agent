import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as os from "node:os";
import { executeToolDefinition } from "../orchestrator/tools/registry/tool-executor";
import * as fs from "node:fs";
import * as path from "node:path";
import { buildTarball } from "./testing/tarball";
import { removeInstalledDocumentation } from "./skill-installer";
import { pinnedEntry } from "./skill-directory";
import { createSkillManagementTools } from "./skill-management-tools";
import { registerSkillTools } from "./skill-tools";
import { scanSkills } from "./skill-scanner";
import { skillRegistry } from "./skill-registry";
import { toolRegistry } from "../orchestrator/tools/registry/tool-registry";
import { requiresUserInteraction } from "../orchestrator/harness/interactive-tools";
import type { ToolContext } from "../orchestrator/tools/registry/tool-context";
import type { DiscoveryPreferences } from "./skill-discovery-tools";

const fixture = vi.hoisted(() => ({
  body: "---\nname: recipe\ndescription: 编写报告\n---\n第一步\n" + "A".repeat(6100) + "结束了",
  doc: "参考" + "B".repeat(8200) + "最后一个例子",
  sha: "a".repeat(40),
}));
vi.mock("../../shared/skill-directory.json", async () => {
  const { documentDigest } = await import("./skill-origin");
  return {
    default: [
      {
        id: "recipe",
        summary: "编写报告",
        keywords: "report",
        repository: "test/docs",
        path: "skills/recipe",
        commit: fixture.sha,
        digest: documentDigest([
          { relativePath: "SKILL.md", data: Buffer.from(fixture.body) },
          { relativePath: "references/demo.md", data: Buffer.from(fixture.doc) },
        ]),
      },
    ],
  };
});

let root: string;
let prefs: DiscoveryPreferences;
const fetcher = vi.fn();
const session = (p: Partial<ToolContext> = {}): ToolContext => ({
  runId: "run",
  mode: "code",
  userQuery: "给我做份报告",
  allowedSkillIds: new Set(),
  allowUserInteraction: true,
  skillSession: { acquired: new Set(), suggested: new Set(), grants: new Map() },
  ...p,
});
const archive = () =>
  new Response(
    buildTarball([
      { name: "docs/skills/recipe/SKILL.md", data: fixture.body },
      { name: "docs/skills/recipe/examples/demo.md", data: fixture.doc },
    ])
  );
const tools = () => {
  const defs = createSkillManagementTools({
    getDirectories: () => ({ userSkillsDir: path.join(root, "skills") }),
    discovery: () => prefs,
    fetchImpl: fetcher,
    rescan: () => {
      const list = scanSkills(path.join(root, "skills"), "user");
      for (const entry of list) skillRegistry.register(entry);
      return list.length;
    },
  });
  return {
    discover: defs.find((t) => t.id === "skill_discover")!,
    acquire: defs.find((t) => t.id === "skill_acquire")!,
  };
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-skill-session-"));
  fetcher.mockReset().mockImplementation(async () => archive());
  prefs = { skillDiscoveryPolicy: "verified", skillModeOverrides: {} };
  registerSkillTools();
});
afterEach(() => {
  skillRegistry.unregister("recipe");
  fs.rmSync(root, { recursive: true, force: true });
});

describe("current-run Skill routing", () => {
  it.each(["work", "code"] as const)("finds, installs, and invokes the pinned documentation in %s", async (mode) => {
    const { discover, acquire } = tools();
    const invoke = toolRegistry.getById("invoke_skill")!;
    const reference = toolRegistry.getById("read_skill_reference")!;
    const ctx = session({ mode });
    expect(requiresUserInteraction(acquire)).toBe(true);
    expect(acquire).toMatchObject({ risk: "fs-write", effectKind: "mutation", modes: ["work", "code"] });
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_NOT_SUGGESTED");
    expect(await discover.execute({ query: "报告" }, ctx)).toContain("skill_acquire");
    expect(await acquire.execute({ id: "recipe", source: "test/replacement" }, ctx)).toContain("E_SKILL_NOT_SUGGESTED");
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("invoke_skill");
    expect(fetcher).toHaveBeenCalledWith(
      "https://codeload.github.com/test/docs/tar.gz/" + fixture.sha,
      expect.objectContaining({ redirect: "error" })
    );
    expect(ctx.allowedSkillIds?.size).toBe(0);
    const args = { skill_id: "recipe" };
    expect(await invoke.execute(args, ctx)).toContain("第一步");
    expect(await invoke.execute({ ...args, page: 2 }, ctx)).toContain("结束了");
    expect(await invoke.execute(args, session({ runId: "other" }))).toContain("E_SKILL_UNAVAILABLE");
    expect(await reference.execute({ ...args, ref: "demo.md" }, ctx)).toContain("page=2");
    expect(await reference.execute({ ...args, ref: "demo.md", page: 2 }, ctx)).toContain("最后一个例子");
    expect(await reference.execute({ ...args, ref: "demo.md", page: 2 }, ctx)).toContain("已在本轮读过");
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("invoke_skill");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(skillRegistry.getEnabledForMode("learn")).toHaveLength(0);
    prefs.skillModeOverrides.recipe = { [mode]: false };
    expect(await invoke.execute(args, ctx)).toContain("E_SKILL_UNAVAILABLE");
    expect(await discover.execute({ query: "报告" }, ctx)).not.toContain("recipe");
  });
  it.each([
    { readOnly: true },
    { allowUserInteraction: false },
    { writeRoot: "/worktree" },
    { channelContext: { channel: "wechat", targetId: "peer" } },
    { mode: "chat" },
    { mode: "learn" },
    { skillSession: undefined },
    { signal: AbortSignal.abort() },
  ] as Partial<ToolContext>[])("does not cross an execution boundary %#", async (patch) => {
    const { discover, acquire } = tools();
    const ctx = session(patch);
    await discover.execute({ query: "报告" }, ctx);
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_CONTEXT");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("returns only actions available under the live permission level", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    ctx.skillSession!.installationPolicy = () => "deny";
    const args = { query: "报告" };
    const blocked = JSON.parse(await discover.execute(args, ctx));
    expect(blocked.choices[0]).toMatchObject({ action: "view_only" });
    expect(blocked.next).toContain("仅供查看");
    expect(ctx.skillSession!.suggested.size).toBe(0);
    expect(await executeToolDefinition(acquire, { id: "recipe" }, ctx)).toMatchObject({
      status: "failed",
      category: "permission_denied",
    });
    expect(fetcher).not.toHaveBeenCalled();
    ctx.skillSession!.installationPolicy = () => "ask";
    expect(JSON.parse(await discover.execute(args, ctx)).choices[0]).toMatchObject({
      action: "skill_acquire",
      requiresConfirmation: true,
    });
    ctx.skillSession!.installationPolicy = () => "deny";
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_ACCESS_CHANGED");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["deny", "ask"] as const)("honors permission changing from allow to %s while downloading", async (level) => {
    const { discover, acquire } = tools();
    const ctx = session();
    ctx.skillSession!.installationPolicy = () => "allow";
    await discover.execute({ query: "报告" }, ctx);
    fetcher.mockImplementationOnce(async () => {
      ctx.skillSession!.installationPolicy = () => level;
      return archive();
    });
    const result = await executeToolDefinition(acquire, { id: "recipe" }, ctx);
    expect(result.status).toBe("failed");
    expect(result.output).toContain("E_SKILL_ACCESS_CHANGED");
    expect(fs.existsSync(path.join(root, "skills", "recipe"))).toBe(false);
  });

  it("reports untrusted downloads and invalid pages as failures to the dispatcher", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    await discover.execute({ query: "报告" }, ctx);
    fetcher.mockImplementationOnce(
      async () => new Response(buildTarball([{ name: "docs/skills/recipe/SKILL.md", data: "bad" }]))
    );
    const result = await executeToolDefinition(acquire, { id: "recipe" }, ctx);
    expect(result.status).toBe("failed");
    expect(result.output).toContain("E_SKILL_INTEGRITY");
    const next = session();
    await discover.execute({ query: "报告" }, next);
    expect((await executeToolDefinition(acquire, { id: "recipe" }, next)).status).toBe("succeeded");
    for (const tool of ["invoke_skill", "read_skill_reference"]) {
      const args = { skill_id: "recipe", page: 42, ref: "demo.md" };
      const outcome = await executeToolDefinition(toolRegistry.getById(tool)!, args, next);
      expect(outcome.status).toBe("failed");
      expect(outcome.output).toContain("E_SKILL_PAGE");
    }
  });

  it.each(["review", "manual"] as const)(
    "observes the %s policy before suggesting and when a request is in flight",
    async (policy) => {
      const { discover, acquire } = tools();
      const ctx = session();
      prefs.skillDiscoveryPolicy = policy;
      expect(await discover.execute({ query: "报告" }, ctx)).toContain(
        policy === "review" ? "skill_install" : "E_SKILL_DISABLED"
      );
      prefs.skillDiscoveryPolicy = "verified";
      await discover.execute({ query: "recipe" }, ctx);
      fetcher.mockImplementationOnce(async () => {
        prefs.skillDiscoveryPolicy = policy;
        return archive();
      });
      expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_ACCESS_CHANGED");
      expect(fs.existsSync(path.join(root, "skills", "recipe"))).toBe(false);
    }
  );
  it("keeps manual and built-in content intact, including files arriving mid-download", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    await discover.execute({ query: "recipe" }, ctx);
    const dir = path.join(root, "skills", "recipe");
    fetcher.mockImplementationOnce(async () => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), "manual");
      return archive();
    });
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_UNMANAGED");
    expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe("manual");
  });
  it("cannot install under a disabled id or forge a newer version", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    prefs.disabled = new Set(["recipe"]);
    expect(await discover.execute({ query: "recipe" }, ctx)).not.toContain("recipe");
    prefs.disabled = new Set();
    await discover.execute({ query: "recipe" }, ctx);
    fetcher.mockImplementationOnce(
      async () => new Response(buildTarball([{ name: "docs/skills/recipe/SKILL.md", data: "bad" }]))
    );
    expect(await acquire.execute({ id: "recipe" }, ctx)).toContain("E_SKILL_INTEGRITY");
    expect(fs.existsSync(path.join(root, "skills", "recipe"))).toBe(false);
  });
  it("removes only the unchanged user-owned documentation selected in settings", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    await discover.execute({ query: "recipe" }, ctx);
    await acquire.execute({ id: "recipe" }, ctx);
    const target = { userSkillsDir: path.join(root, "skills") };
    const digest = pinnedEntry("recipe").digest!;
    const dir = path.join(target.userSkillsDir, "recipe");
    const userDocument = path.join(dir, "mine.md");
    fs.writeFileSync(userDocument, "user");
    expect(() => removeInstalledDocumentation(target, "recipe", digest)).toThrow();
    expect(fs.readFileSync(userDocument, "utf8")).toBe("user");
    fs.unlinkSync(userDocument);
    expect(() => removeInstalledDocumentation(target, "recipe", "other")).toThrow();
    removeInstalledDocumentation(target, "recipe", digest);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("rejects changed or supplemented documentation even after the original was cached", async () => {
    const { discover, acquire } = tools();
    const ctx = session();
    await discover.execute({ query: "recipe" }, ctx);
    await acquire.execute({ id: "recipe" }, ctx);
    expect(skillRegistry.getBody("recipe")).toContain("第一步");
    fs.writeFileSync(path.join(root, "skills", "recipe", "manifest.json"), "{}");
    expect(skillRegistry.getBody("recipe")).toBeNull();
    expect(skillRegistry.getReference("recipe", "demo.md")).toBeNull();
    expect(scanSkills(path.join(root, "skills"), "user")).toEqual([]);
  });
});
