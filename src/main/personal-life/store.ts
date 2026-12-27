import { identify, maintain, schema, storage, volumes, MiB } from "./volumes";
import type { VolumePage, VolumeRequest } from "../../shared/personal-life";
import { isProfileSelection } from "../../shared/profile-selection";
import { randomInt } from "node:crypto";
import { validSketch } from "../../shared/life-sketch";
import type { LifeSourceRef } from "../../shared/companion-sources";
import { digest } from "./source";
import { projectDesk, statusOf, type DeskProjection, type DeskStatus } from "./projection";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_LIFE_POLICY, LIFE_LIMITS, type LifePolicy, type LifeInquiry, type LifeReading, type LifeWork, type LifeOutcome,
} from "../../shared/personal-life";

export { digest } from "./source";
export const roomKey = (channel: string, conversation: string) => digest("room", channel, conversation);
export const {works:MAX_WORKS,editions:MAX_EDITIONS,readings:MAX_READINGS}=LIFE_LIMITS;
export class LifeCapacityError extends Error {
  constructor(){super("PERSONAL_LIFE_CAPACITY");}
}
export const MINUTE = 60_000;
export const ATTEMPT_TTL = 3 * MINUTE;

export interface StoredWork extends LifeWork {
  /** Opaque dependency keys only. Never persist a second raw conversation here. */
  room?: string;
  sources: string[];
  withdrawn?: boolean;
}

export interface DeskData {
  version: 1;
  revision: number;
  steps: number;
  /** An installation-local ordering of the available material. Carries no preference. */
  offset: number;
  policy: LifePolicy;
  /** The user cannot widen consent retroactively. */
  conversationsFrom?: number;
  /** Same-room pointers. Dropped as soon as the last dependent work is removed. */
  references?: LifeSourceRef[];
  works: StoredWork[];
  inquiry?: LifeInquiry;
  press?: import("../../shared/little-press").PressBook;
  garden?: import("../../shared/tide-garden").TideGarden;
  ponderedAt?: number;
  readings: LifeReading[];
  /** These survive clear/delete, preventing retries and resets from minting a new budget. */
  attempts: { at: number; day: string }[];
  inFlight?: { id: string; at: number };
  last?: { at: number; outcome: LifeOutcome };
}

export function blankDesk(): DeskData {
  return { version: 1, revision: 0, steps: 0, offset:randomInt(65536), policy: { ...DEFAULT_LIFE_POLICY }, works: [], readings: [], attempts: [] };
}

export function validPolicy(value: unknown): value is LifePolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as LifePolicy;
  return Object.keys(p).every(k=>k==="modelSelection" || k==="pace" || k==="useWeather" || k==="studyReading" || k==="learnFromChoices" || k==="tideGarden" || k==="littlePress" || Object.hasOwn(DEFAULT_LIFE_POLICY,k)) &&
    (!Object.hasOwn(p,"modelSelection") || p.modelSelection===null || isProfileSelection(p.modelSelection)) &&
    (!Object.hasOwn(p,"pace") || p.pace==="natural" || p.pace==="compact") &&
    (!Object.hasOwn(p,"useWeather") || typeof p.useWeather==="boolean") &&
    (!Object.hasOwn(p,"littlePress") || typeof p.littlePress==="boolean") &&
    (!Object.hasOwn(p,"tideGarden") || typeof p.tideGarden==="boolean") &&
    (!Object.hasOwn(p,"learnFromChoices") || typeof p.learnFromChoices==="boolean") &&
    (!Object.hasOwn(p,"studyReading") || typeof p.studyReading==="boolean") &&
    [p.enabled, p.automatic, p.includeConversations].every(v => typeof v === "boolean") &&
    Number.isInteger(p.dailyCalls) && p.dailyCalls >= 1 && p.dailyCalls <= 24 &&
    Number.isInteger(p.intervalMinutes) && p.intervalMinutes >= 15 && p.intervalMinutes <= 1440 &&
    [p.startHour, p.endHour].every(h => Number.isInteger(h) && h >= 0 && h <= 23);
}

/** Single local document. A stale writer must never bring a withdrawn page back. */
export class LifeStore {
  private projection?:DeskProjection;
  private stamp?:string;
  private readonly active=new Set<AbortController>();
  constructor(readonly file: string) {}

  exists() { return fs.existsSync(this.file); }
  watch(controller: AbortController) { this.active.add(controller); }
  release(controller: AbortController) { this.active.delete(controller); }
  cancel() { for(const controller of this.active)controller.abort(); }

  private connect(write: boolean) {
    if (write) fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file, { readOnly: !write });
    try {
      db.exec("PRAGMA busy_timeout=1000");
      const version = db.prepare("PRAGMA user_version").get()!.user_version;
      if (version !== 0 && version !== 1 && version !== 2) throw new Error("PERSONAL_LIFE_VERSION");
      if (write) {
        db.exec("PRAGMA secure_delete=ON");
        if (version === 0) db.exec("CREATE TABLE IF NOT EXISTS desk(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL); PRAGMA user_version=1");
        db.exec("CREATE TABLE IF NOT EXISTS life_controls(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, policy TEXT NOT NULL)");
        if(version!==2){
          db.exec("BEGIN IMMEDIATE");
          if(version===1 && db.prepare("PRAGMA user_version").get()!.user_version===1){
            // Keep the exact old body inside the same owner-only DB. A failed
            // migration rolls back both the version and this recovery copy.
            this.load(db);
            db.exec("CREATE TABLE IF NOT EXISTS life_v1_recovery AS SELECT id,revision,body FROM desk");
            if(db.prepare("SELECT id,revision,body FROM desk EXCEPT SELECT id,revision,body FROM life_v1_recovery").get())
              throw Error("PERSONAL_LIFE_MIGRATION");
          }
          db.exec(schema+"PRAGMA user_version=2;COMMIT;");
        }
        if (process.platform !== "win32") fs.chmodSync(this.file, 0o600);
      }
      return db;
    } catch (error) { db.close(); throw error; }
  }

  private load(db: DatabaseSync): DeskData {
    const row = db.prepare("SELECT revision, body FROM desk WHERE id=1").get();
    if (!row) return blankDesk();
    const data = JSON.parse(String(row.body)) as DeskData;
    if(data && !Number.isSafeInteger(data.offset))data.offset=0;
    if (data?.version !== 1 || row.revision !== data.revision || !Number.isSafeInteger(data.steps) || !validPolicy(data.policy) ||
        !Array.isArray(data.readings) || !Array.isArray(data.works) || !Array.isArray(data.attempts) ||
        !data.works.every(w => Array.isArray(w.sources) && Array.isArray(w.editions) && w.editions.length &&
          w.editions.every(p=>p.creation?.type!=="sketch" || validSketch(p.creation.paper,p.creation.marks)) &&
          (w.origin === "self" ? !w.room && !w.sources.length :
            w.origin === "conversation" ? !!w.room && w.sources.length :
            w.origin === "story" ? !w.room && w.rereading && w.sources.length===1 && w.sources[0]===w.rereading.workId :
            w.origin === "reader" && !w.room && w.sources.length)))
      throw new Error("PERSONAL_LIFE_INVALID");
    return data;
  }

  volume(q:VolumeRequest):VolumePage|null {
    if(!q || !Number.isSafeInteger(q.revision) || !this.exists())return null;
    const db=this.connect(false);
    try{
      db.exec("BEGIN");
      if(db.prepare("PRAGMA user_version").get()?.user_version!==2 ||
        db.prepare("SELECT revision FROM desk WHERE id=1").get()?.revision!==q.revision)return null;
      return volumes(db,q);
    }finally{db.close()}
  }

  /** A legacy desk can already be at capacity before its first v2 write. */
  arrange(data:DeskData,zone:string):DeskData {
    if(data.inFlight || (data.works.length<480 && Buffer.byteLength(JSON.stringify(data))<14*MiB))return data;
    if(!data.works.some(w=>w.state==="finished" && w.origin==="self" && !w.withdrawn))return data;
    return this.update(row=>row.revision===data.revision,{zone,onlyIfReduced:true})??data;
  }

  read(): DeskData {
    if (!this.exists()) return blankDesk();
    const db = this.connect(false);
    try { return this.load(db); } finally { db.close(); }
  }

  /** Foreground acceptance and idle polls need three flags, never a parse of several years of editions. */
  status():DeskStatus|undefined {
    if(!this.exists())return;
    let db:DatabaseSync|undefined;
    try {
      db=this.connect(false);
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='life_controls'").get())
        return statusOf(this.load(db));
      const row=db.prepare("SELECT c.policy FROM life_controls c JOIN desk d ON d.id=c.id AND d.revision=c.revision WHERE c.id=1").get();
      if(!row)return statusOf(this.load(db));
      const state=JSON.parse(String(row.policy)) as DeskStatus;
      if(validPolicy(state.policy) && Number.isSafeInteger(state.revision) && Array.isArray(state.attempts))return state;
      return statusOf(this.load(db));
    }catch{return;}finally{db?.close();}
  }
  controls(){return this.status()?.policy;}
  forgetProjection(){this.projection=undefined;this.stamp=undefined;}
  /** Never cache private drafts, and never persist a second copy of a chat projection. */
  chatIndex():DeskProjection|undefined {
    const status=this.status();
    if(!status?.policy.enabled){this.forgetProjection();return;}
    const st=fs.statSync(this.file,{bigint:true});
    const stamp=[st.ino,st.size,st.mtimeNs,st.ctimeNs].join("/");
    if(this.stamp===stamp && this.projection?.revision===status.revision)return this.projection;
    this.forgetProjection();
    const data=this.read();
    if(!data.policy.enabled || data.revision!==status.revision)return;
    this.stamp=stamp;
    return this.projection=projectDesk(data);
  }
  /** Capture consent at acceptance, never infer it from the switch at replay time. */
  acceptsConversation():boolean {
    const policy=this.controls();
    return !!policy?.enabled && policy.includeConversations;
  }

  isCurrent(revision: number): boolean {
    if (!this.exists()) return false;
    let db: DatabaseSync | undefined;
    try {
      db = this.connect(false);
      return db.prepare("SELECT revision FROM desk WHERE id=1").get()?.revision === revision;
    } catch { return false; } finally { db?.close(); }
  }

  /** The transform is synchronous. In particular no network or conversation lookup under this lock. */
  update(change: (data: DeskData) => boolean, options:{zone?:string;clear?:string;onlyIfReduced?:boolean;commit?:(db:DatabaseSync)=>void;attach?:string}={}): DeskData | undefined {
    const db = this.connect(true);
    try {
      if(options.attach)db.prepare("ATTACH DATABASE ? AS companion").run(options.attach);
      db.exec("BEGIN IMMEDIATE");
      const data = this.load(db);
      identify(data);
      const before={garden:structuredClone(data.garden),press:structuredClone(data.press),works:data.works.slice()};
      if (!change(data)) { db.exec("ROLLBACK"); return; }
      maintain(db,before,data,options.zone??Intl.DateTimeFormat().resolvedOptions().timeZone,options.clear);
      if(options.onlyIfReduced && data.works.length>=before.works.length){db.exec("ROLLBACK");return}
      if(data.references){
        const retained=new Set(data.works.flatMap(w=>w.room?w.sources:[]));
        data.references=data.references.filter(r=>retained.has(r.key));
        if(!data.references.length)delete data.references;
      }
      data.revision++;
      const body = JSON.stringify(data);
      if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw new LifeCapacityError();
      db.prepare("INSERT OR REPLACE INTO desk(id,revision,body) VALUES (1,?,?)").run(data.revision, body);
      options.commit?.(db);
      db.prepare("INSERT OR REPLACE INTO life_controls(id,revision,policy) VALUES (1,?,?)").run(data.revision,JSON.stringify({...statusOf(data),storage:storage(db,Buffer.byteLength(body))}));
      db.exec("COMMIT");
      this.forgetProjection();
      return data;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* no transaction */ }
      throw error;
    } finally { db.close(); }
  }

  /** Privacy changes invalidate even a generation that has not yet produced a work. */
  retract(which: "all" | "conversations" | "interrupt" | { conversation: string } |
    { turns: string[]; retained?:ReadonlySet<string>; roomId?:string }, reset = false) {
    this.forgetProjection();
    this.cancel();
    if (!this.exists()) return;
    this.update(data => {
      if (which === "all") {
        data.works = []; data.readings = [];
        delete data.inquiry;delete data.ponderedAt;delete data.garden;delete data.press;
        data.policy.automatic=false;
        if (reset) data.policy = { ...DEFAULT_LIFE_POLICY };
        if (data.policy.includeConversations) data.conversationsFrom = Date.now();
        else delete data.conversationsFrom;
      } else if (which !== "interrupt") {
        const removed=typeof which==="object" && "turns" in which ? new Set(which.turns) : undefined;
        if(removed && typeof which==="object" && "turns" in which && which.retained){
          for(const ref of data.references??[])if(ref.conversationId===which.roomId && !which.retained.has(ref.userTurnId))
            removed.add(ref.key);
          if(!removed.size)return false;
        }
        data.works = data.works.filter(w => {
          if (!w.room) return true;
          if (which === "conversations") return false;
          if ("turns" in which) return !w.sources.some(key=>removed?.has(key));
          return !["web", "desktop"].some(channel => w.room === roomKey(channel, which.conversation));
        });
      }
      delete data.inFlight;
      delete data.last;
      return true;
    },{clear:which==="all"?"clear":undefined});
  }
}
