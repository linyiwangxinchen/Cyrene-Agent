/** Independent experiment data; never a user profile, relationship or official text rewrite. */
export type CanonLayer = "dialogue" | "narration" | "reported" | "memory-witness" | "imagined"
  | "message-record" | "community-description" | "unreviewed";
export type CanonAccess = "experienced" | "heard" | "inherited";

export interface CanonDocument {
  id: string;
  relativePath: string;
  sha256: string;
}

export interface CanonSourceRef {
  documentId: string;
  startLine: number;
  endLine: number;
}

/** Authored and reviewed alongside the source; names/colon syntax do not establish visibility. */
export interface CanonEvidence {
  id: string;
  source: CanonSourceRef;
  layer: CanonLayer;
  access: CanonAccess;
  visibleTo: string[];
  phase: string;
  memoryEpoch: string;
  knownAt: number;
  branchPath: Record<string, string>;
}

export interface CanonScene {
  id: string;
  order: number;
  phase: string;
  memoryEpoch: string;
  requires: string[];
  input: string[];
  outcome: string[];
}

export interface CanonSeed {
  phase: string;
  memoryEpoch: string;
  evidenceIds: string[];
  /** Explicit reviewed speaker binding for this phase; technical IDs do not name a character. */
  selfNames?: string[];
}

export interface CanonReplayManifest {
  schema: 1;
  id: string;
  subjectId: string;
  reviewed: true;
  documents: CanonDocument[];
  evidence: CanonEvidence[];
  seeds: CanonSeed[];
  scenes: CanonScene[];
}

export interface ResolvedCanonEvidence extends CanonEvidence {
  text: string;
  sourceHash: string;
}

export interface CanonObservation {
  text: string;
  evidenceIds: string[];
}

/** A single observed choice. Repetition is counted from distinct sources, never self-awarded. */
export const CANON_BEHAVIOR_FACETS = [
  "curiosity", "privacy", "play", "initiative", "promise", "independence", "care",
  "disagreement", "uncertainty", "loss", "story", "everyday", "other",
] as const;
export interface CanonBehavior extends CanonObservation {
  facet: typeof CANON_BEHAVIOR_FACETS[number];
  kind: "shown" | "change" | "exception";
  situation: string;
}

/** Generated understandings stay interpretations, even after being recalled many times. */
export interface CanonInterpretation {
  kind: "interpretation";
  impressions: CanonObservation[];
  openQuestions: string[];
  tendencies: CanonObservation[];
  /** Absent in v3. An empty array is a valid outcome. */
  behaviors?: CanonBehavior[];
}

export interface CanonExperienceEntry {
  sceneId: string;
  order: number;
  phase: string;
  memoryEpoch: string;
  evidenceIds: string[];
  interpretation: CanonInterpretation;
  /** Held-out response for evaluation only. Never evidence or a historical turn. */
  firstResponse?: CanonObservation;
  createdAt: string;
}

export interface CanonReplayState {
  schema: 1;
  revision: number;
  manifestHash: string;
  subjectId: string;
  branchSelections: Record<string, string>;
  entries: CanonExperienceEntry[];
}

export interface CanonGenerationRequest {
  stage: "react" | "assimilate";
  system: string;
  material: string;
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface CanonGenerationResult {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export type CanonGenerate = (request: CanonGenerationRequest) => Promise<CanonGenerationResult>;

export interface CanonReplayResult {
  status: "completed" | "limited" | "cancelled" | "failed";
  completedScenes: number;
  calls: number;
  state: CanonReplayState;
  errorCode?: string;
}

export class CanonExperienceError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "CanonExperienceError";
  }
}
