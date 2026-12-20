import fs from "node:fs";
import path from "node:path";
import {
  createDefaultXilianWorldData,
  getXilianLocation,
  getXilianTimeBlock,
  XILIAN_DEFAULT_GOALS,
  XILIAN_LOCATIONS,
  type XilianLifeArtifactContext,
  type XilianLifeArtifactKind,
  type XilianLifeArtifactStatus,
  type XilianDiaryEntry,
  type XilianTimelineEvent,
  type XilianWorldData,
  type XilianWorldState,
} from "../../shared/xilian-world";
import { getXilianDateKey, reconcileXilianWorld, type XilianCompanionSignals } from "./schedule";
import { AMPHOREUS_LOCATIONS } from "../../shared/amphoreus-canon";
import { StoryReader } from "../amphoreus-world/story";
import type { AmphoreusState } from "../../shared/amphoreus-world";
import { amphoreusView, createAmphoreusState, reconcileAmphoreus } from "../amphoreus-world/engine";
import { FutureWorldVersion, readAmphoreusState } from "../amphoreus-world/narrative";
import { archiveWorld, hasArchivedWorldEntry, queryHistory } from "../amphoreus-world/archive";
import { personalIntentionId, planPersonalIntention, type PersonalIntentionInput } from "../amphoreus-world/personal-life";
import type { WorldHistoryQuery } from "../../shared/amphoreus-world";

const MAX_TIMELINE_EVENTS = 2_000;
const MAX_ARTIFACTS = 500;

export interface XilianWorldAdvanceInput {
  now?: number;
  timezone?: string;
  companion?: XilianCompanionSignals;
}

export interface XilianTimelineQuery {
  dateKey?: string;
  from?: number;
  to?: number;
  limit?: number;
  order?: "asc" | "desc";
}

export interface XilianArtifactClaimInput {
  eventId: string;
  kind: XilianLifeArtifactKind;
  promptFingerprint: string;
  now?: number;
}

export interface XilianArtifactResult {
  imageModel?: string;
  outputPath?: string;
  now?: number;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validDateKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function validNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isArtifactKind(value: unknown): value is XilianLifeArtifactKind {
  return value === "selfie" || value === "note" || value === "song" || value === "question";
}

function isArtifactStatus(value: unknown): value is XilianLifeArtifactStatus {
  return value === "planned" || value === "generating" || value === "generated" || value === "failed";
}

function normalizeArtifact(value: unknown): XilianLifeArtifactContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<XilianLifeArtifactContext>;
  if (typeof raw.id !== "string" || typeof raw.eventId !== "string" || !isArtifactKind(raw.kind)) return null;
  if (!isArtifactStatus(raw.status)) return null;
  return {
    id: raw.id.slice(0, 200),
    eventId: raw.eventId.slice(0, 200),
    kind: raw.kind,
    createdAt: validNumber(raw.createdAt, 0),
    updatedAt: validNumber(raw.updatedAt, validNumber(raw.createdAt, 0)),
    promptFingerprint: typeof raw.promptFingerprint === "string" ? raw.promptFingerprint.slice(0, 200) : "",
    ...(typeof raw.imageModel === "string" ? { imageModel: raw.imageModel.slice(0, 200) } : {}),
    ...(typeof raw.outputPath === "string" ? { outputPath: raw.outputPath.slice(0, 2_000) } : {}),
    status: raw.status,
    ...(raw.errorClass === "auth" || raw.errorClass === "parameter" || raw.errorClass === "network" || raw.errorClass === "timeout" || raw.errorClass === "parse" || raw.errorClass === "unknown"
      ? { errorClass: raw.errorClass }
      : {}),
  };
}

function normalizeEvent(value: unknown): XilianTimelineEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<XilianTimelineEvent>;
  if (typeof raw.id !== "string" || typeof raw.dateKey !== "string" || !validDateKey(raw.dateKey)) return null;
  if (typeof raw.slotId !== "string" || (raw.slotId !== "amphoreus" && !getXilianTimeBlock(raw.slotId))) return null;
  if (typeof raw.locationId !== "string" || !getXilianLocation(raw.locationId)) return null;
  const activityKinds = ["work", "study", "game", "rest", "explore", "social", "maintenance", "travel"] as const;
  const statuses = ["planned", "active", "completed", "interrupted"] as const;
  const visibilities = ["private", "shareable", "shared"] as const;
  const sources = ["simulated_world", "plugin_observation", "user_interaction"] as const;
  if (!activityKinds.includes(raw.activityKind as typeof activityKinds[number])) return null;
  if (!statuses.includes(raw.status as typeof statuses[number])) return null;
  if (!visibilities.includes(raw.visibility as typeof visibilities[number])) return null;
  if (!sources.includes(raw.source as typeof sources[number])) return null;
  return {
    id: raw.id.slice(0, 200),
    dateKey: raw.dateKey,
    slotId: raw.slotId.slice(0, 80),
    occurredAt: validNumber(raw.occurredAt, 0),
    locationId: raw.locationId,
    activityKind: raw.activityKind as XilianTimelineEvent["activityKind"],
    activityTitle: typeof raw.activityTitle === "string" ? raw.activityTitle.slice(0, 300) : "昔涟完成了一件小事",
    summary: typeof raw.summary === "string" ? raw.summary.slice(0, 1_000) : "",
    ...(typeof raw.detail === "string" ? { detail: raw.detail.slice(0, 1_000) } : {}),
    ...(typeof raw.outcome === "string" ? { outcome: raw.outcome.slice(0, 500) } : {}),
    ...(typeof raw.diaryText === "string" ? { diaryText: raw.diaryText.slice(0, 1_200) } : {}),
    ...(Array.isArray(raw.participants) ? { participants: raw.participants.filter((item): item is string => typeof item === "string").slice(0, 8).map(item => item.slice(0, 100)) } : {}),
    ...(Array.isArray(raw.memoryTags) ? { memoryTags: raw.memoryTags.filter((item): item is string => typeof item === "string").slice(0, 12).map(item => item.slice(0, 80)) } : {}),
    mood: typeof raw.mood === "string" ? raw.mood.slice(0, 200) : "平稳",
    energyAfter: clamp(validNumber(raw.energyAfter, 50)),
    ...(typeof raw.goalId === "string" ? { goalId: raw.goalId.slice(0, 100) } : {}),
    status: raw.status as XilianTimelineEvent["status"],
    visibility: raw.visibility as XilianTimelineEvent["visibility"],
    source: raw.source as XilianTimelineEvent["source"],
    ...(typeof raw.previousEventId === "string" ? { previousEventId: raw.previousEventId.slice(0, 200) } : {}),
    ...(typeof raw.nextEventId === "string" ? { nextEventId: raw.nextEventId.slice(0, 200) } : {}),
  };
}

function normalizeDiary(value: unknown): XilianDiaryEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<XilianDiaryEntry>;
  if (typeof raw.id !== "string" || typeof raw.eventId !== "string" || typeof raw.dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.dateKey)) return null;
  if (typeof raw.locationId !== "string" || !getXilianLocation(raw.locationId)) return null;
  const visibility = raw.visibility === "private" || raw.visibility === "shared" ? raw.visibility : "shareable";
  const source = raw.source === "user_interaction" ? "user_interaction" : "life_event";
  return {
    id: raw.id.slice(0, 200),
    eventId: raw.eventId.slice(0, 200),
    dateKey: raw.dateKey,
    writtenAt: validNumber(raw.writtenAt, 0),
    title: typeof raw.title === "string" ? raw.title.slice(0, 200) : "涟宝的小日记",
    text: typeof raw.text === "string" ? raw.text.slice(0, 1_500) : "",
    mood: typeof raw.mood === "string" ? raw.mood.slice(0, 200) : "平稳",
    locationId: raw.locationId,
    visibility,
    source,
  };
}

function normalizeGoal(value: unknown, fallback: typeof XILIAN_DEFAULT_GOALS[number], now: number) {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<XilianWorldState["goals"][number]> : {};
  const progress = clamp(validNumber(raw.progress, 0), 0, fallback.target);
  const stage = raw.stage === "paused" ? "paused" : progress >= fallback.target || raw.stage === "completed" ? "completed" : "active";
  return {
    id: fallback.id,
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.slice(0, 200) : fallback.title,
    description: typeof raw.description === "string" && raw.description.trim() ? raw.description.slice(0, 500) : fallback.description,
    stage,
    progress,
    target: fallback.target,
    importance: clamp(validNumber(raw.importance, fallback.importance)),
    startedAt: validNumber(raw.startedAt, now),
    updatedAt: validNumber(raw.updatedAt, now),
  } as XilianWorldState["goals"][number];
}

function diaryEntryForEvent(event: XilianTimelineEvent): XilianDiaryEntry | null {
  if (event.status !== "completed" || !event.diaryText) return null;
  return {
    id: `diary:${event.id}`,
    eventId: event.id,
    dateKey: event.dateKey,
    writtenAt: event.occurredAt,
    title: event.activityTitle,
    text: event.diaryText,
    mood: event.mood,
    locationId: event.locationId,
    visibility: event.visibility,
    source: event.source === "user_interaction" ? "user_interaction" : "life_event",
  };
}

function normalizeState(value: unknown, dateKey: string, now: number): XilianWorldState {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Partial<XilianWorldState> : {};
  const fallback = createDefaultXilianWorldData(dateKey, now).state;
  const goals = XILIAN_DEFAULT_GOALS.map((goal, index) => normalizeGoal(Array.isArray(raw.goals) ? raw.goals[index] : undefined, goal, now));
  const currentActivity = normalizeEvent(raw.currentActivity);
  const nextPlannedEvent = normalizeEvent(raw.nextPlannedEvent);
  return {
    version: 1,
    worldDate: validDateKey(raw.worldDate) ? raw.worldDate : fallback.worldDate,
    seasonId: typeof raw.seasonId === "string" ? raw.seasonId.slice(0, 80) : fallback.seasonId,
    dayIndex: Math.max(1, Math.floor(validNumber(raw.dayIndex, fallback.dayIndex))),
    currentLocationId: typeof raw.currentLocationId === "string" && getXilianLocation(raw.currentLocationId) ? raw.currentLocationId : fallback.currentLocationId,
    ...(currentActivity ? { currentActivity } : {}),
    activeArcId: raw.activeArcId === "echo" || raw.activeArcId === "voyage" ? raw.activeArcId : "lighting",
    goals,
    recentEventIds: Array.isArray(raw.recentEventIds) ? raw.recentEventIds.filter((item): item is string => typeof item === "string").slice(-24) : [],
    ...(nextPlannedEvent ? { nextPlannedEvent } : {}),
    revision: Math.max(1, Math.floor(validNumber(raw.revision, fallback.revision))),
  };
}

function normalizeData(value: unknown, dateKey: string, now: number): XilianWorldData {
  const fallback = createDefaultXilianWorldData(dateKey, now);
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  const raw = value as Partial<XilianWorldData>;
  if (typeof raw.version === "number" && raw.version > 3) throw new FutureWorldVersion();
  const timeline = Array.isArray(raw.timeline)
    ? raw.timeline.map(normalizeEvent).filter((event): event is XilianTimelineEvent => Boolean(event)).slice(-MAX_TIMELINE_EVENTS)
    : [];
  const diary = Array.isArray(raw.diary)
    ? raw.diary.map(normalizeDiary).filter((entry): entry is XilianDiaryEntry => Boolean(entry)).slice(-MAX_TIMELINE_EVENTS)
    : [];
  const artifacts = Array.isArray(raw.artifacts)
    ? raw.artifacts.map(normalizeArtifact).filter((artifact): artifact is XilianLifeArtifactContext => Boolean(artifact)).slice(-MAX_ARTIFACTS)
    : [];
  return {
    version: raw.version === 3 ? 3 : 2,
    ...(raw.version === 3 ? { amphoreus: readAmphoreusState(raw.amphoreus, now) } : {}),
    state: normalizeState(raw.state, dateKey, now),
    timeline,
    diary,
    artifacts,
    revision: Math.max(1, Math.floor(validNumber(raw.revision, fallback.revision))),
  };
}

function systemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export class XilianWorldStore {
  private cached?: { signature: { mtimeMs: number; size: number } | null; dateKey: string; data: XilianWorldData };
  private worldTime?: { now: number; timezone: string };

  constructor(private readonly filePath: string, private readonly now: () => number = Date.now,
    readonly story?: StoryReader) {}

  private fileSignature(): { mtimeMs: number; size: number } | null {
    try {
      const info = fs.statSync(this.filePath);
      return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : null;
    } catch (error) {
      if (path.basename(this.filePath) === "amphoreus-world.json" && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return null;
    }
  }

  private backupCorruptFile(): void {
    try {
      const backup = `${this.filePath}.corrupt-${Date.now()}.json`;
      fs.copyFileSync(this.filePath, backup, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (path.basename(this.filePath) === "amphoreus-world.json") throw error;
      // A corrupt backup is best effort; the safe default still keeps runtime alive.
    }
  }

  private readData(): XilianWorldData {
    if (this.story) return this.story.data(this.worldTime?.now ?? this.now(), this.worldTime?.timezone ?? systemTimezone());
    const at = this.now();
    const dateKey = getXilianDateKey(new Date(at), systemTimezone());
    const signature = this.fileSignature();
    if (this.cached && this.cached.dateKey === dateKey && this.cached.signature?.mtimeMs === signature?.mtimeMs && this.cached.signature?.size === signature?.size) return clone(this.cached.data);
    if (!signature) {
      const fallback = createDefaultXilianWorldData(dateKey, at);
      if (path.basename(this.filePath) === "amphoreus-world.json") {
        const legacy = path.join(path.dirname(this.filePath), "xilian-world.json");
        let migrated = fallback;
        if (fs.existsSync(legacy)) {
          try { migrated = normalizeData(JSON.parse(fs.readFileSync(legacy, "utf8")), dateKey, at); }
          catch (error) {
            if (error instanceof FutureWorldVersion) throw error;
            fs.copyFileSync(legacy, `${legacy}.corrupt-${at}.json`, fs.constants.COPYFILE_EXCL);
          }
        }
        migrated.version = 3;
        migrated.amphoreus = createAmphoreusState(at);
        migrated.timeline = migrated.timeline.map((event) => event.source === "simulated_world" && (event.status === "active" || event.status === "planned") ? { ...event, status: "interrupted" } : event);
        this.writeData(migrated);
        return migrated;
      }
      this.cached = { signature: null, dateKey, data: clone(fallback) };
      return fallback;
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (path.basename(this.filePath) === "amphoreus-world.json") {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid world document");
        const document = raw as Partial<XilianWorldData>;
        if (document.version === 3 && !document.amphoreus) throw new Error("Missing world state");
      }
      const data = normalizeData(raw, dateKey, at);
      const oldSchema = (raw as { amphoreus?: { schema?: number } }).amphoreus?.schema;
      if (path.basename(this.filePath) === "amphoreus-world.json" && (oldSchema === 1 || oldSchema === 2)) {
        const backup = `${this.filePath}.schema${oldSchema}-backup.json`;
        if (!fs.existsSync(backup)) fs.copyFileSync(this.filePath, backup, fs.constants.COPYFILE_EXCL);
        this.writeData(data);
        return data;
      }
      this.cached = { signature, dateKey, data: clone(data) };
      return data;
    } catch (error) {
      if (error instanceof FutureWorldVersion) throw error;
      if (path.basename(this.filePath) === "amphoreus-world.json" && (error as NodeJS.ErrnoException).code) throw error;
      this.backupCorruptFile();
      const fallback = createDefaultXilianWorldData(dateKey, at);
      try { this.writeData(fallback); } catch (writeError) {
        if (path.basename(this.filePath) === "amphoreus-world.json") throw writeError;
        /* Legacy callers keep their in-memory safe default. */
      }
      this.cached = { signature: this.fileSignature(), dateKey, data: clone(fallback) };
      return fallback;
    }
  }

  private writeData(data: XilianWorldData): void {
    if (this.story) throw new Error("剧情档案只读");
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    const full = `${JSON.stringify(data, null, 2)}\n`;
    fs.writeFileSync(temporary, full, "utf8");
    fs.renameSync(temporary, this.filePath);
    this.cached = { signature: this.fileSignature(), dateKey: getXilianDateKey(new Date(this.now()), systemTimezone()), data: clone(data) };
    // The complete snapshot is authoritative. Archive cannot publish uncommitted facts.
    // If archive/compaction fails, the full snapshot remains recoverable and replay is idempotent.
    if (data.amphoreus) {
      archiveWorld(path.join(path.dirname(this.filePath), "amphoreus-history.sqlite"), data.amphoreus);
      const compact = `${JSON.stringify(data, null, 2)}\n`;
      if (compact !== full) {
        fs.writeFileSync(temporary, compact, "utf8"); fs.renameSync(temporary, this.filePath);
        this.cached = { signature: this.fileSignature(), dateKey: getXilianDateKey(new Date(this.now()), systemTimezone()), data: clone(data) };
      }
    }
  }

  private save(data: XilianWorldData): void {
    data.revision += 1;
    this.writeData(data);
  }

  readDataSnapshot(): XilianWorldData {
    return clone(this.readData());
  }

  readSnapshot(): XilianWorldState {
    return clone(this.readData().state);
  }

  advance(input: XilianWorldAdvanceInput = {}): XilianWorldState {
    const at = input.now ?? this.now();
    const timezone = input.timezone || systemTimezone();
    if (this.story) {
      this.worldTime = { now: at, timezone };
      return this.story.data(at, timezone).state;
    }
    const data = this.readData();
    if (data.version === 3 || path.basename(this.filePath) === "amphoreus-world.json") {
      this.worldTime = { now: at, timezone };
      const before = JSON.stringify(data);
      reconcileAmphoreus(data, at, timezone);
      if (before !== JSON.stringify(data)) this.save(data);
      return clone(data.state);
    }
    const result = reconcileXilianWorld({ state: data.state, timeline: data.timeline, now: at, timezone, companion: input.companion });
    if (!result.changed) return clone(data.state);
    const byId = new Map(data.timeline.map((event) => [event.id, event]));
    for (const event of result.events) byId.set(event.id, event);
    data.timeline = [...byId.values()].sort((a, b) => a.occurredAt - b.occurredAt).slice(-MAX_TIMELINE_EVENTS);
    const diaryById = new Map(data.diary.map((entry) => [entry.id, entry]));
    for (const event of result.events) {
      const entry = diaryEntryForEvent(event);
      if (entry) diaryById.set(entry.id, entry);
    }
    data.diary = [...diaryById.values()].sort((a, b) => a.writtenAt - b.writtenAt).slice(-MAX_TIMELINE_EVENTS);
    data.state = result.state;
    this.save(data);
    return clone(data.state);
  }

  appendEvent(event: XilianTimelineEvent): XilianTimelineEvent {
    const data = this.readData();
    const existing = data.timeline.find((candidate) => candidate.id === event.id);
    if (existing) return clone(existing);
    data.timeline = [...data.timeline, clone(event)].sort((a, b) => a.occurredAt - b.occurredAt).slice(-MAX_TIMELINE_EVENTS);
    const entry = diaryEntryForEvent(event);
    if (entry) data.diary = [...data.diary.filter((candidate) => candidate.id !== entry.id), entry].sort((a, b) => a.writtenAt - b.writtenAt).slice(-MAX_TIMELINE_EVENTS);
    data.state = { ...data.state, recentEventIds: [...new Set([...data.state.recentEventIds, event.id])].slice(-24), revision: data.state.revision + 1 };
    this.save(data);
    return clone(event);
  }

  getEvent(eventId: string): XilianTimelineEvent | undefined {
    const event = this.readData().timeline.find((candidate) => candidate.id === eventId);
    return event ? clone(event) : undefined;
  }

  queryTimeline(query: XilianTimelineQuery = {}): XilianTimelineEvent[] {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    const filtered = this.readData().timeline.filter((event) => {
      if (query.dateKey && event.dateKey !== query.dateKey) return false;
      if (typeof query.from === "number" && event.occurredAt < query.from) return false;
      if (typeof query.to === "number" && event.occurredAt > query.to) return false;
      return true;
    }).sort((a, b) => query.order === "asc" ? a.occurredAt - b.occurredAt : b.occurredAt - a.occurredAt);
    return clone(filtered.slice(0, limit));
  }

  queryDiary(query: { dateKey?: string; limit?: number; order?: "asc" | "desc" } = {}): XilianDiaryEntry[] {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    const filtered = this.readData().diary.filter((entry) => !query.dateKey || entry.dateKey === query.dateKey)
      .sort((a, b) => query.order === "asc" ? a.writtenAt - b.writtenAt : b.writtenAt - a.writtenAt);
    return clone(filtered.slice(0, limit));
  }

  worldView(input: { dateKey?: string; limit?: number } = {}): import("../../shared/xilian-world").XilianWorldView {
    const data = this.readData();
    if (this.story) return {
      state: data.state, timeline: [], diary: [], artifacts: [], locations: [],
      amphoreus: this.story.view(this.worldTime?.now ?? this.now(), this.worldTime?.timezone ?? systemTimezone()),
    };
    const dateKey = input.dateKey ?? data.state.worldDate;
    const artifactLimit = Math.max(1, Math.min(200, Math.floor(Number.isFinite(input.limit) ? input.limit! : 50)));
    return {
      state: clone(data.state),
      timeline: data.timeline.filter((event) => event.dateKey === dateKey).sort((a, b) => a.occurredAt - b.occurredAt).slice(0, artifactLimit),
      diary: data.diary.filter((entry) => data.amphoreus || entry.dateKey === dateKey).sort((a, b) => data.amphoreus ? b.writtenAt - a.writtenAt : a.writtenAt - b.writtenAt).slice(0, artifactLimit),
      artifacts: data.artifacts.slice(-artifactLimit).reverse().map((artifact) => {
        const safe = { ...artifact };
        delete safe.outputPath;
        return safe;
      }),
      locations: data.amphoreus ? AMPHOREUS_LOCATIONS : XILIAN_LOCATIONS,
      ...(data.amphoreus ? { amphoreus: clone(amphoreusView(data.amphoreus, this.worldTime?.now ?? this.now(), this.worldTime?.timezone ?? systemTimezone())) } : {}),
    };
  }

  /** Synchronous read/modify/write; async model calls must happen outside this transaction. */
  updateAmphoreus(update: (world: AmphoreusState) => boolean): void {
    if (this.story) return;
    const data = this.readData();
    if (!data.amphoreus) data.amphoreus = createAmphoreusState(this.now());
    if (update(data.amphoreus)) {
      const retained = new Set(data.amphoreus.days.flatMap((day) => day.events.map((event) => event.id)));
      data.amphoreus.appliedEventIds = [...new Set(data.amphoreus.appliedEventIds)].filter((id) => retained.has(id));
      data.version = 3; this.save(data);
    }
  }

  /** A caller must explicitly supply a structured suggestion; chat is not auto-executed. */
  addPersonalIntention(input: PersonalIntentionInput) {
    let result: import("../../shared/amphoreus-world").PersonalAction | undefined;
    this.updateAmphoreus((world) => {
      const id = personalIntentionId(input);
      if (!world.personalActions.some((action) => action.id === id) && hasArchivedWorldEntry(path.join(path.dirname(this.filePath), "amphoreus-history.sqlite"), id)) return false;
      const count = world.personalActions.length;
      result = planPersonalIntention(world, input, Math.max(this.now(), world.lastReconciledAt), this.worldTime?.timezone ?? systemTimezone());
      if (world.personalActions.length === count) return false;
      world.revision++; return true;
    });
    return result ? clone(result) : undefined;
  }

  listPersonalSuggestions(conversationId: string) {
    const actions = this.readData().amphoreus?.personalActions ?? [];
    return clone(actions.filter((action) => action.origin === "user_suggestion" && action.conversationId === conversationId)
      .slice(-30).reverse());
  }

  withdrawPersonalSuggestion(conversationId: string, actionId: string) {
    let result: import("../../shared/amphoreus-world").PersonalAction | undefined;
    this.updateAmphoreus((world) => {
      result = world.personalActions.find((action) => action.id === actionId
        && action.origin === "user_suggestion" && action.conversationId === conversationId);
      const now = Math.max(this.now(), world.lastReconciledAt);
      if (result?.status !== "planned" || result.startsAt <= now) return false;
      result.status = "interrupted";
      result.reason = "建议已撤回，没有开始这件小事。";
      result.resolvedAt = now;
      result.version++;
      world.revision++;
      return true;
    });
    return result ? clone(result) : null;
  }

  queryWorldHistory(input: WorldHistoryQuery = {}) {
    if (this.story) return { entries: [] };
    this.readData();
    return queryHistory(path.join(path.dirname(this.filePath), "amphoreus-history.sqlite"), input);
  }

  readWorldArtifact(id: string): { dataUrl: string } | null {
    if (typeof id !== "string" || id.length > 200) throw new Error("Invalid artifact");
    const artifact = this.readData().artifacts.find((item) => item.id === id && item.status === "generated");
    if (!artifact?.outputPath) return null;
    try {
      const root = fs.realpathSync(path.dirname(this.filePath)), file = fs.realpathSync(artifact.outputPath);
      const relative = path.relative(root, file);
      if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) return null;
      const stat = fs.statSync(file); if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
      const bytes = fs.readFileSync(file);
      const mime = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg" : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP" ? "image/webp" : undefined;
      return mime ? { dataUrl: `data:${mime};base64,${bytes.toString("base64")}` } : null;
    } catch { return null; }
  }

  listArtifacts(input: { eventId?: string; kind?: XilianLifeArtifactKind; limit?: number } = {}): XilianLifeArtifactContext[] {
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    const artifacts = this.readData().artifacts.filter((artifact) => (!input.eventId || artifact.eventId === input.eventId) && (!input.kind || artifact.kind === input.kind));
    return clone(artifacts.slice(-limit).reverse());
  }

  claimArtifact(input: XilianArtifactClaimInput): XilianLifeArtifactContext | null {
    const now = input.now ?? this.now();
    const data = this.readData();
    if (!data.timeline.some((event) => event.id === input.eventId)) return null;
    const id = `xilian-artifact:${input.eventId}:${input.kind}`;
    const existing = data.artifacts.find((artifact) => artifact.id === id);
    if (existing && existing.status !== "failed") return clone(existing);
    const next: XilianLifeArtifactContext = existing
      ? { ...existing, promptFingerprint: input.promptFingerprint.slice(0, 200), updatedAt: now, status: "planned", errorClass: undefined }
      : { id, eventId: input.eventId, kind: input.kind, createdAt: now, updatedAt: now, promptFingerprint: input.promptFingerprint.slice(0, 200), status: "planned" };
    data.artifacts = [...data.artifacts.filter((artifact) => artifact.id !== id), next].slice(-MAX_ARTIFACTS);
    this.save(data);
    return clone(next);
  }

  markArtifactGenerating(id: string, now = this.now()): XilianLifeArtifactContext | undefined {
    return this.updateArtifact(id, (artifact) => ({ ...artifact, status: "generating", updatedAt: now, errorClass: undefined }));
  }

  completeArtifact(id: string, input: XilianArtifactResult = {}): XilianLifeArtifactContext | undefined {
    const now = input.now ?? this.now();
    return this.updateArtifact(id, (artifact) => ({
      ...artifact,
      status: "generated",
      updatedAt: now,
      ...(input.imageModel ? { imageModel: input.imageModel.slice(0, 200) } : {}),
      ...(input.outputPath ? { outputPath: input.outputPath.slice(0, 2_000) } : {}),
      errorClass: undefined,
    }));
  }

  failArtifact(id: string, errorClass: NonNullable<XilianLifeArtifactContext["errorClass"]>, now = this.now()): XilianLifeArtifactContext | undefined {
    return this.updateArtifact(id, (artifact) => ({ ...artifact, status: "failed", errorClass, updatedAt: now }));
  }

  private updateArtifact(id: string, update: (artifact: XilianLifeArtifactContext) => XilianLifeArtifactContext): XilianLifeArtifactContext | undefined {
    const data = this.readData();
    const existing = data.artifacts.find((artifact) => artifact.id === id);
    if (!existing) return undefined;
    const next = update(existing);
    data.artifacts = data.artifacts.map((artifact) => artifact.id === id ? next : artifact);
    this.save(data);
    return clone(next);
  }
}

export function createXilianWorldStore(filePath: string): XilianWorldStore {
  return new XilianWorldStore(filePath);
}

const sharedStores = new Map<string, XilianWorldStore>();

/** Desktop and headless always read the story. Direct stores are for the legacy simulation sandbox. */
export function getSharedXilianWorldStore(filePath: string): XilianWorldStore {
  filePath = path.resolve(filePath);
  if (path.basename(filePath) === "xilian-world.json") filePath = path.join(path.dirname(filePath), "amphoreus-world.json");
  const existing = sharedStores.get(filePath);
  if (existing) return existing;
  const created = new XilianWorldStore(filePath, Date.now, new StoryReader(path.dirname(filePath)));
  sharedStores.set(filePath, created);
  return created;
}
