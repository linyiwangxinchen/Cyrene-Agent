import { CANON_BEHAVIOR_FACETS, CanonExperienceError, type CanonBehavior, type CanonObservation } from "./types";

export function canonFail(code: string): never {
  throw new CanonExperienceError(code);
}

export function isCanonRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function canonRecord(value: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (!isCanonRecord(value) || Object.keys(value).some(key => !keys.includes(key))
    || keys.some(key => !Object.hasOwn(value, key))) canonFail(code);
  return value;
}

export function canonIdentifier(value: unknown, code: string): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value)
    || value === "__proto__" || value === "constructor" || value === "prototype") canonFail(code);
}

export function canonInteger(value: unknown, code: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) canonFail(code);
}

export function canonHash(value: unknown, code: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) canonFail(code);
}

export function canonArray(value: unknown, code: string, max = 100_000): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > max) canonFail(code);
}

export function canonIdentifiers(value: unknown, code: string, allowEmpty = false): asserts value is string[] {
  canonArray(value, code);
  if (!allowEmpty && value.length === 0) canonFail(code);
  for (const item of value) canonIdentifier(item, code);
  if (new Set(value).size !== value.length) canonFail(code);
}

export function validateCanonObservation(value: unknown, allowed: ReadonlySet<string>, code: string,
  current?: ReadonlySet<string>): CanonObservation {
  const item = canonRecord(value, ["text", "evidenceIds"], code);
  canonIdentifiers(item.evidenceIds, code);
  if (typeof item.text !== "string" || !item.text.trim() || item.text.length > 600 || item.text.includes("\0")
    || item.evidenceIds.length > 12 || !item.evidenceIds.every(id => allowed.has(id))
    || (current && !item.evidenceIds.some(id => current.has(id)))) canonFail(code);
  return { text: item.text.trim(), evidenceIds: [...item.evidenceIds] };
}

export function validateCanonBehaviors(value: unknown, allowed: ReadonlySet<string>, code: string,
  current?: ReadonlySet<string>): CanonBehavior[] {
  canonArray(value, code, 4);
  return value.map(raw => {
    const item = canonRecord(raw, ["text", "evidenceIds", "kind", "facet", "situation"], code);
    const { situation, kind, facet, text, evidenceIds } = item;
    if (typeof situation !== "string" || !situation.trim() || situation.length > 160 || situation.includes("\0")
      || (kind !== "shown" && kind !== "change" && kind !== "exception")
      || !CANON_BEHAVIOR_FACETS.some(x => x === facet)) canonFail(code);
    return { ...validateCanonObservation({ text, evidenceIds }, allowed, code, current),
      situation: situation.trim(), kind, facet: facet as CanonBehavior["facet"] };
  });
}

export function canonBranches(value: unknown, code: string): asserts value is Record<string, string> {
  if (!isCanonRecord(value) || Object.keys(value).length > 1_024) canonFail(code);
  for (const [key, selection] of Object.entries(value)) {
    canonIdentifier(key, code);
    canonIdentifier(selection, code);
  }
}

/** Stable object-key order; array order remains meaningful (especially scene order). */
export function canonJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonJson).join(",")}]`;
  if (isCanonRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
