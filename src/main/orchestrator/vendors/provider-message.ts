import { MAX_PROVIDER_MESSAGE } from "../../../shared/model-error";

const MAX_ERROR_BYTES = 64 * 1024;
const REDACTED = "[REDACTED]";
type Row = Record<string, unknown>;

function record(value: unknown): Row | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
}

/** Only display the diagnostic field, never stringify a request, SDK exception or full response. */
function diagnostic(value: unknown, depth = 0): string | undefined {
  if (depth > 5) return;
  if (typeof value === "string") return value.trim() ? value : undefined;
  const row = record(value);
  if (!row) return;
  const nested = record(row.response);
  const reason = record(row.incomplete_details)?.reason ?? record(nested?.incomplete_details)?.reason;
  for (const field of [nested?.error, row.error_description, record(row.error), row.message, row.detail, row.msg,
    row.error_message, row.error_msg, row.title, row.error, reason]) {
    const result = diagnostic(field, depth + 1);
    if (result) return result;
  }
  const details = row.detail ?? row.errors;
  if (Array.isArray(details)) {
    const lines = details.slice(0, 10).map(item => diagnostic(item, depth + 1)).filter(Boolean);
    if (lines.length) return lines.join("\n");
  }
  return undefined;
}

function messageText(body: string): string | undefined {
  const text = body.slice(0, MAX_ERROR_BYTES).trim();
  if (!text) return;
  // Some gateways concatenate an HTTP JSON error and an SSE event, sometimes without a newline.
  if (text.startsWith("{") || text.startsWith("[") || text.startsWith('"')) {
    try { return diagnostic(JSON.parse(text)); } catch { /* try the JSON prefix below */ }
    const prefix = text.split(/(?<=})\s*(?=event:|data:)/, 1)[0];
    if (prefix !== text) {
      try { return diagnostic(JSON.parse(prefix)); } catch { /* a frame can still contain an error */ }
    }
    if (!text.includes("data:") && !/^\[[^\]{}"]{1,80}\]\s+/.test(text)) return;
  }
  if (/^(?:event|data):/m.test(text)) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const event = JSON.parse(payload);
        if (isProviderError(event)) {
          const result = diagnostic(event);
          if (result) return result;
        }
      } catch { /* never expose an invalid stream or a partial request */ }
    }
    return;
  }
  return text;
}

export function isProviderError(value: unknown): boolean {
  const body = record(value);
  return !!body && (!!body.error || body.type === "error" || body.type === "response.failed" || body.status === "failed"
    || !!record(body.response)?.error || body.success === false || body.ok === false
    || (Array.isArray(body.errors) && body.errors.length > 0) || body.status === "error");
}

export function redactDiagnostic(text: string, ...secrets: (string | undefined)[]): string | undefined {
  let value = text.slice(0, MAX_ERROR_BYTES).trim();
  if (!value) return;
  // Whole-line request echoes are not reliable diagnostics, even after replacing the key itself.
  const keys = secrets.flatMap(secret => {
    const key = secret?.trim();
    if (!key) return [];
    try { return [key, encodeURIComponent(key)]; } catch { return [key]; }
  });
  value = value.split(/\r?\n/).map(line => {
    if (/["'](?:messages|instructions|prompt|request_body|input_image|image_url|encrypted_content|b64_json)["']\s*:|data:image\/\w+;base64,/i.test(line)) return REDACTED;
    if (keys.some(key => key.length >= 4 && line.includes(key))) return REDACTED;
    return line
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1" + REDACTED + "@")
      .replace(/([?&](?:key|api[-_]?key|token|auth|access_token|signature|sig|x-amz-signature)=)[^&#\s]*/gi, "$1" + REDACTED)
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._+~=/:-]+/gi, "$1 " + REDACTED)
      .replace(/((?:authorization|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|cookie)["']?\s*[:=]\s*).*/gi, "$1" + REDACTED)
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|eyJ)[\w.=-]{6,}/g, REDACTED)
      .replace(/[A-Za-z0-9+/=_-]{100,}/g, REDACTED);
  }).join("\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
  if (!value || value === REDACTED) return;
  return value.length > MAX_PROVIDER_MESSAGE ? value.slice(0, MAX_PROVIDER_MESSAGE - 1) + "…" : value;
}

export function providerMessage(body: unknown, ...secrets: (string | undefined)[]): string | undefined {
  const message = typeof body === "string" ? messageText(body) : diagnostic(body);
  return message ? redactDiagnostic(message, ...secrets) : undefined;
}

export function sdkProviderMessage(error: unknown, ...secrets: (string | undefined)[]): string | undefined {
  const sdk = record(error);
  if (!sdk) return;
  // Error.message can contain a serialized request or an invented SDK explanation.
  for (const body of [sdk.responseBody, record(sdk.response)?.data, isProviderError(sdk.data) ? sdk.data : undefined, sdk.error]) {
    if (body == null) continue;
    const result = providerMessage(body, ...secrets);
    if (result) return result;
  }
  if (!(error instanceof Error) && isProviderError(sdk)) return providerMessage(sdk, ...secrets);
}

/** Bound a failed HTTP response, including an endless HTML page or mixed JSON / SSE reply. */
export async function readErrorBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let remaining = MAX_ERROR_BYTES;
  let text = "";
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.length;
      if (text.trimStart().startsWith("{") && text.trimEnd().endsWith("}") && messageText(text)) break;
    }
  } catch { /* status and any complete diagnostic are still useful */ }
  finally { void reader.cancel().catch(() => {}); }
  return text + decoder.decode();
}

/** A few streaming gateways reply with an HTTP 200 JSON error instead of SSE.
 * Keep the byte stream intact for the SDK even if content-type is incorrect. */
export function observeStreamError(response: Response, report: (body: unknown) => void): Response {
  if (!response.body || !/json|text\/plain/i.test(response.headers.get("content-type") ?? "")) return response;
  const decoder = new TextDecoder();
  let prefix = "";
  let remaining = MAX_ERROR_BYTES;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      if (remaining <= 0) return;
      prefix += decoder.decode(chunk.subarray(0, remaining), { stream: true });
      remaining -= chunk.length;
      if (prefix.trimStart().startsWith("{") && prefix.trimEnd().endsWith("}")) {
        try {
          const json = JSON.parse(prefix);
          if (isProviderError(json)) report(json);
          remaining = 0;
        } catch { /* wait for the next chunk */ }
      } else if (/^\s*(?:event:|data:|:)/.test(prefix)) remaining = 0;
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function withProviderMessage(summary: string, detail?: string): string {
  return detail ? summary + "\n" + detail : summary;
}

export async function connectionHttpError(response: Response, key: string): Promise<string> {
  return withProviderMessage("HTTP " + response.status, providerMessage(await readErrorBody(response), key));
}
