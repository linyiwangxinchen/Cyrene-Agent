import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { obsidianWorkspace } from "../obsidian/obsidian-workspace-service";
import * as progress from "./learn-progress-service";
import { runLearnPostTurnHook, type LearnPostTurnDeps } from "./learn-post-turn";

const mocks = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock("./learn-progress-extractor", () => ({ extractProgress: mocks.extract }));

it("keeps delayed progress writes in the source vault after the global binding changes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-learn-progress-"));
  const a = path.join(root, "A"), b = path.join(root, "B");
  const save = vi.spyOn(progress, "saveProgress");
  await fs.mkdir(a); await fs.mkdir(b);
  let release!: () => void;
  let entered!: () => void;
  const extracting = new Promise<void>(resolve => { entered = resolve; });
  mocks.extract.mockImplementation(async () => {
    entered();
    await new Promise<void>(resolve => { release = resolve; });
    return { hasMeaningfulChange: true, topic: "SOURCE_A", masteryDelta: 10 };
  });
  try {
    obsidianWorkspace.configure({ enabled: true, vaultPath: b });
    await progress.ensureProgressFile();
    const beforeB = await fs.readFile(path.join(b, "learn/progress.md"), "utf8");
    obsidianWorkspace.configure({ enabled: true, vaultPath: a });
    await runLearnPostTurnHook({ workspaceRoot: a, assistantMessage: "lesson".repeat(20) } as LearnPostTurnDeps);
    await extracting;
    obsidianWorkspace.configure({ enabled: true, vaultPath: b });
    release();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect(save.mock.results[0].value).resolves.toBe(true);
    expect(await fs.readFile(path.join(a, "learn/progress.md"), "utf8")).toContain("SOURCE_A");
    expect(await fs.readFile(path.join(b, "learn/progress.md"), "utf8")).toBe(beforeB);
  } finally {
    release?.();
    save.mockRestore();
    obsidianWorkspace.configure({ enabled: false, vaultPath: "" });
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("commits short graded turns once, even without an extractor",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"cyrene-quiz-progress-"));
 try{
   obsidianWorkspace.configure({enabled:true,vaultPath:root});
   mocks.extract.mockResolvedValue(null);
   const deps={workspaceRoot:root,runId:"trial-1",assistantMessage:"答案是乙。",quizEvidence:[
     {learningObjective:"全反射",questionId:"q",userAnswer:0,correctAnswer:1,grading:"incorrect"},
     {learningObjective:"解释折射",questionId:"p",userAnswer:"私密回答",grading:"pending_model"},
   ]} as unknown as LearnPostTurnDeps;
   await Promise.all([runLearnPostTurnHook(deps),runLearnPostTurnHook(deps)]);
   const saved=await progress.loadProgress();
   expect(saved.topics["全反射"]?.unresolvedQuestions).toHaveLength(1);
   expect(saved.topics["解释折射"]?.unresolvedQuestions[0]).toContain("待讲评");
   expect(await fs.readFile(path.join(root,"learn/progress.md"),"utf8")).not.toContain("私密回答");
 }finally{obsidianWorkspace.configure({enabled:false,vaultPath:""});await fs.rm(root,{recursive:true,force:true});}
});
it("revisits mastery after an observed regression without mutating the prior snapshot",()=>{
 const before={schemaVersion:1 as const,updatedAt:"today",topics:{光学:{status:"mastered" as const,mastery:95,unresolvedQuestions:[],lastStudiedAt:"today"}}};
 const after=progress.applyUpdate(before,{topic:"光学",hasMeaningfulChange:true,masteryDelta:-60,unresolvedQuestionsAdded:["答错"]});
 expect(after.topics.光学.status).toBe("reviewing");
 expect(before.topics.光学.mastery).toBe(95);
});
