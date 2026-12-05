import { describe, expect, it, vi } from "vitest";
import type { CyreneRunOptions } from "../orchestrator/cyrene-agent";
import { enforceChannelAgentPolicy, resolveChannelAgentPolicy } from "./agent-policy";

describe("mobile channel agent policy", () => {
  it("routes off through ChatLoop without tools", () => {
    expect(resolveChannelAgentPolicy("off")).toEqual({
      executionMode: "chat",
      exposeTools: false,
      includeInteractiveTools: false,
      permissionMode: "normal",
      allowPermissionPrompt: false,
      bypassCompanionApproval: false,
    });
  });

  it.each(["wechat", "qq", "qqbot"] as const)("keeps %s in Chat with tools without Ask or approval", (channel) => {
    expect(resolveChannelAgentPolicy("all", { channel, chatType: "private" })).toEqual({
      executionMode: "chat",
      exposeTools: true,
      includeInteractiveTools: false,
      permissionMode: "allow_all",
      allowPermissionPrompt: false,
      bypassCompanionApproval: true,
    });
  });

  it("preserves the Feishu work default", () => {
    expect(resolveChannelAgentPolicy("all", { channel: "feishu" }).executionMode).toBe("work");
  });

  it.each(["qq", "qqbot"] as const)("always disables tools for %s group chats", (channel) => {
    const policy = resolveChannelAgentPolicy("all", { channel, chatType: "group" });
    expect(policy).toEqual({
      executionMode: "chat",
      exposeTools: false,
      includeInteractiveTools: false,
      permissionMode: "normal",
      allowPermissionPrompt: false,
      bypassCompanionApproval: false,
    });

    const options = {
      tools: [{ id: "shell" }],
      toolSystemContent: "TOOL CATALOG",
      skillLayerContent: "SKILL CATALOG",
      deferredToolIds: ["shell"],
      capabilities: {
        mode: "chat",
        tools: [{ id: "shell" }],
        toolIds: new Set(["shell"]),
        skills: [],
        skillIds: new Set<string>(),
      },
    } as unknown as CyreneRunOptions;
    enforceChannelAgentPolicy(options, policy);
    expect(options.tools).toEqual([]);
    expect(options.toolSystemContent).toBe("");
    expect(options.deferredToolIds).toBeUndefined();
    expect(options.skillLayerContent).toBe("");
    expect(options.capabilities?.tools).toEqual([]);
    expect(options.capabilities?.toolIds.size).toBe(0);
  });

  it("removes the Web approval callback for background channel execution", () => {
    const options = {
      requestUserClarification: vi.fn(),
      harnessInteractiveTools: true,
      permissionMode: "normal",
      allowPermissionPrompt: true,
      bypassCompanionApproval: false,
    } as unknown as CyreneRunOptions;
    enforceChannelAgentPolicy(options, resolveChannelAgentPolicy("all", { channel: "wechat", chatType: "private" }));
    expect(options).toMatchObject({
      harnessInteractiveTools: false,
      permissionMode: "allow_all",
      allowPermissionPrompt: false,
      bypassCompanionApproval: true,
    });
    expect(options.requestUserClarification).toBeUndefined();
  });
});
