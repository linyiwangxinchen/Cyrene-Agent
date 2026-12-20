import { beforeEach, describe, expect, it, vi } from "vitest"
import { clearRecentMemoryInjections, wasRecentlyInjectedMemory } from "../memory/recent-injected-memory"

const ragMock = vi.hoisted(() => ({
  searchMemory: vi.fn(),
  searchMemoryEntries: vi.fn(),
  updateWorldbookActivation: vi.fn(),
  getPermanentWorldbookEntries: vi.fn(),
  getActiveWorldbookEntries: vi.fn(),
  getCascadeWorldbookEntries: vi.fn(),
  INJECTION_HEADER: "HEADER",
  INJECTION_PREAMBLE: "PREAMBLE",
}))

const memoryStoreMock = vi.hoisted(() => ({
  load: vi.fn(),
}))

const l2DmaeManagerMock = vi.hoisted(() => ({
  getActiveL2ForPrompt: vi.fn(),
}))

vi.mock("../rag", () => ragMock)
vi.mock("../memory/memory-store", () => ({ memoryStore: memoryStoreMock }))
vi.mock("../memory/memory-owner-recall", () => ({
  activeMemorySourceFacts: async (sources: { messageId:string }[]) => sources.map(({messageId}) => ({
    role:"user", at:Date.parse("2026-01-02T01:00:00Z"),
    text:messageId === "run" ? "我每周都去跑步，雷打不动" : "我用 React 做前端",
  })),
  selectOwnerL2Memories: async (state: { l2: unknown[] }) => state.l2,
  selectOwnerProfileFields: async () => new Set<string>(),
}))
vi.mock("../memory/l2-dmae-manager", () => ({ l2DmaeManager: l2DmaeManagerMock }))
vi.mock("./tools/registry/tool-registry", () => ({ toolRegistry: { getEnabledTools: vi.fn(() => []), getEnabledToolsForMode: vi.fn(() => []) } }))

describe("buildMemoryInjection", () => {
  beforeEach(() => {
    clearRecentMemoryInjections()
    ragMock.searchMemory.mockReset()
    ragMock.searchMemory.mockResolvedValue([])
    memoryStoreMock.load.mockReset()
    memoryStoreMock.load.mockResolvedValue({ l0: {}, l1: {}, l2: [] })
    l2DmaeManagerMock.getActiveL2ForPrompt.mockReset()
    l2DmaeManagerMock.getActiveL2ForPrompt.mockResolvedValue([])
  })

  it("records injected user memory l2 ids from DMAE active L2", async () => {
    memoryStoreMock.load.mockResolvedValue({ l2: [
      { id: "l2_run", sourceConversationId:"chat", sourceMessageIds:["run"], content: "用户喜欢跑步", triggerText: "我喜欢跑步" },
    ] })
    l2DmaeManagerMock.getActiveL2ForPrompt.mockResolvedValue([
      { id: "l2_run", sourceConversationId:"chat", sourceMessageIds:["run"], content: "用户喜欢跑步", triggerText: "我喜欢跑步" },
    ])
    const { buildMemoryInjection } = await import("./index")

    const context = await buildMemoryInjection("跑步")

    expect(context).toContain("用户喜欢跑步")
    expect(wasRecentlyInjectedMemory("l2_run")).toBe(true)
    expect(l2DmaeManagerMock.getActiveL2ForPrompt).toHaveBeenCalledWith(expect.any(Array), 4)
  })

  it("appends sourceQuote as 原文 suffix when L2 has one, falls back to triggerText otherwise", async () => {
    memoryStoreMock.load.mockResolvedValue({ l2: [
      { id: "l2_run", sourceConversationId:"chat", sourceMessageIds:["run"], content: "用户喜欢跑步", triggerText: "我喜欢跑步", sourceQuote: "我每周都去跑步，雷打不动" },
      { id: "l2_react", sourceConversationId:"chat", sourceMessageIds:["react"], content: "用户用 React 做前端", triggerText: "我用 React 做前端" },
    ] })
    l2DmaeManagerMock.getActiveL2ForPrompt.mockResolvedValue([
      { id: "l2_run", sourceConversationId:"chat", sourceMessageIds:["run"], content: "用户喜欢跑步", triggerText: "我喜欢跑步", sourceQuote: "我每周都去跑步，雷打不动" },
      { id: "l2_react", sourceConversationId:"chat", sourceMessageIds:["react"], content: "用户用 React 做前端", triggerText: "我用 React 做前端" },
    ])
    const { buildMemoryInjection } = await import("./index")

    const context = await buildMemoryInjection("跑步 React")

    // 有 sourceQuote → 用 sourceQuote 原文
    expect(context).toContain("用户喜欢跑步（原文：我每周都去跑步，雷打不动）")
    expect(context).toContain("原消息：")
    // 无 sourceQuote → 回退到 triggerText
    expect(context).toContain("用户用 React 做前端（原文：我用 React 做前端）")
  })

  it("does not attribute an unverified excerpt or inference to the owner", async () => {
    l2DmaeManagerMock.getActiveL2ForPrompt.mockResolvedValue([
      { id:"story",sourceConversationId:"chat", sourceMessageIds:["run"],
        content:"上次聊了运动",triggerText:"田径",sourceQuote:"我已经拿到了世界冠军",basis:{stability:"one_off"} },
    ])
    const { buildMemoryInjection } = await import("./index")
    const context = await buildMemoryInjection("运动")
    expect(context).not.toContain("世界冠军")
    expect(context).not.toContain("原文")
    expect(context).toContain("仅限那一次")
  })

  it("returns empty when no active L2", async () => {
    memoryStoreMock.load.mockResolvedValue({ l2: [
      { id: "l2_run", sourceConversationId:"chat", sourceMessageIds:["run"], content: "用户喜欢跑步", triggerText: "我喜欢跑步" },
    ] })
    l2DmaeManagerMock.getActiveL2ForPrompt.mockResolvedValue([])
    const { buildMemoryInjection } = await import("./index")

    const context = await buildMemoryInjection("跑步")

    expect(context).toBe("")
    expect(wasRecentlyInjectedMemory("l2_run")).toBe(false)
  })
})

describe("buildAlwaysOnContext", () => {
  beforeEach(() => {
    ragMock.updateWorldbookActivation.mockReset()
    ragMock.getPermanentWorldbookEntries.mockReset()
    ragMock.getActiveWorldbookEntries.mockReset()
    ragMock.getCascadeWorldbookEntries.mockReset()
    ragMock.getPermanentWorldbookEntries.mockReturnValue([])
    ragMock.getActiveWorldbookEntries.mockReturnValue([])
    ragMock.getCascadeWorldbookEntries.mockReturnValue([])
    memoryStoreMock.load.mockReset()
    memoryStoreMock.load.mockResolvedValue({ l0: {}, l1: {}, l2: [] })
  })

  it("omits even previously activated story lore when asked to avoid spoilers", async () => {
    const { buildAlwaysOnContext } = await import("./index")
    ragMock.getActiveWorldbookEntries.mockReturnValue(["结局段落"])
    ragMock.getCascadeWorldbookEntries.mockReturnValue(["结局线索"])
    expect(await buildAlwaysOnContext("先别给我剧透，白厄是谁？", [])).not.toContain("结局")
    expect(ragMock.updateWorldbookActivation).not.toHaveBeenCalled()
  })

  it("does not let document modelContext trigger worldbook activation", async () => {
    const { buildAlwaysOnContext } = await import("./index")

    await buildAlwaysOnContext(
      "请总结这个文档\n\n【文档内容】\n文档里写着 迷迷 和 PHILIA093。",
      [],
    )

    expect(ragMock.updateWorldbookActivation).toHaveBeenCalledWith("请总结这个文档", "")
  })
})
