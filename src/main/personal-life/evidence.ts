import type { CompanionSourceAuthority, LifeSourceRef } from "../../shared/companion-sources";
import type { RelationshipState } from "../../shared/companion";
import type { RelationshipLogEntry } from "../relationship/relationship-log-core";
import { collectContinuity, type ContinuityRequest } from "../relationship/continuity/view";
import { declinedSubject, type OpenDesk, type LifeCue } from "./chat";
import { trustedWork } from "./policy";
import { phrasing } from "./phrasing";
import type { LifeStore } from "./store";
import { CONVERSATION_RECALL_WINDOW, DAY, HOUR, deferral, hardStop, ordinaryLine, problemSolving, quiet, shortPause, type SharedTurn } from "../relationship/continuity/shared";
import type { DeskData } from "./store";
import { roomKey } from "./store";
import { digest, pairProof } from "./source";
import { safeText, type LifeConversation, type LifeEvidence } from "./activity";
import { conversationResponse, declinedMentions } from "./response";
import { REQUESTS_SPACE } from "../proactive/relationship-opportunities";

export const proof = (t:Pick<SharedTurn,"id"|"at"|"user"|"assistant">) => pairProof(t.id,t.at,t.user,t.assistant);
export function entryProof(e:RelationshipLogEntry) {
  if (!e.userEntryId || !e.sourceEventId || !e.conversationId) return;
  return proof({id:JSON.stringify([e.conversationId,e.userEntryId,e.sourceEventId]),at:e.createdAt,user:e.userText,assistant:e.assistantText});
}
function reference(e:RelationshipLogEntry,purpose:"activity"|"contact"="activity"):LifeSourceRef|undefined{
  if(!(purpose==="activity" ? e.lifeAccepted : e.continuityContact))return;
  const key=entryProof(e);
  if(!key || !e.conversationId || !e.sourceEventId || !e.companionTurnId || !e.userEntryId ||
    !e.userRevision || (e.channel!=="desktop" && e.channel!=="web"))return;
  return {channel:e.channel,conversationId:e.conversationId,userTurnId:e.companionTurnId,userEntryId:e.userEntryId,
    userRevision:e.userRevision,assistantEntryId:e.sourceEventId,at:e.createdAt,key};
}

// Losing a place in the 90-day/500-entry recall window is not a withdrawal.
// A digest can keep an existing work alive. It can never reintroduce the original pair into a prompt.
async function verifyEarlier(data:Pick<DeskData,"policy"|"references"|"conversationsFrom">, now:number, authority:CompanionSourceAuthority,
  entries:RelationshipLogEntry[], valid:Set<string>, room?:string) {
  if(!data.references?.length || !data.policy.includeConversations)return true;
  const cutoff=now-CONVERSATION_RECALL_WINDOW;
  const recent=new Set(entries.filter(e=>e.createdAt>=cutoff).flatMap(e=>entryProof(e)??[]));
  const refs=data.references.filter(r=>r.at>=(data.conversationsFrom??Infinity) && r.at<=now &&
    (!room || room===roomKey(r.channel,r.conversationId)) && !valid.has(r.key) && !recent.has(r.key));
  if(!refs.length)return true;
  if(!authority.checkLifeSources)return false;
  const verified:string[]=[];
  try{
    for(let i=0;i<refs.length;i+=500){
      const batch=refs.slice(i,i+500);
      const state=await authority.checkLifeSources(batch);
      if(!Array.isArray(state) || state.length!==batch.length || batch.some((_,j)=>typeof state[j]!=="boolean"))return false;
      batch.forEach((r,j)=>{if(state[j])verified.push(r.key);});
    }
  }catch{return false;}
  for(const key of verified)valid.add(key);
  return true;
}
export const noVisit=/保密|秘密|不要记|别再|别提|不准说|不想再|别打扰|别放进|别用我|先放下|请忘|不感兴趣|不要再|不想聊|换个话题/u;
const excluded=/账[号户]|密码|密钥|身份证|验证码|手机号|地址|客户|隐私|秘密|病历|治疗|复诊|手术|医疗|财务|工资|借款|情色|私密|性癖|转账|(?:https?|file):|[A-Za-z]:\\|[\w.+-]+@[\w.-]+|\d{7}/iu;
function appropriate(t:SharedTurn) {
  return !declinedSubject(t.user) && !!ordinaryLine(t.user,240) && !!safeText(t.user,240) && !!safeText(t.assistant,460) &&
    ![hardStop,quiet,deferral,shortPause,problemSolving,noVisit].some(re=>re.test(t.user)) &&
    !excluded.test(t.user+t.assistant);
}

/**
 * Rebuild only from successful, current local Chat pairs. Use the same authority as chat itself.
 * A failed check suspends the derived branch. A known withdrawal removes its descendants.
 */
export async function deskEvidence(data:DeskData, now:number, rel:RelationshipState, entries:RelationshipLogEntry[],
  authority:CompanionSourceAuthority|undefined, current:()=>boolean):Promise<LifeEvidence> {
  const valid=new Set<string>();
  const unavailable={valid,unknown:true,current};
  if(!data.policy.includeConversations || !rel.innerLifeEnabled || rel.paused || !rel.recordHistory || rel.relationshipMode==="assistant"
    || rel.conversationContinuity==="off" || !authority?.checkPairs)return unavailable;
  const since=Math.max(data.conversationsFrom??Infinity,now-CONVERSATION_RECALL_WINDOW);
  const rows=entries.filter(e=>e.lifeAccepted===true && !!e.conversationId && e.createdAt>=since && e.createdAt<=now && e.speechScope==="owner" &&
    (e.channel==="desktop" || e.channel==="web") && e.mode==="chat" && e.privateContext===true &&
    !e.webUserId && e.continuity!=="off" && !!e.companionTurnId && !!e.userEntryId && !!e.sourceEventId);
  const last=rows.at(-1);
  const needed=new Set(data.works.flatMap(w=>w.room?[w.room]:[]));
  if(last)needed.add(roomKey(last.channel,last.conversationId!));
  const rooms=new Set<string>();
  let conversation:LifeConversation|undefined;
  let unknown=false;
  const checkPairs:NonNullable<CompanionSourceAuthority["checkPairs"]>=async(pairs)=>{
    try {
      const active=await authority.checkPairs!(pairs);
      if(active.length!==pairs.length)unknown=true;
      return active;
    } catch { unknown=true; return []; }
  };
  for(const entry of rows.slice().reverse()){
    const channel=entry.channel, conversationId=entry.conversationId!, room=roomKey(channel,conversationId);
    if(!needed.has(room)||rooms.has(room))continue;
    rooms.add(room);
    const view=await collectContinuity({conversationId,channel,now,memory:true,scope:"owner"},rel,
      rows.filter(e=>e.conversationId===conversationId && e.channel===channel),{...authority, checkPairs});
    if(!current())return unavailable;
    for(const t of view.turns)valid.add(proof(t));
    if(entry!==last || !view.spontaneous || now-entry.createdAt>7*DAY) continue;
    const final=view.turns.at(-1);
    if(!final || proof(final)!==entryProof(entry) || !appropriate(final))continue;
    // Walk only a contiguous, currently attested exchange. Stop at a change of subject, a refusal or a missing pair.
    const window=[final];
    for(const t of view.turns.slice(-10,-1).reverse()){
      if(t.at<since || final.at-t.at>2*60*60_000 || !appropriate(t) || t.position==null ||
        t.position+1!==window[0].position)break;
      window.unshift(t);
    }
    const seen=new Set(data.works.flatMap(w=>w.room===room?w.sources:[]));
    const link=conversationResponse(data,window,t=>seen.has(proof(t)));
    const passages=link?[link.prior,link.reply]:window.slice(-2);
    const sources=new Map(rows.map(row=>[entryProof(row),row]));
    conversation={room,echo:link?.echo,passages:passages.map(t=>{
      const key=proof(t),source=sources.get(key);
      return {key,at:t.at,other:t.user,her:t.assistant,ref:source?reference(source):undefined};
    })};
  }
  if(!unknown && !await verifyEarlier(data,now,authority,entries,valid))unknown=true;
  return {valid,conversation:unknown?undefined:conversation,unknown,current};
}

// Each entry belongs to an immutable release index. Replacing a desk invalidates the keys.
// Do not retain any conversation text. Permissions are checked before consulting the result.
const declinedAt=new WeakMap<object,{key:string;found:boolean}>();

// The history contains up to 500 user IDs. Once a still-visible turn is 90 days old it
// leaves recall, even if both speakers and the original contact permission still match.
// Verify its digest only for a pending local offer. No earlier turn may enter the prompt,
// authorize a visit, stand in for the latest exchange or override a refusal.
async function earlierContactGate(request:ContinuityRequest,entries:RelationshipLogEntry[],authority:CompanionSourceAuthority){
  if(!authority.checkLifeSources || request.channel!=="desktop" || request.scope!=="owner" || !request.localOnly)return;
  const refs:LifeSourceRef[]=[];
  for(let i=entries.length-1;i>=0 && refs.length<500;i--){
    const e=entries[i];
    if(e.channel!=="desktop" || e.conversationId!==request.conversationId || e.mode!=="chat" || !e.privateContext ||
      e.speechScope!=="owner" || e.webUserId || !e.continuityContact || !e.continuity || e.continuity==="off" ||
      !Number.isSafeInteger(e.createdAt) || e.createdAt<=0 || e.createdAt>=request.now-CONVERSATION_RECALL_WINDOW ||
      !e.userText || !e.assistantText || e.userText.length>500 || e.assistantText.length>500 ||
      noVisit.test(e.userText) || hardStop.test(e.userText) || REQUESTS_SPACE.test(e.userText) || declinedSubject(e.userText))continue;
    const ref=reference(e,"contact");
    if(ref)refs.push(ref);
  }
  if(!refs.length)return;
  try {
    const valid=await authority.checkLifeSources(refs);
    if(!Array.isArray(valid) || valid.length!==refs.length || valid.some(v=>typeof v!=="boolean"))return;
    const ids=new Set(refs.filter((_,i)=>valid[i]===true).map(ref=>ref.userEntryId));
    return (id:string)=>ids.has(id);
  }catch{return;}
}

/** No private page, owner note, plan, room id or unverified source crosses this boundary. */
export async function authorizedDesk(store:LifeStore, request:ContinuityRequest, turns:SharedTurn[],
  authority:CompanionSourceAuthority, entries:RelationshipLogEntry[],storyRecall=false,allowContact=false):Promise<OpenDesk|undefined> {
  if(request.scope!=="owner" || request.webPair || !["desktop","web"].includes(request.channel))return;
  const data=store.chatIndex();
  if(!data)return;
  const room=roomKey(request.channel,request.conversationId);
  const valid=new Set(turns.filter(t=>t.conversation===request.conversationId).map(proof));
  if(!request.localOnly)await verifyEarlier(data,request.now,authority,entries,valid,room);
  if(!store.isCurrent(data.revision))return;
  const items:LifeCue[]=[];
  const sourceKeys=new Map<string,Set<string>>();
  const visible=new Map<string,string>();
  const parents=new Map<string,string>();
  const independentText=new Set<string>();
  const choices=new Map<string,NonNullable<(typeof data.items)[number]["influence"]>>();
  const eligible=(work:{room?:string;sources:string[]})=>!work.room ||
    !request.localOnly && data.policy.includeConversations && work.room===room && trustedWork(work,valid);
  const local=turns.filter(t=>t.conversation===request.conversationId);
  const refused=new Set<string>();
  const lines:{at:number;text:string}[]=[];
  // A revision can have no words in common with the passage that was actually declined.
  // Derive the boundary from still-visible turns. No permanent blacklist or copy of a person's words.
  for(const [i,t] of local.entries()){
    if(!declinedSubject(t.user) && !hardStop.test(t.user))continue;
    const previous=local[i-1];
    const adjacent=previous?.position!=null && previous.position+1===t.position;
    lines.push({at:t.at,text:t.user});
    if(adjacent)lines.push({at:previous.at,text:previous.assistant});
  }
  if(lines.length){
    const key=digest(room,lines);
    let scan:ReturnType<typeof declinedMentions>|undefined;
    for(const w of data.released){
      if(!eligible(w))continue;
      let result=declinedAt.get(w);
      if(!result || result.key!==key){
        const matched=scan??=declinedMentions(lines);
        result={key,found:w.pages.some(p=>matched(w.title,p))};
        declinedAt.set(w,result);
      }
      if(result.found)refused.add(w.workId);
    }
  }
  for(const w of data.items) {
    if(w.cue.at>request.now || !eligible(w) || refused.has(w.workId) || w.parentId && refused.has(w.parentId) ||
      w.sources.some(key=>key.startsWith("note:") && refused.has(key.slice(5))))continue;
    if(w.room)sourceKeys.set(w.cue.id,new Set(w.sources));
    visible.set(w.workId,w.cue.id);
    if(w.parentId)parents.set(w.cue.id,w.parentId);
    if(w.independentText && w.cue.self)independentText.add(w.cue.id);
    if(w.influence && w.cue.self)choices.set(w.cue.id,w.influence);
    items.push(structuredClone(w.cue));
  }
  const margins=storyRecall && !request.localOnly ?
    structuredClone(data.margins.filter(item=>item.cue.at<=request.now)).sort((a,b)=>b.cue.at-a.cue.at):undefined;
  const verifiedEarlierContact=allowContact && request.localOnly && turns.length &&
    items.some(c=>c.self && c.offer && request.now-c.at>=HOUR && request.now-c.at<2*DAY)
    ? await earlierContactGate(request,entries,authority):undefined;
  if(!store.isCurrent(data.revision))return;
  const rhythm=!request.localOnly && data.policy.automatic && data.policy.learnFromChoices!==false?
    phrasing(items,refused.has("tide-garden")?[]:data.rhythm??[],request.now):undefined;
  const feeling=!request.localOnly && !refused.has("tide-garden") && data.feeling &&
    data.feeling.at<=request.now && request.now-data.feeling.at<=(data.feeling.lasting?120:90)*DAY?data.feeling.line:undefined;
  return {conversation:request.conversationId,automatic:data.policy.automatic,items:items.sort((a,b)=>b.at-a.at),margins,verifiedEarlierContact,
    ...(feeling?{feeling}:{}),...(rhythm?{rhythm}:{}),
    // Only the current authorized pair may be read back. No new journal of the user's words.
    // Scope and revision are checked once for the whole desk, not via a database open per piece.
    independentText:id=>independentText.has(id),
    influenceOf:page=>{
      const link=choices.get(page);
      if(!link || !store.isCurrent(data.revision))return;
      const source=items.find(c=>c.id===link.from && c.self && !!c.creation);
      return source ? {source,choice:link.choice} : undefined;
    },
    originalOf:page=>store.isCurrent(data.revision)?visible.get(parents.get(page)??""):undefined,
    sourceTurns:page=>{
      const keys=sourceKeys.get(page);
      if(!keys || !store.isCurrent(data.revision))return [];
      return local.filter(t=>t.at>=(data.conversationsFrom??Infinity) && keys.has(proof(t)) && appropriate(t)).slice(-2);
    },
    current:()=>store.isCurrent(data.revision)};
}
