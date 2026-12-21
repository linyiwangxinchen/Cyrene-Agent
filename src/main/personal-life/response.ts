import type { SharedTurn } from "../relationship/continuity/shared";
import { overlapsPage, suppressed, type LifeCue } from "./chat";
import { projectDesk } from "./projection";
import type { DeskData, StoredWork } from "./store";

export interface Echo {
  workId:string;
  editionId:string;
  /** One public page only. No older draft, private plan, other room or method travels with it. */
  page:StoredWork;
}

type Description=Pick<LifeCue,"title"|"note"|"creation">;
// Mentioning a work and offering it are separate decisions. If the answer withholds it,
// neither a direct link nor a private branch should treat the version as handed over.
export function withheld(line:string){
  const text=line.normalize("NFKC").replace(/\s+/gu,"");
  return /保密|秘密|私藏|藏着|藏起来|不给|不想(?:给|让|发|说|讲|拿|展示|公开|分享)|不方便|先不|暂不|下次再|不能给|只留给自己|不外传/u.test(text) ||
    /(?:只|先|想|打算).{0,5}自己(?:留|收|看|藏)|还没准备好|不(?:打算|愿意|准备).{0,5}(?:给|发|拿|分享|展示|公开|说|讲|看)|(?:以后|改天|回头|过几天|改完|写完|下次|晚点|晚些).{0,6}(?:给你|拿给|分享|传给|读给|发给)|只(?:给你|说|讲|看|念|读|透露).{0,4}(?:一小|一点|一段|开头|片段|几句)/u.test(text);
}
const squish=(s:string)=>s.normalize("NFKC").replace(/[\p{P}\s]/gu,"");
export function mentioned(cue:Description,line:string){
  if(cue.title && cue.title.length>1 && line.includes("《"+cue.title+"》"))return true;
  const text=squish(line);
  const object=cue.creation;
  if(object?.type==="score" && object.melody.length>=8 && text.includes(object.melody))return true;
  if(object?.type==="pattern"){
    const rules=[...line.normalize("NFKC").matchAll(/规则\s*(?:编号|是|为|[:#])?\s*(\d{1,3})(?!\d)/gu)];
    if(rules.length===1 && Number(rules[0][1])===object.rule &&
      (/颜色|图案|色块|首行|格子/u.test(line) || overlapsPage(cue,line)))return true;
  }
  for(const source of [cue.note,object?.type==="text"?object.text:""]){
    const value=squish(source);
    const [short,long]=value.length<=text.length?[value,text]:[text,value];
    for(let i=0;i+10<=short.length;i++)if(long.includes(short.slice(i,i+10)))return true;
  }
  return false;
}

/**
 * Search the short, still-authorized list of declined passages once. Per-page matching
 * against the entire conversation can otherwise tie up the foreground as years pass.
 * The index lives for this lookup only. Each match is bounded by its original time.
 */
export function declinedMentions(lines:{text:string;at:number}[]){
  const fragments=new Map<string,number>(),starts=new Set<number>();
  const melodies:{text:string;at:number}[]=[],rules:{text:string;at:number}[]=[];
  const titles=lines.filter(l=>l.text.includes("《"));
  const firstTwo=(s:string,i:number)=>s.charCodeAt(i)*65536+s.charCodeAt(i+1);
  for(const line of lines){
    const text=squish(line.text);
    if(/[0-7]{8}/u.test(text))melodies.push({text,at:line.at});
    if(line.text.normalize("NFKC").includes("规则"))rules.push(line);
    for(let i=0;i+10<=text.length;i++){
      starts.add(firstTwo(text,i));
      const key=text.slice(i,i+10);
      fragments.set(key,Math.max(line.at,fragments.get(key)??-Infinity));
    }
  }
  const matches=(source:string,at:number)=>{
    if(!source || !fragments.size)return false;
    const s=squish(source);
    for(let i=0;i+10<=s.length;i++)
      if(starts.has(firstTwo(s,i)) && (fragments.get(s.slice(i,i+10))??-Infinity)>=at)return true;
    return false;
  };
  return (title:string|undefined,page:Description & {at:number})=>{
    const {at,note,creation:c}=page;
    if(title && title.length>=2 && titles.some(l=>l.at>=at && l.text.includes("《"+title+"》")))return true;
    if(c?.type==="score" && c.melody.length>=8 && melodies.some(l=>l.at>=at && l.text.includes(c.melody)))return true;
    if(c?.type==="pattern" && rules.some(l=>l.at>=at && mentioned({...page,title},l.text)))return true;
    return matches(note,at) || (c?.type==="text" && matches(c.text,at));
  };
}

/** This recognizes evidence of a discussion, never consent, agreement, adoption or a change of authorship. */
export function conversationResponse(data:DeskData,recent:SharedTurn[],seen:(turn:SharedTurn)=>boolean){
  if(recent.length<2 || !data.policy.includeConversations)return;
  const candidates=projectDesk(data).items.filter(item=>item.cue.self && !item.room && !item.sources.length);
  if(!candidates.length)return;
  for(let i=recent.length-1;i>=1;i--){
    const reply=recent[i],prior=recent[i-1];
    if(seen(reply) || withheld(prior.assistant) || prior.position==null || prior.position+1!==reply.position ||
      prior.conversation!==reply.conversation || prior.at>=reply.at)continue;
    const matches=candidates.filter(({cue})=>cue.at<=prior.at && mentioned(cue,prior.assistant) &&
      !suppressed(cue,recent) && (overlapsPage(cue,reply.user) ||
        /你写|你改|你画|稿子|这[个版段篇首张句]|那[个版段篇首张句]|结尾|开头|最后|收尾|留白|删掉|我倒|我会|我选|我也喜欢|我更喜欢|不如|改成|听起来|读起来|有点像|为什么|哪一|再来一/u.test(reply.user)));
    if(matches.length!==1)continue;
    const {cue}=matches[0];
    const work=data.works.find(w=>w.origin==="self" && !w.withdrawn && w.editions.at(-1)?.id===cue.id);
    if(!work)continue;
    // "A passage from the earlier draft" is deliberately weaker than "the other person read the whole piece".
    const artifact=cue.creation && work.editions.slice().reverse().find(e=>e.at===cue.created && !!e.creation &&
      e.reach!=="private" && !e.bodyPrivate && e.by==="her");
    const page:StoredWork={id:work.id,title:cue.title??"另一稿",createdAt:artifact?.at??cue.at,changedAt:cue.at,
      origin:"self",state:work.state,sources:[],editions:[{id:cue.id,at:cue.at,kind:cue.kind,by:"her",
        note:cue.note,reach:"talk",creation:artifact?.id===cue.id?cue.creation:undefined}]};
    if(artifact && artifact.id!==cue.id)page.editions.unshift({id:artifact.id,at:artifact.at,kind:artifact.kind,
      by:"her",note:"当时留下的一版",creation:cue.creation,reach:"talk"});
    return {prior,reply,echo:{workId:work.id,editionId:artifact?.id??cue.id,page} satisfies Echo};
  }
}
