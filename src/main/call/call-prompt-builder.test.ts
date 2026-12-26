import { beforeEach, expect, it, vi } from "vitest";
import { buildCallSystemPrompt } from "./call-prompt-builder";
import { buildVectorMemoryContext, buildAlwaysOnContext } from "../orchestrator";
import { setMemoryMode } from "../memory/memory-mode";

vi.mock("../orchestrator",()=>({buildVectorMemoryContext:vi.fn(),buildAlwaysOnContext:vi.fn()}));
vi.mock("../persona/persona-spec",()=>({buildPersonaContractPrompt:()=>"身份"}));
vi.mock("../relationship/relationship-log",()=>({buildRelationshipContext:()=>"关系"}));
vi.mock("../chat-time-context",()=>({resolveChatContextTimezone:()=>"Asia/Shanghai"}));
vi.mock("../locale-context",()=>({getDateLocale:()=>"zh-CN"}));
vi.mock("../prompts/prompt-loader",()=>({loadPromptFile:()=>""}));
vi.mock("../settings-store",()=>({loadUserProfile:()=>({})}));

const user=(content:string)=>({role:"user" as const,content});
beforeEach(()=>{
  vi.clearAllMocks();
  setMemoryMode("vector");
  vi.mocked(buildAlwaysOnContext).mockResolvedValue("常驻");
  vi.mocked(buildVectorMemoryContext).mockResolvedValue("已核验");
});
it("用通话里的可见用户原话接续话题，共用 Chat 选择器和更正过滤",async()=>{
  const prompt=await buildCallSystemPrompt("后来呢",[user("不是青岛，是烟台。"),
    {role:"assistant",content:"她猜是威海"},user("后来呢")]);
  expect(buildVectorMemoryContext).toHaveBeenCalledWith("烟台",expect.objectContaining({rejectedTerms:["青岛"]}),"Asia/Shanghai");
  expect(prompt).toContain("已核验");
});
it("停止话题时不加载画像和旧事，读取中停用记忆会撤去本轮背景",async()=>{
  const prompt=await buildCallSystemPrompt("先不聊这个了",[user("小城"),user("先不聊这个了")]);
  expect(buildAlwaysOnContext).toHaveBeenCalledWith(expect.anything(),expect.anything(),false);
  expect(prompt).not.toContain("关系");
  expect(buildVectorMemoryContext).not.toHaveBeenCalled();
  vi.mocked(buildVectorMemoryContext).mockImplementationOnce(async()=>{setMemoryMode("off");return "旧记录";});
  const off=await buildCallSystemPrompt("还记得那次旅行吗",[]);
  expect(off).not.toContain("旧记录");
  expect(off).not.toContain("常驻");
  setMemoryMode("vector");
});
