import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageEndpoint } from "../../../shared/image-generation";
import { getAdapterForConfig } from "./index";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "./model-runtime";
import { generateImage, imageToolInput } from "./image-service";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "./sdk-stream/model-fixtures";
import type { VendorConfig } from "./types";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = { enabled: true, baseUrl: "https://images.test/v1", apiKey: "image-only-secret", model: "gpt-image-2.5-flare" };
const signal = () => new AbortController().signal;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(cleanup.splice(0).map(close => close())); });

async function listen(handle: (request: IncomingMessage, response: ServerResponse, body: string) => void) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    handle(req, res, Buffer.concat(chunks).toString("utf8"));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return "http://127.0.0.1:" + (server.address() as { port: number }).port + "/v1";
}

describe("independent GPT Image requests", () => {
  it.each(["openai", "anthropic", "responses"] as const)("keeps both credentials and the private conversation separate over %s", async explicitTransport => {
    const textRequests: Array<{ body: string; auth?: string }> = [];
    const imageRequests: Array<{ url?: string; body: string; auth?: string }> = [];
    const imageUrl = await listen((req, res, body) => {
      imageRequests.push({ body, auth: req.headers.authorization, url: req.url });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    const baseUrl = await listen((req, res, body) => {
      textRequests.push({ body, auth: req.headers.authorization ?? String(req.headers["x-api-key"]) });
      const { stream } = JSON.parse(body);
      const options = { text: "画好了", tool: true, toolInput: { prompt: "粉色的花" } };
      const data = stream ? streamEvents(explicitTransport, options).map(event =>
        "event: " + (event.type ?? "data") + "\ndata: " + JSON.stringify(event) + "\n\n").join("")
        : JSON.stringify(responseBody(explicitTransport, options));
      res.writeHead(200, { "content-type": stream ? "text/event-stream" : "application/json" });
      res.end(data.replaceAll("weather", "image_generation"));
    });
    const config: VendorConfig = { provider: "custom", model: "gpt-6-astra", explicitTransport, baseUrl, apiKey: "text-only-secret",
      reasoning: { mode: "on", effort: "medium" } };
    for (const run of [generateChatWithAiSdk, streamChatWithAiSdk]) {
      const onDelta = vi.fn();
      const onImageStart = vi.fn();
      const result = await run({ adapter: getAdapterForConfig(config), config, onDelta, onImageStart, timeoutMs: 5000, request: {
        model: config.model, messages: [{ role: "system", content: "private-persona" }, { role: "user", content: "画花" }],
        imageGeneration: { ...image, baseUrl: imageUrl },
      } });
      expect(result.generatedImages).toMatchObject([{ toolCallId: "call_test", mime: "image/png", base64: png }]);
      expect(onImageStart).toHaveBeenCalledTimes(1);
      expect(result.toolCalls).toEqual([]);
      expect(result.assistantMessage.toolCalls).toBeUndefined();
      expect(result.finishReason).toBe("stop");
      expect(JSON.stringify([result.assistantMessage, onDelta.mock.calls])).not.toMatch(/image_generation|image-only-secret|iVBOR/);
    }
    expect(textRequests).toHaveLength(2);
    expect(imageRequests).toHaveLength(2);
    for (const req of textRequests) {
      expect(req.auth).toContain("text-only-secret");
      expect(req.body).not.toMatch(/image-only-secret|gpt-image-2.5-flare/);
      expect(req.body).not.toContain(imageUrl);
      expect(req.body).toContain("private-persona");
      const body = JSON.parse(req.body);
      expect(body.tools[0].type).not.toBe("image_generation");
      if (explicitTransport === "responses") expect(body.reasoning.effort).toBe("medium");
    }
    for (const req of imageRequests) {
      expect(req.auth).toBe("Bearer image-only-secret");
      expect(req.url).toBe("/v1/images/generations");
      expect(req.body).not.toMatch(/text-only-secret|private-persona|tools|messages|gpt-6-astra|reasoning/);
      expect(JSON.parse(req.body)).toMatchObject({ prompt: "粉色的花", model: image.model, n: 1, output_format: "png" });
    }
  });

  it("keeps character images out of the text request and uses multipart edits", async () => {
    const reference = "data:image/png;base64," + png;
    const main = responseBody("responses", { tool: true, toolInput: { prompt: "自拍" } });
    const send = vi.fn(async (_url: string, _options: RequestInit) => jsonResponse({ data: [{ b64_json: png }] }));
    send.mockResolvedValueOnce(jsonResponse(JSON.parse(JSON.stringify(main).replaceAll("weather", "image_generation"))));
    vi.stubGlobal("fetch", send);
    const config: VendorConfig = { provider: "custom", model: "gpt-6-astra", explicitTransport: "responses", baseUrl: "https://text.test/v1", apiKey: "main" };
    await generateChatWithAiSdk({ adapter: getAdapterForConfig(config), config, timeoutMs: 2000, request: { model: config.model,
      messages: [{ role: "user", content: "自拍" }], imageGeneration: { ...image, quality: "medium", referenceImages: [reference] } } });
    expect(send.mock.calls[0][1].body).not.toContain(png);
    const [url, options] = send.mock.calls[1];
    expect(url).toBe("https://images.test/v1/images/edits");
    const form = options.body as FormData;
    expect(form.get("quality")).toBe("medium");
    expect(form.get("prompt")).toBe("自拍");
    expect(Buffer.from(await (form.get("image") as Blob).arrayBuffer()).toString("base64")).toBe(png);
  });

  it("sends a minimal forced image request to a dedicated Responses service and understands SSE", async () => {
    const item = { type: "image_generation_call", status: "completed", id: "img", result: png };
    const send = vi.fn(async (_url: string, _options: RequestInit) => sseResponse([
      { type: "response.output_item.done", item }, { type: "response.completed", response: { status: "completed", output: [item] } },
    ]));
    vi.stubGlobal("fetch", send);
    const result = await generateImage({ image: { ...image, model: "gpt-image-2", baseUrl: image.baseUrl + "/responses",
      responsesModel: "gateway-model" }, prompt: "山水", signal: signal() });
    const [url, init] = send.mock.calls[0];
    expect(url).toBe("https://images.test/v1/responses");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "gateway-model", store: false, stream: true, tool_choice: { type: "image_generation" },
      input: [{ role: "user", content: [{ type: "input_text", text: "山水" }] }],
      tools: [{ type: "image_generation", model: image.model, quality: "low" }] });
    expect(body).not.toHaveProperty("reasoning");
    expect(result.base64).toBe(png);
  });

  it("never forwards historical or tool images, or fetches reference URLs", () => {
    const part = (url: string) => ({ type: "image_url" as const, image_url: { url } });
    const call = { id: "id", name: "image_generation", arguments: JSON.stringify({ prompt: "图", use_reference_images: true }) };
    const input = imageToolInput(call, [{ role: "user", content: [part("data:image/png;base64,old")] },
      { role: "user", content: [part("https://never-fetch.test/photo"), part("data:image/png;base64,current")] },
      { role: "tool", content: [part("data:image/png;base64,tool")] }]);
    expect(input.references).toEqual(["data:image/png;base64,current"]);
  });

  it("rejects missing credentials, unsafe URLs and aborted requests before sending anything", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    for (const change of [{ apiKey: "" }, { enabled: false }, { baseUrl: "" }, { baseUrl: "file:///tmp" }, { baseUrl: "https://a:b@x.test/v1" },
      { baseUrl: "https://example.test/chat/completions" }, { baseUrl: "https://x.test/v1/responses" }]) {
      await expect(generateImage({ image: { ...image, ...change }, prompt: "图", signal: signal() })).rejects.toThrow("成图服务");
    }
    await expect(generateImage({ image, prompt: "图", signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
    expect(send).not.toHaveBeenCalled();
    expect(imageEndpoint("https://x.test/v1/images/generations/", true)?.url).toBe("https://x.test/v1/images/edits");
  });

  it.each(["http", "json", "stream"])("surfaces only the image provider diagnostic on %s failure without replaying generation", async kind => {
    const reply = responseBody("responses", { tool: true, toolInput: { prompt: "画花" } });
    const original = "Image quota exhausted. Try again tomorrow.";
    const body = { error: { message: original }, apiKey: image.apiKey, prompt: "hidden" };
    const send = vi.fn().mockResolvedValueOnce(jsonResponse(JSON.parse(JSON.stringify(reply).replaceAll("weather", "image_generation"))))
      .mockResolvedValueOnce(kind === "stream" ? sseResponse([{ type: "response.failed", response: body }])
        : Response.json(body, { status: kind === "http" ? 403 : 200 }));
    vi.stubGlobal("fetch", send);
    const config: VendorConfig = { provider: "custom", model: "gpt-6-astra", explicitTransport: "responses", baseUrl: "https://text.test/v1", apiKey: "main-secret" };
    const error = await generateChatWithAiSdk({ adapter: getAdapterForConfig(config), config, timeoutMs: 2000, request: {
      model: config.model, messages: [{ role: "user", content: "画花" }], imageGeneration: image,
    } }).catch(e => e);
    expect(error.displayFailure).toMatchObject({ provider: "GPT Image", retryable: false,
      status: kind === "http" ? 403 : 200, providerMessage: original });
    expect(JSON.stringify(error.displayFailure)).not.toMatch(/hidden|image-only-secret/);
    expect(JSON.stringify(error)).not.toContain(original);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not echo upstream credentials, follow redirects, retry or silently switch endpoints", async () => {
    const send = vi.fn(async (_url: string, _options: RequestInit) => new Response("Bearer image-only-secret", { status: 401 }));
    vi.stubGlobal("fetch", send);
    await expect(generateImage({ image, prompt: "图", signal: signal() })).rejects.toThrow(/^GPT Image 成图请求失败，HTTP 401$/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].redirect).toBe("error");
  });
});
