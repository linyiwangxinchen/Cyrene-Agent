import type { LifeSketch } from "./life-sketch";

/** Private, local digital life. Independent from the read-only story and the send budget. */
export interface LifePolicy {
  enabled: boolean;
  automatic: boolean;
  /** Previously accepted, local private pairs only. No channel, group or Work data. */
  includeConversations: boolean;
  dailyCalls: number;
  intervalMinutes: number;
  startHour: number;
  endHour: number;
}

export const DEFAULT_LIFE_POLICY: Readonly<LifePolicy> = Object.freeze({
  enabled: false, automatic: false, includeConversations: false,
  dailyCalls: 3, intervalMinutes: 120, startHour: 9, endHour: 22,
});

export const LIFE_LIMITS=Object.freeze({works:512,editions:120,readings:24});

export type LifeReach = "private" | "talk" | "offer";
export type LifeState = "open" | "resting" | "finished";
export type LifeActionKind = "wonder" | "read" | "write" | "pattern" | "score" | "draw" | "sketch" | "keep" | "revisit" | "reread" | "pause" | "finish" | "rest" | "look";
export type LifeCreation =
  | LifeSketch
  | { type: "text"; text: string }
  | { type: "pattern"; palette: string[]; seed: string; rule: number; rows: string[]; counts: number[] }
  | { type: "score"; melody: string; bpm: number; beats: number; rests: number }
  | { type: "draw"; cards: string[]; picks: number[] }
  | { type: "reading"; title: string; excerpt: string; source: "library" | "reader" };

export interface LifeEdition {
  id: string;
  at: number;
  by: "her" | "owner";
  /** Owner additions are kept beside her original. */
  kind: Exclude<LifeActionKind, "rest" | "look"> | "reply";
  note: string;
  next?: string;
  creation?: LifeCreation;
  /** Independent result, first available after she has tried the material. */
  observation?: { label:string; text:string };
  /** The page being checked. The observing visit may be later. */
  checkedEdition?: string;
  /** A tentative technique from looking back at her own work. Never a persona instruction. */
  method?: string;
  trial?: { from:string; response:"used" | "changed" | "declined" };
  /** Earliest passive return to this work. Does not schedule any job or authorize another call. */
  setAsideUntil?: number;
  reach: LifeReach;
  /** Only the new observation can be shared. Unreleased earlier prose stays off the chat surface. */
  bodyPrivate?: true;
  basedOn?: string;
}
/** A separate annotation. Neither the old episode nor the two later versions can be changed by it. */
export interface LifeRereading {
  episode: string;
  title: string;
  perspective: string;
  page: number;
  lines: string;
  evidence: string;
  workId: string;
  editions: [string,string];
}
export interface LifeWork {
  id: string;
  title: string;
  state: LifeState;
  createdAt: number;
  changedAt: number;
  /** A conversation-derived work stays in its own verified private conversation. */
  origin: "self" | "conversation" | "reader" | "story";
  rereading?: LifeRereading;
  /** A chat response or a note pinned by the owner can start an independent offshoot. */
  responseTo?: {workId:string;editionId:string};
  /** A quiet look changes neither the edition nor the permission to talk about it. */
  glance?: { at:number; editionId:string; count:number };
  withdrawn?: boolean;
  editions: LifeEdition[];
}
export interface LifeReading { id: string; title: string; text: string; at: number }
/** A deliberate invitation is one chance to look, never an instruction to agree or a future job. */
export type LifeInvitation = { workId:string; editionId:string } | { readingId:string };

/** All rows are short, so a question about the bottom of a pattern is answerable too. */
export function patternFacts(pattern:Extract<LifeCreation,{type:"pattern"}>){
  const occupied=pattern.rows.map(row=>row.replace(/0/g,"").length);
  const spans=pattern.rows.map(row=>row.replace(/^0+|0+$/gu,"").length);
  const middle=occupied.slice(1,-1);
  // A title or prediction can describe an earlier version. Count the current rows independently.
  const ends="首行 "+occupied[0]+" 格，末行 "+occupied.at(-1)+" 格。";
  const lo=Math.min(...middle),hi=Math.max(...middle);
  const between=lo===hi?"中间每行都是 "+lo+" 格。":"中间各行最少 "+lo+" 格，最多 "+hi+" 格。";
  return {按行非底色格数:occupied,按行从左至右首末非底色间宽度含两端:spans,本版实测非底色:ends+between};
}

/** Counting rests across the piece and at the end are two different questions. */
export function scoreFacts(melody:string){
  const positions=[...melody].flatMap((n,i)=>n==="0"?[i+1]:[]);
  const ending=melody.match(/0+$/u)?.[0]?.length??0;
  return {第几拍休止:positions,末尾连续休止拍数:ending,最后四拍:melody.slice(-4).split("").join(" ")};
}
export type LifeOutcome = "saved" | "look" | "rest" | "invalid" | "failed" | "interrupted" | "unchanged" | "capacity";
export type LifeBlocked = "disabled" | "automatic_off" | "privacy" | "memory" | "busy" | "locked" |
  "battery" | "quiet" | "waiting" | "budget" | "no_model" | "unavailable" | "capacity";
export interface LifeDeskView {
  revision: number;
  policy: LifePolicy;
  model?: string;
  today: number;
  waitingUntil?: number;
  running: boolean;
  storyRecall?: boolean;
  blocked?: LifeBlocked;
  manualBlocked?: LifeBlocked;
  last?: { at: number; outcome: LifeOutcome };
  workCount: number;
  readingCount: number;
  /** Deliberate access only. The normal settings view contains no free text from the desk. */
  works?: LifeWork[];
  readings?: LifeReading[];
}
export type LifeDeskCommand = { revision: number } & (
  | { type: "configure"; patch: Partial<LifePolicy> }
  | { type: "step"; invitation?: LifeInvitation }
  | { type: "stop" }
  | { type: "add_reading"; title: string; text: string }
  | { type: "reply"; workId: string; editionId: string; text: string }
  | { type: "withdraw"; workId: string }
  | { type: "remove"; id: string }
  | { type: "clear" }
);
export interface LifeDeskResult {
  view: LifeDeskView;
  outcome?: LifeOutcome;
  error?: LifeBlocked | "invalid" | "stale" | "missing";
}
/** An opaque pointer in one settled desktop reply. No notebook text travels with it. */
export type LifePageReference = { kind:"life-page"; conversationId:string; pageId:string; userTurnId?:never };
export interface SharedLifePage {
  title?:string;
  at:number;
  creation:Exclude<LifeCreation,{type:"reading"}>;
}
export interface PersonalLifeApi {
  getSharedLifePage?(reference:LifePageReference):Promise<SharedLifePage|null>;
  getPersonalLife?(open?: boolean): Promise<LifeDeskView | null>;
  changePersonalLife?(command: LifeDeskCommand): Promise<LifeDeskResult>;
}
