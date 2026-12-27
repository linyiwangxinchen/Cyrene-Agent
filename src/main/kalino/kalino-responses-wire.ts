import { CyreneStreamAccumulator } from "../orchestrator/vendors/sdk-stream/accumulator";
import { normalizeResponsesEvent } from "../orchestrator/vendors/sdk-stream/responses-normalizer";

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("无效对象");
  return value as Fields;
}

function str(value: unknown) {
  if (typeof value !== "string") throw Error("无效文本");
  return value;
}

function parts(content: unknown): Fields[] {
  if (typeof content === "string") return [{ type: "input_text", text: content }];
  if (!Array.isArray(content)) throw Error("无效消息");
  return content.map((part) => {
    if (part.type === "text") return { type: "input_text", text: str(part.text) };
    if (part.type !== "image_url") throw Error("不支持的消息类型");
    const image = fields(part.image_url);
    return { type: "input_image", image_url: str(image.url), detail: image.detail ?? "auto" };
  });
}

function text(content: unknown) {
  return parts(content)
    .map((part) => str(part.text))
    .join("\n");
}

// The downstream client can supply conversation data, never the upstream model,
// credentials, storage policy, built-in tools or a previous server-side response.
export function toResponsesRequest(value: unknown, model: string) {
  const chat = fields(value);
  if (!Array.isArray(chat.messages) || !chat.messages.length) throw Error("缺少消息");
  const instructions: string[] = [];
  const input: Fields[] = [];
  for (const m of chat.messages) {
    switch (m.role) {
      case "system":
      case "developer":
        instructions.push(text(m.content));
        break;
      case "user":
        input.push({ role: "user", content: parts(m.content) });
        break;
      case "assistant":
        if (m.content) input.push({ type: "message", role: "assistant", content: text(m.content) });
        for (const call of m.tool_calls ?? []) {
          if (call.type !== "function") throw Error("无效工具调用");
          input.push({
            type: "function_call",
            call_id: str(call.id),
            name: str(call.function.name),
            arguments: str(call.function.arguments),
          });
        }
        break;
      case "tool":
        input.push({ type: "function_call_output", call_id: str(m.tool_call_id), output: text(m.content) });
        break;
      default:
        throw Error("无效角色");
    }
  }
  const stream = chat.stream === true;
  const body: Fields = { model, input, stream, store: false };
  if (instructions.length) body.instructions = instructions.join("\n\n");
  if (Array.isArray(chat.tools))
    body.tools = chat.tools.map((tool) => {
      if (tool.type !== "function") throw Error("不支持的工具");
      const fn = fields(tool.function);
      return {
        type: "function",
        name: str(fn.name),
        description: fn.description,
        parameters: fn.parameters,
        strict: fn.strict ?? false,
      };
    });
  if (chat.tool_choice != null) {
    const choice = chat.tool_choice;
    body.tool_choice =
      typeof choice === "string"
        ? choice
        : { type: "function", name: str(fields(fields(choice).function).name) };
  }
  const max = chat.max_completion_tokens ?? chat.max_tokens;
  if (typeof max === "number") body.max_output_tokens = max;
  for (const key of ["temperature", "top_p", "parallel_tool_calls"]) {
    if (chat[key] != null) body[key] = chat[key];
  }
  if (typeof chat.reasoning_effort === "string") body.reasoning = { effort: chat.reasoning_effort };
  if (chat.response_format) {
    const format = fields(chat.response_format);
    body.text = {
      format: format.type === "json_schema" ? { ...fields(format.json_schema), type: "json_schema" } : format,
    };
  }
  return {
    body,
    stream,
    includeUsage: !!chat.stream_options && fields(chat.stream_options).include_usage === true,
  };
}

function chatUsage(value: unknown) {
  if (!value) return undefined;
  const usage = fields(value);
  const input = Number(usage.input_tokens ?? 0),
    output = Number(usage.output_tokens ?? 0);
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: usage.total_tokens ?? input + output,
    prompt_tokens_details: usage.input_tokens_details,
    completion_tokens_details: usage.output_tokens_details,
  };
}

function finalText(response: Fields) {
  if (!Array.isArray(response.output)) return "";
  return response.output
    .filter((item) => item.type === "message")
    .flatMap((item) =>
      item.content.map((part: Fields) =>
        part.type === "output_text" ? str(part.text) : part.type === "refusal" ? str(part.refusal) : "",
      ),
    )
    .join("");
}

// Preserve Responses item identity through deltas and terminal snapshots. Chat
// tool indices are contiguous even when interleaved with reasoning and messages.
export class KalinoChatCompletion {
  private readonly acc = new CyreneStreamAccumulator();
  private readonly sent = new Map<string, { index: number; name: string; args: string }>();
  private readonly indices = new Map<string, number>();
  private terminal?: Fields;
  constructor(private readonly emit?: (delta: Fields) => void) {}

  event(event: Fields) {
    if (event.error || this.terminal) throw Error("无效响应");
    if (event.type === "response.completed" || event.type === "response.incomplete") {
      this.terminal = fields(event.response);
      if (this.terminal.error || this.terminal.status === "failed") throw Error("模型请求失败");
      const full = finalText(this.terminal),
        { text } = this.acc.snapshot();
      if (full && full.startsWith(text)) this.append(full.slice(text.length));
    }
    if (typeof event.item_id === "string" && event.output_index === undefined)
      event.output_index = this.indices.get(event.item_id);
    for (const delta of normalizeResponsesEvent(event)) {
      if (delta.type === "text_delta") this.append(delta.delta);
      else if (delta.type === "refusal") {
        if (event.type === "response.refusal.delta" || !this.acc.snapshot().text)
          this.append(delta.reason ?? "");
      } else {
        this.acc.apply(delta);
        if (delta.type === "tool_call_start" && delta.itemId) this.indices.set(delta.itemId, delta.index);
        if (delta.type.startsWith("tool_call_") && this.emit) this.flushTools();
      }
    }
  }

  private append(content: string) {
    if (!content) return;
    this.acc.apply({ type: "text_delta", delta: content });
    this.emit?.({ content });
  }

  private flushTools() {
    for (const call of this.acc.snapshot().toolCalls) {
      if (!call.id || !call.name) continue;
      const prev = this.sent.get(call.id);
      if (prev && (prev.name !== call.name || !call.arguments.startsWith(prev.args)))
        throw Error("工具调用不一致");
      const args = call.arguments.slice(prev?.args.length ?? 0);
      if (prev && !args) continue;
      const index = prev?.index ?? this.sent.size;
      this.emit?.({
        tool_calls: [
          prev
            ? { index, function: { arguments: args } }
            : { index, id: call.id, type: "function", function: { name: call.name, arguments: args } },
        ],
      });
      this.sent.set(call.id, { index, name: call.name, args: call.arguments });
    }
  }

  finish() {
    if (!this.terminal) throw Error("模型响应中断");
    const snap = this.acc.snapshot();
    if (snap.finishReason === "stop") {
      // Some compatible providers end the stream without individual *.done events.
      for (const call of snap.toolCalls)
        if (!call.ended) this.acc.apply({ type: "tool_call_end", index: call.index });
    }
    const result = this.acc.finalize(null);
    const calls = result.toolCalls.map(({ id, name, arguments: args }) => ({
      type: "function",
      id,
      function: { name, arguments: args },
    }));
    if (!calls.length && !result.text) throw Error("模型没有返回内容");
    if (calls.length && result.finishReason !== "stop") throw Error("工具调用未完成");
    return {
      message: {
        role: "assistant",
        content: result.text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
      },
      finish_reason: calls.length ? "tool_calls" : result.finishReason,
      usage: chatUsage(this.terminal.usage),
    };
  }
}
