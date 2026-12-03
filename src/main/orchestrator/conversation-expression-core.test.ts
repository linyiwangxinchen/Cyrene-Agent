import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("../prompts/prompt-loader", () => ({ loadPromptFile: () => { throw new Error("Use the repository fixture loader"); } }));

import { buildConversationExpressionLayers } from "./conversation-expression-core";
import { composeModePrompt } from "./mode-prompt-profile-core";
import { formatToneRules } from "./tone-rules-core";
import { buildHarnessPromptLayers, materializeHarnessStartTranscript } from "./harness/adapter/prompt-builder";
import { TODO_WORKING_NOTEBOOK_POLICY } from "./harness/todo-working-notebook";
import { composePromptLayers } from "./prompt-layers";
import type { ChatMessage } from "./vendors/types";

const readPrompt = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../../prompts/${name}`, import.meta.url)), "utf8");

describe("conversation expression preparation", () => {
  it("carries a burst and its later correction through real prompt composition without changing user roles or stable identity", () => {
    const basePrompt = composeModePrompt("chat", readPrompt);
    const messages: ChatMessage[] = [
      { role: "user", content: "明天去北门，想看蓝色那组作品。" },
      { role: "user", content: "不对，是后天。" },
      { role: "assistant", content: "后天北门，记住啦♪" },
      { role: "user", content: "刚才说的作品是哪一组？只输出 JSON。" },
    ];
    const original = structuredClone(messages);
    const expression = buildConversationExpressionLayers({ mode: "chat", basePrompt,
      privateContext: true, hasCurrentUser: true, owner: true, channel: "wechat",
      text: messages.at(-1)!.content as string, messages });
    const layers = buildHarnessPromptLayers({ conversationMode: "chat", soulSystemBaseContent: expression.stablePersona,
      soulRuntimeContext: [formatToneRules(), expression.speakingContext].join("\n\n") } as never, readPrompt);
    const transcript = materializeHarnessStartTranscript({ messages, runId: "expression-fixture",
      runtimeContext: layers.runtimeContext, kind: "run_start" });
    const { runtimeContext: _runtime, ...stableLayers } = layers;
    const request = composePromptLayers(stableLayers, transcript);

    for (const name of ["soul.md", "chat_system.md", "chat_identity.md"]) {
      expect(layers.stablePrefix).toContain(readPrompt(name));
    }
    expect(layers.stablePrefix).toContain(TODO_WORKING_NOTEBOOK_POLICY);
    expect(layers.stablePrefix).toContain("回一句记住了就行，不列清单");
    expect(layers.stablePrefix).not.toContain("蓝色那组作品");
    expect(layers.runtimeContext).toContain("明天去北门，想看蓝色那组作品。\\n不对，是后天。");
    expect(request.messages.filter(message => message.role === "user").slice(0, 3).map(message => message.content))
      .toEqual(messages.filter(message => message.role === "user").map(message => message.content));
    expect(request.messages.filter(message => typeof message.content === "string" && message.content.includes("【前文核对"))).toHaveLength(1);
    expect(messages).toEqual(original);
  });

  it("does not carry a one-turn reply choice into the next topic or leak private evidence into public/task expression", () => {
    const input = { mode: "chat" as const, basePrompt: composeModePrompt("chat", readPrompt),
      privateContext: true, hasCurrentUser: true, owner: true, channel: "wechat" as const,
      text: "先只听我说", messages: [] };
    const first = buildConversationExpressionLayers({ ...input, replyMode: "listen" });
    const history = [{ role: "user", content: "先只听我说" }, { role: "assistant", content: "人家在听，小橘♪" }];
    const next = buildConversationExpressionLayers({ ...input, text: "说完啦，我们来想办法", messages: history });
    expect(first.stablePersona).toBe(next.stablePersona);
    expect(first.speakingContext).toContain("本轮回应方式：");
    expect(next.speakingContext).not.toContain("本轮回应方式：");
    expect(next.speakingContext).toContain("人家在听，小橘♪");
    for (const override of [{ privateContext: false }, { mode: "work" as const }, { hasCurrentUser: false }]) {
      const isolated = buildConversationExpressionLayers({ ...input, messages: history, ...override });
      expect(isolated.speakingContext).toBe("");
      expect(isolated.stablePersona).not.toContain("人家在听，小橘♪");
    }
  });
});
