import { AgentRuntimeError } from "../agent-runtime-error";

function explicitlyRejectsStreaming(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false;
  if (/(?:\bonly (?:supports? )?non[- ]?stream(?:ing)?\b|(?:只|仅)支持非流式)/i.test(body)) return true;
  const text = body.replace(/\bnon[- ]?stream(?:ing)?\b|非流式/gi, "JSON");
  return /\bstream(?:ing)?\b["']?(?: (?:mode|requests?|responses?))?\s+(?:(?:is|are|currently) )*(?:not supported|unsupported|disabled|unavailable|must be(?: set to)? ["']?false)\b/i.test(text)
    || /\b(?:does not support|doesn't support|unsupported(?: parameter\s*:)?|not supported\s*:)\s+["']?stream(?:ing)?\b(?!\s+options?\b)/i.test(text)
    || /(?:不支持(?:使用|开启)?流式|流式(?:模式|请求|输出)?(?:暂时|暂)?不支持)/.test(text);
}

/** Only permits a non-stream retry for an explicit provider capability rejection. */
export function isExplicitStreamUnsupported(error: unknown, options: { requireHttpStatus?: boolean } = {}): boolean {
  if (error instanceof AgentRuntimeError && error.streamRejection) return error.streamRejection === "unsupported";
  return matchesStreamRejection(error, (status, text) => explicitlyRejectsStreaming(options.requireHttpStatus ? status : status || 400, text));
}

/** Only retry a non-stream request after an explicit HTTP refusal to generate it. */
export function isExplicitStreamRequired(error: unknown): boolean {
  if (error instanceof AgentRuntimeError && error.streamRejection) return error.streamRejection === "required";
  return matchesStreamRejection(error, (status, text) => (status === 400 || status === 422)
    && /(?:\bstream(?:ing)?\b["']?\s*(?:must be(?: set to)?|is required to be|should be|must equal)\s*["']?true\b|\b(?:requires?|only supports?) streaming\b|\bstreaming(?: mode)? (?:is required|only)\b|\bnon[- ]?stream(?:ing)?(?: (?:mode|requests?|responses?))? (?:is |are )?(?:not supported|unsupported)\b|仅支持流式|只支持流式|必须(?:启用|开启)流式|不支持非流式)/i.test(text));
}

function matchesStreamRejection(error: unknown, matches: (status: number, text: string) => boolean): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const record = current as { status?: unknown; statusCode?: unknown; message?: unknown; responseBody?: unknown; cause?: unknown };
    const status = typeof record.status === "number" ? record.status : typeof record.statusCode === "number" ? record.statusCode : 0;
    const message = typeof record.message === "string" ? record.message : "";
    const body = typeof record.responseBody === "string" ? record.responseBody : "";
    if (matches(status, status ? `${message}\n${body}` : message)) return true;
    current = record.cause;
  }
  return false;
}
