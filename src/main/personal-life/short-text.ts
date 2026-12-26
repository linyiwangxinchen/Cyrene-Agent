export function safeText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string" || value.length > limit || !value.trim() ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(value) ||
      /(?:sk-[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|bearer\s+[A-Za-z0-9_.-]{16,})/iu.test(value)) return;
  return value.trim();
}
