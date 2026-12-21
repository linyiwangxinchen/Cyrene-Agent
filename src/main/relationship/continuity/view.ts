import type { RelationshipState } from "../../../shared/companion";
import type { OpenDesk } from "../../personal-life/chat";
import type { CompanionPairRef, CompanionSourceAuthority, WebPairCheck } from "../../../shared/companion-sources";
import { resolvePersonalMemoryScope } from "../../memory/memory-scope";
import type { RelationshipChannel, RelationshipLogEntry } from "../relationship-log-core";
import { CONVERSATION_RECALL_WINDOW, commonSubject, recentExchanges, type SharedTurn } from "./shared";
import { projectThreads, threadPrompt } from "./threads";
import { asksForTasteHistory, followsTasteOrder, likelyProgressQuestion, projectSelf, selfHistoryPrompt } from "./self";
import { rememberedExchange } from "./remember";
import { asksForBallot } from "./perspective";
import { familiarReply, introducesCall } from "./familiar-reply";
import { sharedDraft, writingTurns } from "./co-writing";
import { changedSubject } from "./changes";
import { revisit } from "./revisit";
import { recommendationRecall } from "./recommendation";
import { readyToTell } from "./return-visit";
import { lastChat, previousProgress } from "./last-chat";
import { associatedExperience } from "./associations";
import { ownWords } from "./own-words";
import { personalContext, type PersonalContext } from "./personal-material";
import { herLimit, sharedMeaningPrompt, sharedOccasion } from "./shared-meaning";
import { asksAboutHerDay, pursuitPrompt } from "./pursuits";
import { workPrompt, carriesWork } from "./small-works";
import { activityPrompt, activityInfluence } from "./shared-activity";
import { sharedWay } from "./shared-ways";
import { returningDetail } from "./returning-detail";
import { herEarlierPosition } from "./her-position";

/** Internal only. Callers pass a host-verified recipient and the final memory switch. */
export interface ContinuityRequest {
  conversationId: string;
  channel: RelationshipChannel;
  scope: string;
  memory: boolean;
  now: number;
  /** A proactive opening may only come from the delivery conversation. */
  localOnly?: boolean;
  /** Server-side check of the original successful run in the same owner's Web store. */
  webPair?: WebPairCheck;
}
export interface ContinuityView {
  desk?: OpenDesk;
  storyRecall: boolean;
  enabled: boolean;
  spontaneous: boolean;
  allowContact?: boolean;
  habits: boolean;
  tastes: readonly string[];
  turns: SharedTurn[];
  /** Recheck settings and deletions after asynchronous work such as image captioning. */
  current?: () => boolean;
  phraseAllowed?: (word:string) => boolean;
}
export function continuityAllowed(request: ContinuityRequest, rel: RelationshipState): boolean {
  const { scope, channel, conversationId, now } = request;
  if (!conversationId?.trim() || conversationId.length > 256 || !scope || !channel || !Number.isSafeInteger(now) ||
      request.memory !== true || !rel.recordHistory || rel.paused || rel.conversationContinuity === "off") return false;
  const local = channel === "desktop" || channel === "web";
  return resolvePersonalMemoryScope(local ? {} : { channel, memoryScope:scope }) === scope;
}

export async function collectContinuity(request: ContinuityRequest, rel: RelationshipState, entries: readonly RelationshipLogEntry[],
  authority?: CompanionSourceAuthority): Promise<ContinuityView> {
  const view: ContinuityView = {
    storyRecall: !rel.paused && rel.storyRecall !== false, enabled: !rel.paused, spontaneous: !rel.paused && rel.relationshipMode !== "assistant",
    habits: rel.learnConversationStyle !== false, tastes: rel.tasteNotes, turns: [],
    allowContact: rel.proactiveLifeEnabled && continuityAllowed(request, rel),
  };
  if (!continuityAllowed(request, rel) || !authority?.checkPairs
    || (request.webPair && (request.channel !== "web" || request.localOnly))) return view;

  // Reconstruct in memory from completed exchanges. No second durable copy of either side.
  const recent: { ref: CompanionPairRef; turn: SharedTurn }[] = [];
  for (let i = entries.length-1; i >= 0 && recent.length < 500; i--) {
    const e = entries[i];
    if (e.privateContext !== true || !e.conversationId || e.speechScope !== request.scope || e.channel !== request.channel
      || !e.sourceEventId || e.continuity === "off"
      || !e.userText?.trim() || e.userText.length > 500 || !e.assistantText?.trim() || e.assistantText.length > 500 || !Number.isSafeInteger(e.createdAt)
      || e.createdAt > request.now || e.createdAt < request.now - CONVERSATION_RECALL_WINDOW) continue;
    if (request.localOnly && (!e.continuity || !e.continuityContact)) continue;
    if (e.mode !== "chat" && !(e.mode === "work" && ["wechat","qq","qqbot"].includes(e.channel))) continue;
    // Even an explicit opt-in does not widen the audience of older, conversation-only records.
    if (e.conversationId !== request.conversationId && (request.localOnly || rel.conversationContinuity !== "recipient" || e.continuity !== "recipient")) continue;
    const common = { conversationId:e.conversationId, assistantEntryId:e.sourceEventId,
      userText:e.userText, assistantText:e.assistantText };
    let ref: CompanionPairRef;
    if (request.webPair) {
      if (!e.webUserId || !e.runId || e.companionTurnId) continue;
      ref = { ...common, userTurnId:e.webUserId, userEntryId:e.webUserId, userRevision:1, webRunId:e.runId };
    } else {
      if (!e.companionTurnId || !e.userEntryId || !e.userRevision || e.webUserId) continue;
      ref = { ...common, userTurnId:e.companionTurnId, userEntryId:e.userEntryId, userRevision:e.userRevision };
    }
    const style = view.habits && !!e.continuityStyle && e.continuityStyle !== "off"
      && (e.conversationId === request.conversationId || (rel.learnPrivateExpressions && e.continuityStyle === "recipient"));
    recent.push({ ref, turn: { id:JSON.stringify([e.conversationId,ref.userEntryId,e.sourceEventId]), at:e.createdAt, style:!!style,
      conversation:e.conversationId, userEntryId:ref.userEntryId, user:e.userText, assistant:e.assistantText } });
  }
  if (!recent.length) return view;
  recent.reverse();
  try {
    const active = await authority.checkPairs(recent.map(r => r.ref), request.webPair);
    if (active.length === recent.length) view.turns = recent.flatMap(({turn},i)=>{
      const state=active[i];
      return state && Number.isSafeInteger(state.position) && state.position>=0 ? [{...turn,position:state.position}] : [];
    });
  } catch { /* If either side cannot be verified, drop the whole derived view for this turn. */ }
  return view;
}

/** A quoted sound, label or line isn't evidence of a fact. Only bridge it
 * to a previously grounded joint work, without making it an instruction. */
export function quotedActivity(view:ContinuityView,raw:string,conversation:string,now:number,timeZone?:string){
  if(!view.enabled || !view.spontaneous || !view.habits || !view.turns.length || raw.length>180
    || view.current?.()===false || /他说|她说|引用|台词|转述|原话|故事里|扮演|模仿|我朋友/u.test(raw)) return "";
  const cleaned=raw.replace(/[「“"『]([^\n」”"』]{1,24})[」”"』]/gu,"$1");
  if(cleaned===raw) return "";
  const written=writingTurns(view.turns,now);
  const ctx=personalContext({...view,turns:view.turns.filter(t=>!introducesCall(t.user))},conversation,now,timeZone,written);
  return activityPrompt(ctx,cleaned);
}

export function personalContinuityPrompt(
  view: ContinuityView | undefined, text: string, conversation: string, now: number, timeZone?: string, allowTopics = true,
): string {
  if (!view?.enabled || !view.turns.length || !text || view.current?.() === false) return "";
  const draft=sharedDraft(view.turns,text,conversation,now);
  if (draft) return draft;
  const written=writingTurns(view.turns,now);
  const eligible=written.size ? view.turns.filter(t=>!written.has(t.id)) : view.turns;
  const spontaneous = view.spontaneous && allowTopics;
  if (spontaneous && view.habits) {
    const reply = familiarReply(eligible,text,now,timeZone,view.phraseAllowed,conversation);
    if (reply) return reply;
  }
  // A call they are inventing together cannot also be an upcoming event,
  // a learned preference or an alternative way to recover a blocked phrase.
  const turns=eligible.filter(t=>!introducesCall(t.user));
  const previous = recentExchanges(turns,now).filter(t=>t.conversation === conversation);
  let projectedLocal:PersonalContext | undefined;
  const localContext=()=>projectedLocal ??= personalContext({...view,turns:view.turns.filter(t=>!introducesCall(t.user))},
    conversation,now,timeZone,written);
  if(spontaneous) {
    const limit=herLimit(localContext(),text);
    if(limit) return limit;
    const prior=herEarlierPosition(localContext(),text);
    if(prior)return prior;
    const activity=activityPrompt(localContext(),text);
    if(activity) return activity;
    const carries=carriesWork(localContext(),text);
    if(carries) return carries;
    const meaning=sharedMeaningPrompt(localContext(),text,"direct");
    if(meaning) return meaning;
    const work=workPrompt(localContext(),text,false);
    if(work) return work;
    // When asked about her day, do not substitute an unfinished task of
    // the other person's or a habitual way of comforting them for her own news.
    if(asksAboutHerDay(text)) {
      if(/很忙|忙得|没力气|累|心烦|忙死|没劲|筋疲力尽|想歇|困了/u.test(text)) return "";
      const ctx=localContext();
      return pursuitPrompt(ctx,text,"idle") || workPrompt(ctx,text,true) || activityPrompt(ctx,text,true);
    }
  }
  const media=recommendationRecall(previous,text,now,timeZone);
  if (media!==undefined) return view.tastes.some(t=>t && commonSubject(t,media)) ? "" : media;
  if (asksForBallot(text)) {
    const vote=rememberedExchange(turns,text,conversation,now,timeZone);
    if (vote && !view.tastes.some(t=>t && commonSubject(t,vote))) return vote;
  }

  const reveal=readyToTell(previous,text,now);
  if (reveal!==undefined) return reveal;
  const progress=previousProgress(previous,text,now,timeZone);
  if (progress && !view.tastes.some(t=>t && commonSubject(t,progress))) return progress;
  // A sequence of preferences carries more information than the first
  // mention we might recover from one of her earlier answers.
  const last=previous.at(-1);
  const focusQuery=followsTasteOrder(text.trim().normalize("NFKC"),last,now) ? last!.user : text;
  const opinions=asksForTasteHistory(focusQuery) ? projectSelf(turns,now,timeZone) : undefined;
  if (opinions) {
    const matching=opinions.interests.filter(i=>focusQuery.includes(i.subject));
    if (matching.length===1 && (matching[0].past?.length || matching[0].days>1)) {
      const history=selfHistoryPrompt({interests:matching,moments:[],habits:[]},text,view.tastes,false,previous,now);
      if (history) return history;
    }
  }
  const idea=spontaneous ? pursuitPrompt(localContext(),text,"direct") : "";
  if(idea) return idea;
  const said=ownWords(previous,text,now,timeZone);
  if (said && !view.tastes.some(t=>t && commonSubject(t,said))) return said;
  const association = associatedExperience(turns,text,conversation,now,timeZone,spontaneous);
  if (association && !view.tastes.some(t=>t && commonSubject(t,association))) return association;
  const updates = changedSubject(previous,text,now);
  if(updates!==undefined) return updates;
  const threads = projectThreads(turns, now, timeZone);
  const open = threadPrompt(threads, text, now, { conversation, timeZone, allowSpontaneous:spontaneous, recent:turns });
  if (open) return open;
  // A passing mood has an especially short referent. Never attach it to "刚才" in another chat.
  const projected = opinions ?? projectSelf(turns, now, timeZone);
  const local = new Set(previous.map(t=>t.id));
  projected.moments = projected.moments.filter(m => local.has(m.source));
  if (!view.habits || !spontaneous) projected.habits = [];
  const self = selfHistoryPrompt(projected, text, view.tastes, spontaneous, previous, now);
  if (self && (/你.{0,15}(?:心情|高兴|当时|喜欢|不喜欢|还爱|想学|紧张|爱吃|怎么想|感觉|不会变|感兴趣)|听(?:到|说)|我说.{2,7}的事呢/u.test(text)
      || likelyProgressQuestion(text.normalize("NFKC"))
      || projected.interests.some(i=>i.changed && text.includes(i.subject)))) return self;
  if(spontaneous) {
    const recent=lastChat(previous,text,now,timeZone);
    if(recent) return recent;
  }
  const old = rememberedExchange(previous,text,conversation,now,timeZone);
  if (old && !view.tastes.some(t=>t && commonSubject(t,old))) return old;
  if(self || !spontaneous) return self;
  // Personal initiative is deliberately subordinate to a concrete request,
  // a current commitment and a strong reference to a prior shared work.
  return returningDetail(localContext(),text) || sharedOccasion(localContext(),text) || sharedMeaningPrompt(localContext(),text,"transfer") ||
    activityInfluence(localContext(),text) || pursuitPrompt(localContext(),text,"transfer") || workPrompt(localContext(),text,true) ||
    activityPrompt(localContext(),text,true) ||
    pursuitPrompt(localContext(),text,"idle") ||
    sharedWay(localContext(),text) ||
    revisit(previous,text,now,timeZone);
}
