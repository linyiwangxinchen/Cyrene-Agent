import { describe, expect, it } from "vitest";
import { SKILL_DIRECTORY, pinnedEntry, verifiedDocumentation } from "./skill-directory";
import { publicCandidates, searchSkills } from "./skill-discovery";
import { documentDigest } from "./skill-origin";
import { documentPage } from "./skill-tools";
import { isValidSkillId } from "./skill-authoring";

describe("offline and online discovery", () => {
  const defaults = { installed: [], blocked: new Set<string>() };
  it("only selects pinned documents by exact, unambiguous id", () => {
    expect(new Set(SKILL_DIRECTORY.map((s) => s.id)).size).toBe(SKILL_DIRECTORY.length);
    for (const item of SKILL_DIRECTORY) {
      expect(isValidSkillId(item.id)).toBe(true);
      expect(item.commit).toMatch(/^[a-f0-9]{40}$/);
      if (item.digest) expect(pinnedEntry(item.id).digest).toMatch(/^[a-f0-9]{64}$/);
      else expect(() => pinnedEntry(item.id)).toThrow();
    }
    expect(() => pinnedEntry("frontend-design/../pdf")).toThrow();
  });
  it.each([
    ["制作一份演示文稿", "pptx"],
    ["Excel 表格", "xlsx"],
    ["写周报", "internal-comms"],
    ["Word 文档", "docx"],
    ["网页前端设计", "frontend-design"],
    ["React 性能优化", "vercel-react-best-practices"],
    ["CLI", "cli-creator"],
    ["根因排查", "systematic-debugging"],
    ["React Native", "vercel-react-native-skills"],
    ["PDF 排版", "pdf"],
    ["test driven development", "test-driven-development"],
  ])("finds %s without any requests", async (query, id) => {
    let calls = 0;
    const result = await searchSkills({
      ...defaults,
      query,
      fetchImpl: async () => {
        calls++;
        throw new Error();
      },
    });
    expect(calls).toBe(0);
    expect(result.candidates[0].id).toBe(id);
    expect(
      (await searchSkills({ ...defaults, query, blocked: new Set([id]) })).candidates.map((s) => s.id)
    ).not.toContain(id);
  });
  it("does not recommend a random or disabled skill on a miss", async () => {
    expect((await searchSkills({ ...defaults, query: "帮我查找一个 skill" })).candidates).toEqual([]);
    expect((await searchSkills({ ...defaults, query: "zqwxyz" })).candidates).toEqual([]);
  });
  it("reads a public tree without sending any task input and backs off if rate limited", async () => {
    const paths: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      paths.push(url);
      expect(init?.redirect).toBe("error");
      expect(init?.body).toBeUndefined();
      if (url.includes("microsoft/")) return new Response("", { status: 403 });
      return Response.json({ tree: [{ type: "blob", mode: "100644", path: "skills/tailwind-mobile/SKILL.md" }] });
    };
    const input = { ...defaults, online: true, query: "private-clue tailwind", fetchImpl };
    const result = await searchSkills(input);
    expect(result.unavailable).toBe(1);
    expect(result.candidates[0]).toMatchObject({
      id: "tailwind-mobile",
      source: "community",
      repository: "github/awesome-copilot",
    });
    expect(result.candidates[0].automatic).toBeFalsy();
    await searchSkills({ ...input, query: "other-clue" });
    expect(paths).toHaveLength(2);
    expect(paths.join(" ")).not.toMatch(/clue|tailwind/);
  });
  it("does not load prompt text, file links or hidden source paths from public indexes", () => {
    expect(
      publicCandidates("microsoft/skills", {
        tree: [
          { type: "blob", mode: "120000", path: "skills/ref/SKILL.md" },
          { type: "blob", mode: "100644", path: "skills/.hidden/test/SKILL.md" },
          { type: "blob", mode: "100644", path: "skills/a\nrun/SKILL.md" },
          { type: "blob", mode: "100644", path: "skills/../user/SKILL.md" },
          { type: "tree", mode: "100644", path: "skills/other/SKILL.md" },
        ],
      })
    ).toEqual([]);
  });
  it("verifies all documents and disallows scripts, changed or duplicate references", () => {
    const body = { relativePath: "SKILL.md", data: Buffer.from("instructions") };
    const ref = { relativePath: "rules/a.md", data: Buffer.from("A") };
    const files = [body, { ...ref, relativePath: "references/a.md" }];
    const digest = documentDigest(files);
    expect(verifiedDocumentation([body, ref], digest)).toEqual(files);
    expect(verifiedDocumentation([ref, body], digest)).toHaveLength(2);
    expect(() => verifiedDocumentation([body, ref, { ...ref, relativePath: "agent.py" }], digest)).toThrow();
    expect(() => verifiedDocumentation([{ ...body, data: Buffer.from("changed") }, ref], digest)).toThrow();
    expect(() => verifiedDocumentation([body, ref, files[1]], digest)).toThrow();
  });
  it("paginates without breaking surrogate pairs and limits page numbers", () => {
    const body = "xyz🎹abc";
    expect(documentPage(body, 4, 1)).toContain("xyz\n");
    expect(documentPage(body, 4, 1)).toContain("page=2");
    expect(documentPage(body, 4, 2)).toContain("🎹abc");
    expect(documentPage(body, 4, 3)).toContain("E_SKILL_PAGE");
    expect(documentPage(body, 4, 0)).toContain("E_SKILL_PAGE");
  });
});
