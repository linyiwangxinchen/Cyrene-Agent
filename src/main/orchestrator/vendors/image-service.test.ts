import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageEndpoint } from "../../../shared/image-generation";
import { getAdapterForConfig } from "./index";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "./model-runtime";
import { generateImage, imageToolInput } from "./image-service";
import { responsesVersion } from "./responses-version";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "./sdk-stream/model-fixtures";
import type { ChatMessage, VendorConfig } from "./types";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = { enabled: true, baseUrl: "https://images.test/v1", apiKey: "image-only-secret", model: "gpt-image-2.5-flare" };
const signal = () => new AbortController().signal;
const otherPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=";
const upload = (data: string) => ({ type: "image_url" as const, image_url: { url: "data:image/png;base64," + data } });
const imageCall = (args: Record<string, unknown> = {}) =>
  ({ id: "ed", name: "image_generation", arguments: JSON.stringify({ prompt: "只更换背景", ...args }) });
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await Promise.all(cleanup.splice(0).map(close => close())); });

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
  it.each([1, 2])("sends the exact %i user images to the multipart edits route in the selected order", async count => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      requests.push(new Request(url, init));
      return jsonResponse({ data: [{ b64_json: png }] });
    }));
    const selected = count === 1 ? [2] : [2, 1];
    const input = imageToolInput(imageCall({ reference_image_indices: selected }), [
      { role: "user", content: [upload(png), upload(otherPng)] },
      { role: "assistant", content: "收到照片" },
      { role: "user", content: "用刚才的图片修改背景" },
      { role: "user", content: "<runtime_context>\n不要外发的上下文\n</runtime_context>" },
    ]);
    await generateImage({ ...input, image, signal: signal() });
    expect(requests.map(request => request.url)).toEqual(["https://images.test/v1/images/edits"]);
    const form = await requests[0].formData();
    const parts = form.getAll(count === 1 ? "image" : "image[]") as File[];
    expect(form.get("prompt")).toBe("只更换背景");
    expect(form.get("size")).toBe("auto");
    expect(await Promise.all(parts.map(async file => Buffer.from(await file.arrayBuffer()).toString("base64"))))
      .toEqual([otherPng, png].slice(0, count));
  });

  it.each(["请用通用图像生成，去进行图像修改", "帮我把背景换成蓝色", "只改颜色，其他不变",
    "修一下这张自拍", "改成水彩风", "天空变亮一些", "给它戴一副眼镜", "Edit the photo", "写真を編集してください"])("honors an edit request even without a tool flag: %s", text => {
    const messages: ChatMessage[] = [{ role: "user", content: [upload(png)] },
      { role: "assistant", content: "ack" }, { role: "user", content: text }];
    for (const args of [{}, { use_reference_images: false }, { use_reference_images: true }]) {
      expect(imageToolInput(imageCall(args), messages).references).toEqual([upload(png).image_url.url]);
    }
  });

  it.each(["不要参考原图，重新画", "忽略刚才的图片，画一朵花", "画一张和之前照片无关的新图",
    "Draw a flower without using the previous photo"])("honors an explicit opt-out even if the tool asks for photos: %s", text => {
    expect(imageToolInput(imageCall({ use_reference_images: true }), [
      { role: "user", content: [upload(png)] }, { role: "user", content: text },
    ]).references).toEqual([]);
  });

  it.each(["只改第二张", "请只用最后一张", "这两张只修改第2张的背景"])("keeps the user's single-image choice even when the model selects both: %s", text => {
    expect(imageToolInput(imageCall({ reference_image_indices: [1, 2] }), [
      { role: "user", content: [upload(png), upload(otherPng)] }, { role: "user", content: text },
    ]).references).toEqual([upload(otherPng).image_url.url]);
  });

  it("refuses to silently drop missing, out-of-range or excess originals", () => {
    const batch: ChatMessage = { role: "user", content: [upload(png)] };
    expect(() => imageToolInput(imageCall(), [batch, { role: "user", content: "只改第二张" }])).toThrow("编号");
    expect(() => imageToolInput(imageCall(), [batch, { role: "user", content: "把两张照片拼起来" }])).toThrow("原图");
    expect(() => imageToolInput(imageCall(), [
      { role: "user", content: Array.from({ length: 17 }, () => upload(png)) }, { role: "user", content: "改图" },
    ])).toThrow("超过 16 张");
  });

  it("rejects text renamed as a photo before uploading bytes", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(generateImage({ image, prompt: "改图", signal: signal(),
      references: [upload(Buffer.from("synthetic-text").toString("base64")).image_url.url] })).rejects.toThrow("格式不符");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["只用红色画一朵花", "修改代码后画一只猫", "生成一张新图，画一只橘猫"])("leaves previous images out of unrelated requests: %s", text => {
    expect(imageToolInput(imageCall(), [{ role: "user", content: [upload(png)] }, { role: "user", content: text }]).references).toEqual([]);
  });

  it("does not treat a replay of somebody else's channel turn as a new local upload", () => {
    expect(() => imageToolInput(imageCall(), [
      { role: "user", userImageScope: "a".repeat(64), content: [upload(png), { type: "text", text: "改图" }] },
    ])).toThrow("原图");
  });

  it("never lets an unrelated prompt, tool result, internal note or URL select a previous photo", () => {
    const messages: ChatMessage[] = [{ role: "user", content: [upload(png)] }, { role: "user", content: "画一只猫" },
      { role: "tool", content: [upload(otherPng)] }, { role: "user", visibility: "internal", content: [upload(otherPng)] }];
    expect(imageToolInput(imageCall({ prompt: "用刚才的原图" }), messages).references).toEqual([]);
    expect(() => imageToolInput(imageCall({ use_reference_images: true }), messages)).toThrow("原图");
    const external: ChatMessage = { role: "user", content: [{ type: "image_url", image_url: { url: "https://never.test/a.png" } }] };
    expect(() => imageToolInput(imageCall({ use_reference_images: true }), [external])).toThrow("原图");
  });

  it.each([[0], [3], [1, 1], [1.5], ["1"], ["file:///tmp/photo.png"], []])("rejects an invalid or untrusted reference index (%j)", (...ids) => {
    expect(() => imageToolInput(imageCall({ reference_image_indices: ids }), [
      { role: "user", content: [upload(png), upload(otherPng)] },
    ])).toThrow("编号");
  });

  it("refuses an edit without all originals before submitting a billable image request", async () => {
    const response = responseBody("responses", { tool: true, toolInput: { prompt: "画一张新图" } });
    const send = vi.fn(async () => jsonResponse(JSON.parse(JSON.stringify(response).replaceAll("weather", "image_generation"))));
    vi.stubGlobal("fetch", send);
    const config: VendorConfig = { provider: "custom", model: "gpt-test", baseUrl: "https://text.test/v1",
      explicitTransport: "responses", apiKey: "text-only" };
    const messages: ChatMessage[] = [{ role: "user", content: [upload(png)] },
      { role: "user", content: "把这两张图拼在一起" }];
    const failed = generateChatWithAiSdk({ adapter: getAdapterForConfig(config), config, timeoutMs: 2500,
      request: { model: config.model, messages, imageGeneration: image } });
    await expect(failed).rejects.toMatchObject({ message: expect.stringContaining("原图"), modelFailure: { retryable: false } });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not pass off an explicit Responses generate result as an edit", async () => {
    const send = vi.fn(async () => sseResponse([{ type: "response.completed", response: {
      output: [{ type: "image_generation_call", action: "generate", result: png }] } }]));
    vi.stubGlobal("fetch", send);
    await expect(generateImage({ image: { ...image, baseUrl: image.baseUrl + "/responses",
      responsesModel: "host", responsesClient: { mode: "codex", version: "2.3.4" } },
      references: [upload(png).image_url.url], prompt: "保留主体", signal: signal() })).rejects.toThrow("未按要求编辑原图");
    expect(send).toHaveBeenCalledOnce();
  });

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

  it("uses a Codex Responses request for a dedicated image service and understands SSE", async () => {
    const release = vi.spyOn(responsesVersion, "get").mockResolvedValue(responsesVersion.peek());
    const item = { type: "image_generation_call", status: "completed", id: "img", result: png };
    const send = vi.fn(async (_url: string, _options: RequestInit) => sseResponse([
      { type: "response.output_item.done", item }, { type: "response.completed", response: { status: "completed", output: [item] } },
    ]));
    vi.stubGlobal("fetch", send);
    const result = await generateImage({ image: { ...image, model: "gpt-image-2", baseUrl: image.baseUrl + "/responses",
      responsesModel: "gateway-model" }, prompt: "山水", signal: signal() });
    const [url, init] = send.mock.calls[0];
    expect(url).toBe("https://images.test/v1/responses");
    expect(release).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(init.headers).toMatchObject({ Authorization: "Bearer image-only-secret", Originator: "Codex Desktop",
      "User-Agent": expect.stringContaining("Codex Desktop/" + responsesVersion.peek().version),
      version: responsesVersion.peek().version, "x-codex-window-id": expect.any(String) });
    const body = JSON.parse(String(init.body));
    expect(init.headers).toMatchObject({ Accept: "text/event-stream", "Content-Type": "application/json" });
    expect(body).toEqual({ model: "gateway-model", store: false, stream: true,
      instructions: expect.stringContaining("image_generation"),
      tool_choice: "auto", parallel_tool_calls: false, include: ["reasoning.encrypted_content"],
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "山水" }] }],
      tools: [{ type: "image_generation", model: image.model, quality: "low", size: "1024x1024", output_format: "png", partial_images: 0 }] });
    expect(body).not.toHaveProperty("reasoning");
    expect(result.base64).toBe(png);
  });

  it.each(["auto", "standard", "codex"] as const)("uses the image version on any Responses route, including references and legacy %s profiles", async mode => {
    const release = vi.spyOn(responsesVersion, "get").mockResolvedValue(responsesVersion.peek());
    const send = vi.fn(async (_url:string, _options:RequestInit) =>
      jsonResponse({ status:"completed", output:[{type:"image_generation_call", id:"i", result:png}] }));
    vi.stubGlobal("fetch", send);
    const responsesClient = { mode, version:"2.3.4" };
    const ref = "data:image/png;base64," + png;
    for (const baseUrl of ["http://127.0.0.1:7000/relay/responses/", "https://custom.example/org/pictures/v2/responses", "https://api.openai.com/v1/responses"]) {
      await generateImage({image:{...image,baseUrl,responsesModel:"private-host",responsesClient}, prompt:"画花", references:[ref], signal:signal()});
      const [url,init] = send.mock.calls.at(-1)!;
      expect(url).toBe(baseUrl.replace(/\/$/,""));
      expect(init.headers).toMatchObject({version:"2.3.4",Originator:"Codex Desktop","User-Agent":expect.stringContaining("Codex Desktop/2.3.4")});
      expect(JSON.parse(String(init.body)).input[0].content[1]).toMatchObject({type:"input_image",image_url:ref});
    }
    expect(release).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(3);
    expect(responsesClient.mode).toBe(mode);
  });

  it.each([false, true])("streams Codex requests through a custom relay without waiting for EOF (references %s)", async withRef => {
    const requests: Array<{ path?: string; headers: IncomingMessage["headers"]; body: unknown }> = [];
    const ref = "data:image/png;base64," + png;
    const host = await listen((req, res, text) => {
      requests.push({ path: req.url, headers: req.headers, body: JSON.parse(text) });
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(": ping\r\n\r\nevent: response.output_item.done\r\ndata: {\r\ndata: \"item\": ");
      res.write(JSON.stringify({ type: "image_generation_call", status: "completed", result: png }));
      res.write("}\r\n\r\nevent: response.completed\r\ndata: {\"response\":{\"status\":\"completed\",\"output\":[]}}\r\n\r\n");
      // Deliberately leave the connection open. The completed event is authoritative.
    });
    const response = await generateImage({
      image: { ...image, baseUrl: host + "/proxy/responses/", responsesModel: "gateway-model",
        responsesClient: { mode: "codex", version: "2.3.4" } },
      references: withRef ? [ref, ref] : [], prompt: "画一棵树", signal: AbortSignal.timeout(3000),
    });
    expect(response.base64).toBe(png);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      path: "/v1/proxy/responses",
      headers: { accept: "text/event-stream", "content-type": "application/json",
        authorization: "Bearer image-only-secret", version: "2.3.4", originator: "Codex Desktop",
        "user-agent": expect.stringMatching(/^Codex Desktop\/2\.3\.4 \(.+; [\w-]+\) unknown \(Codex Desktop; \d+\.\d+\.\d+\)$/) },
      body: {
        model: "gateway-model", instructions: expect.stringContaining("image_generation"),
        store: false, stream: true, tool_choice: "auto", parallel_tool_calls: false,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "画一棵树" },
          ...(withRef ? [{ type: "input_image", image_url: ref, detail: "auto" }] : [])] }],
        tools: [{ type: "image_generation", model: image.model }],
      },
    });
  });

  it.each([
    "event: response.failed\ndata: {\"response\":{\"status\":\"failed\"}}\n\n",
    "event: response.incomplete\ndata: {}\n\n",
    "event: response.failed\ndata: {\"type\":\"response.completed\"}\n\n",
    "event: error\ndata: {\"type\":\"response.completed\"}\n\n",
    "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"image_generation_call\",\"status\":\"failed\"}]}}\n\n",
    "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"incomplete\"}}\n\n",
    "data: [DONE]\n\n", "",
  ])("rejects an uncommitted image even after output_item.done (%s)", async ending => {
    const event = { type: "response.output_item.done", item: { type: "image_generation_call", result: png } };
    const send = vi.fn(async () => new Response("data: " + JSON.stringify(event) + "\n\n" + ending));
    vi.stubGlobal("fetch", send);
    await expect(generateImage({
      image: { ...image, baseUrl: image.baseUrl + "/responses", responsesModel: "gateway-model",
        responsesClient: { mode: "codex", version: "2.3.4" } },
      prompt: "山水", signal: signal(),
    })).rejects.toThrow(/未完成|中途结束|不一致/);
    expect(send).toHaveBeenCalledOnce();
  });

  it("handles split UTF-8, base64 and CRLF, skipping partial images and closing on the final frame", async () => {
    const output = [{ type: "image_generation_call", result: png }];
    const bytes = new TextEncoder().encode(": 心跳\r\n\r\ndata: {\"type\":\"response.image_generation_call.partial_image\",\"partial_image_b64\":\"bad\"}\r\n\r\n"
      + "event: response.completed\r\ndata: " + JSON.stringify({ response: { status: "completed", output } }) + "\r\n\r\n");
    let index = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream({
      pull(controller) {
        if (index < bytes.length) controller.enqueue(bytes.subarray(index, ++index));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream)));
    const activity = vi.fn();
    const result = await generateImage({
      image: { ...image, baseUrl: image.baseUrl + "/responses", responsesModel: "gateway-model",
        responsesClient: { mode: "codex", version: "2.3.4" } },
      prompt: "山水", signal: signal(), onStreamActivity: activity,
    });
    expect(result.base64).toEqual(png);
    expect(activity).toHaveBeenCalledTimes(bytes.length);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("respects cancellation during a live image stream without resending", async () => {
    let requests = 0;
    const host = await listen((_req, res) => {
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: response.in_progress\ndata: {}\n\n");
    });
    const abort = new AbortController();
    await expect(generateImage({
      image: { ...image, baseUrl: host + "/responses", responsesModel: "gateway-model",
        responsesClient: { mode: "codex", version: "2.3.4" } },
      prompt: "画花", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3000)]),
      onStreamActivity: () => abort.abort(),
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toBe(1);
  });

  it("rejects a text-only response without retrying or charging for another tool call", async () => {
    const send = vi.fn(async () => sseResponse([{ type: "response.completed", response: {
      status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "没有图片" }] }],
    } }]));
    vi.stubGlobal("fetch", send);
    await expect(generateImage({
      image: { ...image, baseUrl: image.baseUrl + "/responses", responsesModel: "gateway-model",
        responsesClient: { mode: "codex", version: "2.3.4" } },
      prompt: "画花", signal: signal(),
    })).rejects.toThrow("未收到有效图片");
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([200, "success"])("accepts a JSON Images response wrapped in a %s status", async status => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ status, data: [{ b64_json: png }] })));
    expect((await generateImage({ image, prompt: "画花", signal: signal() })).base64).toBe(png);
  });

  it("does not add Codex metadata to Images generations or edits even with saved Responses settings", async () => {
    const send = vi.fn(async (_url:string, _options:RequestInit) => jsonResponse({ data: [{ b64_json: png }] }));
    vi.stubGlobal("fetch",send);
    for (const references of [[],["data:image/png;base64," + png]]) {
      await generateImage({image:{...image,responsesClient:{mode:"codex",version:"2.3.4"}},prompt:"画花",references,signal:signal()});
      const headers = new Headers(send.mock.calls.at(-1)![1].headers);
      for(const key of ["user-agent","originator","version","x-codex-window-id"]) expect(headers.has(key)).toBe(false);
    }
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
