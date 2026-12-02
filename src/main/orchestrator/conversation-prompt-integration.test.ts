import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ installRoot: "", userDataPath: "" }));
vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getAppPath: () => path.join(runtime.installRoot, "resources", "app.asar"),
    getPath: (name: string) => name === "exe"
      ? path.join(runtime.installRoot, "Cyrene.exe") : runtime.userDataPath,
  },
}));

import { loadPromptFile } from "../prompts/prompt-loader";
import { composeModePrompt } from "./mode-prompt-profile-core";
import { buildHarnessPromptLayers, materializeHarnessStartTranscript } from "./harness/adapter/prompt-builder";
import { TODO_WORKING_NOTEBOOK_POLICY } from "./harness/todo-working-notebook";
import { composePromptLayers } from "./prompt-layers";
import { generateChatWithAiSdk, getAdapterForConfig } from "./vendors";
import { jsonResponse, responseBody, weatherTool } from "./vendors/sdk-stream/model-fixtures";
import type { CyreneRunOptions } from "./cyrene-agent";
import type { ChatMessage, ChatRequest, VendorConfig } from "./vendors/types";

const repositoryPrompts = fileURLToPath(new URL("../../../prompts/", import.meta.url));
const shippedFiles = [
  "soul.md", "chat_system.md", "chat_identity.md", "work_system.md", "work_identity.md",
  "work_remark.md", "canon_quotes_lite.md", "cyrene_harness.md", "tool_usage.md",
];
type Mode = "chat" | "work";
type Transport = "openai" | "responses";
type WireMessage = { role?: string; content?: string | Array<{ type: string; text?: string }> };
type WireRequest = {
  instructions?: string;
  messages?: WireMessage[];
  input?: Array<WireMessage & { type?: string; name?: string; call_id?: string; arguments?: string; output?: string }>;
  tools?: Array<Record<string, unknown>>;
  prompt_cache_key?: string;
};

let temporaryRoot = "";
beforeEach(() => {
  temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-conversation-prompts-"));
  runtime.installRoot = path.join(temporaryRoot, "install");
  runtime.userDataPath = path.join(temporaryRoot, "user-data");
  fs.mkdirSync(path.join(runtime.installRoot, "prompts"), { recursive: true });
  fs.mkdirSync(path.join(runtime.userDataPath, "prompts"), { recursive: true });
  for (const file of shippedFiles) {
    fs.copyFileSync(path.join(repositoryPrompts, file), path.join(runtime.installRoot, "prompts", file));
  }
  vi.stubEnv("CYRENE_PROMPT_DUMP", "0");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
});

function textOf(message: WireMessage): string {
  return typeof message.content === "string" ? message.content
    : (message.content ?? []).map(block => block.text ?? "").join("");
}
function stableText(body: WireRequest): string {
  return body.instructions ?? (body.messages ?? body.input ?? [])
    .filter(message => message.role === "system" || message.role === "developer").map(textOf).join("\n\n");
}
function userTexts(body: WireRequest): string[] {
  return (body.messages ?? body.input ?? []).filter(message => message.role === "user").map(textOf);
}

function prepare(mode: Mode, messages: ChatMessage[], runtimeContext = "") {
  const loader = vi.fn(loadPromptFile);
  const persona = composeModePrompt(mode, loader);
  const layers = buildHarnessPromptLayers({
    conversationMode: mode,
    soulSystemBaseContent: persona,
    soulRuntimeContext: runtimeContext,
    toolSystemContent: "## Available tools\nweather: city weather lookup",
  } as CyreneRunOptions);
  // Same boundary as run-preparation: materialize dynamic facts once, then send
  // only reusable layers to each model request in this run.
  const transcript = materializeHarnessStartTranscript({
    messages, runId: "prompt-integration", runtimeContext: layers.runtimeContext, kind: "run_start",
  });
  const { runtimeContext: _materialized, ...stableLayers } = layers;
  const composed = composePromptLayers(stableLayers, transcript);
  return { loader, persona, layers, composed };
}

async function capture(transport: Transport, prepared: ReturnType<typeof prepare>) {
  const requests: WireRequest[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(await new Request(url, init).text()) as WireRequest);
    return jsonResponse(responseBody(transport, { text: '{"ok":true}' }));
  }));
  const config: VendorConfig = {
    provider: "ChatGPT", model: "gpt-4.1", apiKey: "offline-fixture-key",
    baseUrl: "https://example.test/v1", explicitTransport: transport, responsesNative: true,
  };
  const request: ChatRequest = {
    model: config.model, messages: prepared.composed.messages,
    promptLayers: prepared.composed.metadata, tools: [weatherTool],
  };
  const response = await generateChatWithAiSdk({
    adapter: getAdapterForConfig(config), config, request, timeoutMs: 2000,
  });
  expect(requests).toHaveLength(1);
  return { body: requests[0], response };
}

describe("conversation prompts reach provider requests", () => {
  it.each((["chat", "work"] as const).flatMap(mode =>
    (["openai", "responses"] as const).map(transport => ({ mode, transport }))))(
    "$mode keeps user intent and tool schema intact through $transport serialization",
    async ({ mode, transport }) => {
      const messages: ChatMessage[] = [
        { role: "user", content: "解释一下文件名中反斜杠的含义，给出必要的依据。" },
        { role: "assistant", content: "反斜杠是 Windows 路径分隔符。" },
        { role: "user", content: '这次只输出 JSON。保留路径 C:\\project\\a.ts，字段为 {"ok":false}，不要开场或收尾。' },
      ];
      const original = structuredClone(messages);
      const prepared = prepare(mode, messages, "[CURRENT_FACT]\nOnly this run knows marker-runtime-271.");
      const { body, response } = await capture(transport, prepared);
      const stable = stableText(body);

      // Assert whole source components at the wire, not a mocked mode marker.
      for (const filename of ["soul.md", `${mode}_system.md`, `${mode}_identity.md`]) {
        const source = loadPromptFile(filename);
        expect(source.length, `${filename} must be a real nonempty file`).toBeGreaterThan(50);
        expect(stable.includes(source), `${filename} must reach the wire`).toBe(true);
      }
      expect(stable.split(loadPromptFile("soul.md"))).toHaveLength(2);
      expect(stable).not.toContain("marker-runtime-271");
      expect(userTexts(body).slice(0, 2)).toEqual([messages[0].content, messages[2].content]);
      expect(userTexts(body).filter(text => text.includes("marker-runtime-271"))).toHaveLength(1);
      expect(messages).toEqual(original);
      expect(JSON.stringify(body)).not.toMatch(/prompt-integration|"visibility"|"internal"/);
      expect(body.tools).toContainEqual(expect.objectContaining(transport === "openai" ? {
        type: "function", function: expect.objectContaining(weatherTool),
      } : { type: "function", ...weatherTool }));
      // The canned reply only checks transport passthrough, not model obedience.
      expect(response.text).toBe('{"ok":true}');

      if (mode === "chat") {
        expect(stable.includes(TODO_WORKING_NOTEBOOK_POLICY), "Chat always retains the working notebook").toBe(true);
        expect(stable.includes(loadPromptFile("cyrene_harness.md")), "Chat must not inherit execution persona").toBe(false);
        expect(stable.includes(loadPromptFile("tool_usage.md")), "Chat must not inherit task tool policy").toBe(false);
      } else {
        expect(prepared.loader.mock.calls.map(([filename]) => filename)).toContain("canon_quotes_lite.md");
        expect(stable.includes(loadPromptFile("canon_quotes_lite.md")), "Work retains the character's reference lines").toBe(true);
        expect(stable).toContain(loadPromptFile("cyrene_harness.md"));
        expect(stable).toContain(TODO_WORKING_NOTEBOOK_POLICY);
      }
    },
  );

  it.each(["chat", "work"] as const)("%s honors user overrides and rereads an edited prompt for the next request", async mode => {
    const filename = `${mode}_system.md`;
    const shipped = loadPromptFile(filename);
    const override = path.join(runtime.userDataPath, "prompts", filename);
    const messages: ChatMessage[] = [{ role: "user", content: "请按当前要求回答。" }];
    fs.writeFileSync(override, "USER_PROMPT_REVISION_A", "utf8");
    const first = await capture("responses", prepare(mode, messages));
    expect(stableText(first.body)).toContain("USER_PROMPT_REVISION_A");
    expect(stableText(first.body)).not.toContain(shipped);
    expect(stableText(first.body)).toContain(loadPromptFile("soul.md"));

    fs.writeFileSync(override, "USER_PROMPT_REVISION_B", "utf8");
    const second = await capture("responses", prepare(mode, messages));
    expect(stableText(second.body)).toContain("USER_PROMPT_REVISION_B");
    expect(stableText(second.body)).not.toContain("USER_PROMPT_REVISION_A");
    expect(second.body.prompt_cache_key).not.toBe(first.body.prompt_cache_key);
  });

  it.each(["openai", "responses"] as const)("preserves tool-call identity, arguments and evidence in a %s follow-up", async transport => {
    const argumentsJson = JSON.stringify({ city: "杭州" });
    const resultJson = JSON.stringify({ ok: false, error: "E_OFFLINE", temperature: 0 });
    const current = "解释这次失败的依据，不能说已经查到了天气。";
    const messages: ChatMessage[] = [
      { role: "user", content: "查一下杭州天气。" },
      { role: "assistant", toolCalls: [{ id: "call-evidence-91", name: "weather", arguments: argumentsJson }] },
      { role: "tool", toolCallId: "call-evidence-91", name: "weather", content: resultJson },
      { role: "user", content: current },
    ];
    const original = structuredClone(messages);
    const { body } = await capture(transport, prepare("work", messages));
    expect(userTexts(body).at(-1)).toBe(current);
    expect(messages).toEqual(original);
    if (transport === "openai") {
      expect(body.messages).toContainEqual(expect.objectContaining({
        role: "assistant", tool_calls: [{ id: "call-evidence-91", type: "function", function: {
          name: "weather", arguments: argumentsJson,
        } }],
      }));
      expect(body.messages).toContainEqual(expect.objectContaining({
        role: "tool", tool_call_id: "call-evidence-91", content: resultJson,
      }));
    } else {
      expect(body.input).toContainEqual(expect.objectContaining({
        type: "function_call", call_id: "call-evidence-91", name: "weather", arguments: argumentsJson,
      }));
      expect(body.input).toContainEqual(expect.objectContaining({
        type: "function_call_output", call_id: "call-evidence-91", output: resultJson,
      }));
    }
  });

  it("changes runtime facts without changing the provider stable prefix or cache key", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "按刚才的事实继续解释。" }];
    const first = await capture("responses", prepare("work", messages, "[VERIFIED_FACT]\nrevision-a"));
    const second = await capture("responses", prepare("work", messages, "[VERIFIED_FACT]\nrevision-b"));
    expect(first.body.prompt_cache_key).toMatch(/^cyrene:/);
    expect(second.body.prompt_cache_key).toBe(first.body.prompt_cache_key);
    expect(stableText(second.body)).toBe(stableText(first.body));
    expect(stableText(second.body)).not.toMatch(/revision-[ab]/);
    expect(userTexts(second.body).join("\n")).toContain("revision-b");
    expect(userTexts(second.body).join("\n")).not.toContain("revision-a");
  });
});
