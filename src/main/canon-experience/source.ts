import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { TextDecoder } from "node:util";
import { CanonExperienceError } from "./types";
import type { CanonEvidence, CanonReplayManifest, ResolvedCanonEvidence } from "./types";
import {
  canonArray, canonBranches, canonFail, canonHash, canonIdentifier, canonIdentifiers,
  canonInteger, canonJson, canonRecord, isCanonRecord,
} from "./validation";

export interface LoadedCanonExperiment {
  readonly manifest: CanonReplayManifest;
  readonly manifestHash: string;
  readonly evidence: Map<string, ResolvedCanonEvidence>;
  readonly evidenceTextHashes: Readonly<Record<string, string>>;
}

const INVALID = "CANON_MANIFEST_INVALID";
const MAX_DOCUMENT_BYTES = 8 * 1_024 * 1_024;
const MAX_TOTAL_SOURCE_BYTES = 64 * 1_024 * 1_024;
const LAYERS = new Set(["dialogue", "narration", "reported", "memory-witness", "imagined",
  "message-record", "community-description", "unreviewed"]);
const ACCESSES = new Set(["experienced", "heard", "inherited"]);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

interface OutcomeEvent { line: number; order: number; delta: number }
interface FirstOutcome { start: number; end: number; order: number }

/** Minimum first-reveal order for each covered source interval, using a lazy-deletion min-heap. */
function firstOutcomeIntervals(events: OutcomeEvent[]): FirstOutcome[] {
  events.sort((left, right) => left.line - right.line);
  const heap: number[] = [];
  const counts = new Map<number, number>();
  const result: FirstOutcome[] = [];
  function push(order: number): void {
    heap.push(order);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (heap[parent] <= order) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = order;
  }
  function discard(): void {
    const last = heap.pop()!;
    if (!heap.length) return;
    let index = 0;
    while (index * 2 + 1 < heap.length) {
      let child = index * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1] < heap[child]) child += 1;
      if (last <= heap[child]) break;
      heap[index] = heap[child];
      index = child;
    }
    heap[index] = last;
  }
  let index = 0;
  while (index < events.length) {
    const line = events[index].line;
    while (index < events.length && events[index].line === line) {
      const { order, delta } = events[index++];
      counts.set(order, (counts.get(order) ?? 0) + delta);
      if (delta > 0) push(order);
    }
    while (heap.length && !counts.get(heap[0])) discard();
    const nextLine = events[index]?.line;
    if (!heap.length || nextLine === undefined) continue;
    const previous = result.at(-1);
    if (previous && previous.end === line - 1 && previous.order === heap[0]) previous.end = nextLine - 1;
    else result.push({ start: line, end: nextLine - 1, order: heap[0] });
  }
  return result;
}

function validateOutcomeVisibility(manifest: CanonReplayManifest, evidence: Map<string, ResolvedCanonEvidence>): void {
  type Constraints = { path: Record<string, string>; consistent: boolean };
  type Group = { constraints: Constraints; events: OutcomeEvent[] };
  type DocumentEvents = { lastEvents: OutcomeEvent[]; groups: Map<string, Group> };
  type DocumentIntervals = { last: FirstOutcome[]; groups: { constraints: Constraints; first: FirstOutcome[] }[] };
  const byScope = new Map<string, Map<string, DocumentEvents>>();
  const sceneConstraints = new Map<string, Constraints>();
  const firstOrders = new Map<string, number>();
  function merge(target: Constraints, source: Constraints): void {
    target.consistent &&= source.consistent;
    for (const [key, selection] of Object.entries(source.path)) {
      if (Object.hasOwn(target.path, key) && target.path[key] !== selection) target.consistent = false;
      target.path[key] = selection;
    }
  }
  for (const scene of manifest.scenes) {
    const constraints: Constraints = { path: Object.create(null), consistent: true };
    for (const required of scene.requires) merge(constraints, sceneConstraints.get(required)!);
    for (const id of [...scene.input, ...scene.outcome]) merge(constraints, { path: evidence.get(id)!.branchPath, consistent: true });
    sceneConstraints.set(scene.id, constraints);
    const scope = `${scene.phase}/${scene.memoryEpoch}`;
    if (!firstOrders.has(scope)) firstOrders.set(scope, scene.order);
    let documents = byScope.get(scope);
    if (!documents) { documents = new Map(); byScope.set(scope, documents); }
    for (const id of scene.outcome) {
      const source = evidence.get(id)!.source;
      let document = documents.get(source.documentId);
      if (!document) { document = { lastEvents: [], groups: new Map() }; documents.set(source.documentId, document); }
      // Negated order yields the *latest* potential reveal for the source interval.
      document.lastEvents.push({ line: source.startLine, order: -scene.order, delta: 1 },
        { line: source.endLine + 1, order: -scene.order, delta: -1 });
      const branchKey = constraints.consistent ? canonJson(constraints.path) : "conflicting";
      let group = document.groups.get(branchKey);
      if (!group) { group = { constraints, events: [] }; document.groups.set(branchKey, group); }
      group.events.push({ line: source.startLine, order: scene.order, delta: 1 },
        { line: source.endLine + 1, order: scene.order, delta: -1 });
    }
  }
  const intervals = new Map<string, Map<string, DocumentIntervals>>();
  for (const [scope, documents] of byScope) {
    intervals.set(scope, new Map([...documents].map(([documentId, document]) => [documentId, {
      last: firstOutcomeIntervals(document.lastEvents).map(segment => ({ ...segment, order: -segment.order })),
      groups: [...document.groups.values()].map(group => ({ constraints: group.constraints, first: firstOutcomeIntervals(group.events) })),
    }])));
  }
  function check(ids: string[], scope: string, atOrder: number, context: Constraints): void {
    for (const id of ids) {
      const source = evidence.get(id)!.source;
      const document = intervals.get(scope)?.get(source.documentId);
      if (!document) continue;
      // A past disclosure is usable only when the current scene entails all its branch constraints.
      // Merely overlapping an A-branch outcome must never grant that knowledge in branch B.
      const known = document.groups.filter(group => group.constraints.consistent
        && Object.entries(group.constraints.path).every(([key, selection]) => context.path[key] === selection))
        .flatMap(group => group.first.filter(segment => segment.order < atOrder))
        .sort((left, right) => left.start - right.start);
      const merged: { start: number; end: number }[] = [];
      for (const segment of known) {
        const previous = merged.at(-1);
        if (previous && segment.start <= previous.end + 1) previous.end = Math.max(previous.end, segment.end);
        else merged.push({ start: segment.start, end: segment.end });
      }
      function disclosed(start: number, end: number): boolean {
        let low = 0;
        let high = merged.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (merged[middle].end < start) low = middle + 1;
          else high = middle;
        }
        return low < merged.length && merged[low].start <= start && merged[low].end >= end;
      }
      const segments = document.last;
      // Find the first segment touching this evidence, then inspect only overlapping intervals.
      let low = 0;
      let high = segments.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (segments[middle].end < source.startLine) low = middle + 1;
        else high = middle;
      }
      for (let index = low; index < segments.length && segments[index].start <= source.endLine; index += 1) {
        if (segments[index].order >= atOrder && !disclosed(Math.max(segments[index].start, source.startLine), Math.min(segments[index].end, source.endLine))) {
          canonFail("CANON_OUTCOME_LEAK");
        }
      }
    }
  }
  // knownAt metadata cannot excuse a source-level spoiler. Only an earlier, branch-entailed
  // outcome in the same phase/epoch establishes prior disclosure. Future branches are checked
  // conservatively; ambiguous repeated source ranges must be split by the reviewer.
  for (const seed of manifest.seeds) {
    const scope = `${seed.phase}/${seed.memoryEpoch}`;
    for (const id of seed.evidenceIds) check([id], scope, firstOrders.get(scope)!, { path: evidence.get(id)!.branchPath, consistent: true });
  }
  for (const scene of manifest.scenes) {
    const constraints = sceneConstraints.get(scene.id)!;
    // A contradictory scene cannot establish a branch-qualified history exception.
    const context = constraints.consistent ? constraints : { path: Object.create(null), consistent: false };
    check(scene.input, `${scene.phase}/${scene.memoryEpoch}`, scene.order, context);
  }
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function validateRelativePath(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048
    || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)
    || /[\u0000-\u001f<>:"|?*]/.test(value)) canonFail("CANON_SOURCE_PATH_INVALID");
  const segments = value.split(/[\\/]/);
  if (segments.some(segment => !segment || segment === "." || segment === ".."
    || /[. ]$/.test(segment))) canonFail("CANON_SOURCE_PATH_INVALID");
}

function validateManifest(value: unknown): asserts value is CanonReplayManifest {
  const manifest = canonRecord(value, ["schema", "id", "subjectId", "reviewed", "documents", "evidence", "seeds", "scenes"], INVALID);
  if (manifest.schema !== 1 || manifest.reviewed !== true) canonFail(INVALID);
  canonIdentifier(manifest.id, INVALID);
  canonIdentifier(manifest.subjectId, INVALID);
  canonArray(manifest.documents, INVALID, 1_024);
  canonArray(manifest.evidence, INVALID);
  canonArray(manifest.seeds, INVALID, 20_000);
  canonArray(manifest.scenes, INVALID, 20_000);
  if (!manifest.documents.length || !manifest.evidence.length || !manifest.scenes.length) canonFail(INVALID);
  const documentIds = new Set<string>();
  const evidenceById = new Map<string, CanonEvidence>();
  const sceneIds = new Set<string>();
  const allIds = new Set<string>();
  function addId(id: unknown): asserts id is string {
    canonIdentifier(id, INVALID);
    if (allIds.has(id)) canonFail("CANON_DUPLICATE_ID");
    allIds.add(id);
  }
  for (const value of manifest.documents) {
    const document = canonRecord(value, ["id", "relativePath", "sha256"], INVALID);
    addId(document.id);
    validateRelativePath(document.relativePath);
    canonHash(document.sha256, INVALID);
    documentIds.add(document.id);
  }
  for (const value of manifest.evidence) {
    const evidence = canonRecord(value, ["id", "source", "layer", "access", "visibleTo", "phase", "memoryEpoch", "knownAt", "branchPath"], INVALID);
    addId(evidence.id);
    const source = canonRecord(evidence.source, ["documentId", "startLine", "endLine"], INVALID);
    canonIdentifier(source.documentId, INVALID);
    canonInteger(source.startLine, INVALID);
    canonInteger(source.endLine, INVALID);
    if (!documentIds.has(source.documentId) || source.startLine < 1 || source.endLine < source.startLine) canonFail("CANON_SOURCE_BOUNDS");
    if (!LAYERS.has(evidence.layer as string) || !ACCESSES.has(evidence.access as string)) canonFail(INVALID);
    canonIdentifiers(evidence.visibleTo, INVALID);
    canonIdentifier(evidence.phase, INVALID);
    canonIdentifier(evidence.memoryEpoch, INVALID);
    canonInteger(evidence.knownAt, INVALID);
    canonBranches(evidence.branchPath, INVALID);
    evidenceById.set(evidence.id, value as CanonEvidence);
  }

  const phaseFirstOrder = new Map<string, number>();
  let previousOrder = -1;
  function referenced(ids: string[], phase: string, epoch: string, knownAt: number): void {
    for (const id of ids) {
      const evidence = evidenceById.get(id);
      if (!evidence) canonFail("CANON_EVIDENCE_MISSING");
      if (evidence.layer === "community-description" || evidence.layer === "unreviewed") canonFail("CANON_EVIDENCE_UNREVIEWED");
      if (!evidence.visibleTo.includes(manifest.subjectId as string)) canonFail("CANON_EVIDENCE_NOT_VISIBLE");
      if (evidence.phase !== phase || evidence.memoryEpoch !== epoch) canonFail("CANON_EVIDENCE_PHASE_MISMATCH");
      if (evidence.knownAt > knownAt) canonFail("CANON_EVIDENCE_FROM_FUTURE");
    }
  }
  for (const value of manifest.scenes) {
    const scene = canonRecord(value, ["id", "order", "phase", "memoryEpoch", "requires", "input", "outcome"], INVALID);
    addId(scene.id);
    canonInteger(scene.order, INVALID);
    canonIdentifier(scene.phase, INVALID);
    canonIdentifier(scene.memoryEpoch, INVALID);
    canonIdentifiers(scene.requires, INVALID, true);
    canonIdentifiers(scene.input, INVALID);
    canonIdentifiers(scene.outcome, INVALID);
    if (scene.order <= previousOrder) canonFail("CANON_SCENE_ORDER_INVALID");
    if (scene.requires.some(id => !sceneIds.has(id))) canonFail("CANON_SCENE_DEPENDENCY_INVALID");
    const outcomes = scene.outcome;
    if (scene.input.some(id => outcomes.includes(id))) canonFail("CANON_OUTCOME_LEAK");
    referenced(scene.input, scene.phase, scene.memoryEpoch, scene.order);
    referenced(scene.outcome, scene.phase, scene.memoryEpoch, scene.order);
    const phaseKey = `${scene.phase}/${scene.memoryEpoch}`;
    if (!phaseFirstOrder.has(phaseKey)) phaseFirstOrder.set(phaseKey, scene.order);
    previousOrder = scene.order;
    sceneIds.add(scene.id);
  }
  const seededPhases = new Set<string>();
  for (const value of manifest.seeds) {
    const keys = ["phase", "memoryEpoch", "evidenceIds"];
    if (isCanonRecord(value) && Object.hasOwn(value, "selfNames")) keys.push("selfNames");
    const seed = canonRecord(value, keys, INVALID);
    canonIdentifier(seed.phase, INVALID);
    canonIdentifier(seed.memoryEpoch, INVALID);
    canonIdentifiers(seed.evidenceIds, INVALID);
    if (Object.hasOwn(seed, "selfNames")) {
      const code = "CANON_SEED_SELF_NAME_INVALID";
      canonArray(seed.selfNames, code, 8);
      if (!seed.selfNames.length) canonFail(code);
      for (const name of seed.selfNames) {
        if (typeof name !== "string" || name.length === 0 || name.length > 48 || name.trim() !== name
          || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) canonFail(code);
      }
      if (new Set((seed.selfNames as string[]).map(name => name.normalize("NFC"))).size !== seed.selfNames.length) canonFail(code);
    }
    const phaseKey = `${seed.phase}/${seed.memoryEpoch}`;
    const firstOrder = phaseFirstOrder.get(phaseKey);
    if (firstOrder === undefined || seededPhases.has(phaseKey)) canonFail("CANON_SEED_PHASE_INVALID");
    referenced(seed.evidenceIds, seed.phase, seed.memoryEpoch, firstOrder);
    seededPhases.add(phaseKey);
  }
}

/** Reviewed explicit metadata controls visibility; dialogue is never inferred from punctuation. */
export function loadCanonExperiment(corpusRoot: string, manifest: CanonReplayManifest): LoadedCanonExperiment {
  try {
    validateManifest(manifest);
    // Detach the caller's object so subsequent mutation cannot alter a validated experiment.
    const detached = JSON.parse(canonJson(manifest)) as CanonReplayManifest;
    if (fs.lstatSync(corpusRoot).isSymbolicLink()) canonFail("CANON_SOURCE_PATH_INVALID");
    const root = fs.realpathSync(corpusRoot);
    if (!fs.statSync(root).isDirectory()) canonFail("CANON_SOURCE_PATH_INVALID");
    const documents = new Map<string, { lines: string[]; hash: string }>();
    const realPaths = new Set<string>();
    let totalSourceBytes = 0;
    for (const document of detached.documents) {
      const candidate = path.resolve(root, ...document.relativePath.split(/[\\/]/));
      if (!inside(root, candidate)) canonFail("CANON_SOURCE_PATH_INVALID");
      let real: string;
      try { real = fs.realpathSync(candidate); }
      catch { canonFail("CANON_SOURCE_MISSING"); }
      if (!inside(root, real)) canonFail("CANON_SOURCE_PATH_INVALID");
      const key = process.platform === "win32" ? real.toLowerCase() : real;
      if (realPaths.has(key)) canonFail("CANON_DUPLICATE_SOURCE");
      realPaths.add(key);
      let bytes: Buffer;
      const descriptor = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const before = fs.fstatSync(descriptor);
        if (!before.isFile()) canonFail("CANON_SOURCE_PATH_INVALID");
        if (before.size > MAX_DOCUMENT_BYTES || totalSourceBytes + before.size > MAX_TOTAL_SOURCE_BYTES) {
          canonFail("CANON_SOURCE_LIMIT");
        }
        // Bound the allocation even if a file grows after fstat; still hash every original byte.
        const buffer = Buffer.allocUnsafe(before.size + 1);
        let length = 0;
        while (length < buffer.length) {
          const count = fs.readSync(descriptor, buffer, length, buffer.length - length, null);
          if (!count) break;
          length += count;
        }
        bytes = buffer.subarray(0, length);
        const after = fs.fstatSync(descriptor);
        if (before.size !== after.size || bytes.length !== before.size || before.mtimeMs !== after.mtimeMs
          || fs.realpathSync(candidate) !== real) canonFail("CANON_SOURCE_CHANGED");
        totalSourceBytes += bytes.length;
      } finally { fs.closeSync(descriptor); }
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (hash !== document.sha256) canonFail("CANON_SOURCE_CHANGED");
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { canonFail("CANON_SOURCE_ENCODING_INVALID"); }
      // Hash raw bytes; normalize only extracted evidence. A final newline is not an extra source line.
      text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
      const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
      documents.set(document.id, { lines, hash });
    }
    const evidence = new Map<string, ResolvedCanonEvidence>();
    const evidenceTextHashes: Record<string, string> = Object.create(null);
    for (const item of detached.evidence) {
      const document = documents.get(item.source.documentId)!;
      if (item.source.endLine > document.lines.length) canonFail("CANON_SOURCE_BOUNDS");
      const resolved = {
        ...item,
        text: document.lines.slice(item.source.startLine - 1, item.source.endLine).join("\n"),
        sourceHash: document.hash,
      };
      evidence.set(item.id, resolved);
      evidenceTextHashes[item.id] = createHash("sha256").update(resolved.text).digest("hex");
    }
    // These names are explicit reviewer-approved bindings, not inferred speaker identities.
    // Ground each binding only in this seed's already validated, subject-visible source spans.
    for (const seed of detached.seeds) {
      for (const name of seed.selfNames ?? []) {
        if (!seed.evidenceIds.some(id => evidence.get(id)!.text.includes(name))) canonFail("CANON_SEED_SELF_NAME_UNGROUNDED");
      }
    }
    validateOutcomeVisibility(detached, evidence);
    for (const resolved of evidence.values()) deepFreeze(resolved);
    return Object.freeze({
      manifest: deepFreeze(detached),
      manifestHash: createHash("sha256").update(canonJson(detached)).digest("hex"),
      evidence,
      evidenceTextHashes: Object.freeze(evidenceTextHashes),
    });
  } catch (error) {
    if (error instanceof CanonExperienceError) throw error;
    throw new CanonExperienceError("CANON_SOURCE_IO_FAILED");
  }
}
