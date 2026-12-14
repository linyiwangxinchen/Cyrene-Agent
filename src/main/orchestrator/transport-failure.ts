function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT", "ESOCKETTIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);
const NETWORK_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ENETDOWN",
  "ENETRESET", "ENETUNREACH", "EHOSTDOWN", "EHOSTUNREACH", "ERR_STREAM_PREMATURE_CLOSE", "UND_ERR_SOCKET",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH", "ERR_NETWORK_CHANGED", "ERR_INTERNET_DISCONNECTED", "ERR_CONNECTION_RESET",
]);

/** SDK 会包装 fetch 错误，双栈连接失败还可能产生 AggregateError。只返回稳定标识。 */
export function networkFailure(error: unknown): { category: "NETWORK" | "TIMEOUT"; code?: string } | undefined {
  const seen = new Set<unknown>();
  const queue = [error];
  for (let depth = 0; queue.length && depth < 12; depth++) {
    const current = record(queue.shift());
    if (!current || seen.has(current)) continue;
    seen.add(current);
    const name = typeof current.name === "string" ? current.name.toLowerCase() : undefined;
    const code = typeof current.code === "string" ? current.code : undefined;
    if (name?.includes("timeout") || TIMEOUT_CODES.has(code ?? "")) return { category: "TIMEOUT", code };
    if (name?.includes("connection") || NETWORK_CODES.has(code ?? "")) {
      return { category: "NETWORK", code };
    }
    if (current.cause) queue.push(current.cause);
    if (Array.isArray(current.errors)) queue.push(...current.errors.slice(0, 6));
    // 标准 fetch 在浏览器及部分中转 SDK 中没有底层 code。只匹配完整、固定的传输层消息。
    if (!current.cause && name === "typeerror" && typeof current.message === "string"
      && /^(?:fetch failed|failed to fetch|terminated|networkerror when attempting to fetch resource\.?)$/i.test(current.message)) {
      return { category: "NETWORK" };
    }
  }
  return undefined;
}
