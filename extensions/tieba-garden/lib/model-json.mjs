/** Accept one complete JSON container, optionally surrounded by a fence or explanation. */
export function parseModelJson(answer) {
  if (typeof answer !== "string" || answer.length > 65_536) throw new Error("JSON output is unavailable");
  let direct;
  try { direct = JSON.parse(answer.trim()); } catch { /* Allow a single wrapped container below. */ }
  if (direct !== undefined) {
    if (!direct || typeof direct !== "object") throw new Error("JSON output must be an object or array");
    return direct;
  }
  let start = -1;
  let quoted = false;
  let escaped = false;
  const stack = [];
  const candidates = [];
  for (let index = 0; index < answer.length; index++) {
    const char = answer[index];
    if (start < 0) {
      if (char === "{" || char === "[") { start = index; stack.push(char); }
      else if (char === "}" || char === "]") throw new Error("JSON output is malformed");
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") stack.push(char);
    else if (char === "}" || char === "]") {
      if (stack.pop() !== (char === "}" ? "{" : "[")) throw new Error("JSON output is malformed");
      if (!stack.length) {
        candidates.push(answer.slice(start, index + 1));
        start = -1;
        if (candidates.length > 1) throw new Error("JSON output is ambiguous");
      }
    }
  }
  if (start >= 0 || candidates.length !== 1) throw new Error("JSON output is incomplete");
  return JSON.parse(candidates[0]);
}

/** Cancellation remains responsive; request budgets belong to the selected host model. */
export async function cancellableModelText(llm, messages, options) {
  options.signal.throwIfAborted();
  let stop;
  const stopped = new Promise((_, reject) => { stop = () => reject(options.signal.reason); });
  options.signal.addEventListener("abort", stop, { once: true });
  try {
    const answer = await Promise.race([
      Promise.resolve().then(() => {
        options.signal.throwIfAborted();
        return llm.generateText(messages, options);
      }),
      stopped,
    ]);
    options.signal.throwIfAborted();
    return answer;
  } finally {
    options.signal.removeEventListener("abort", stop);
  }
}
