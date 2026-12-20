/** Real selectors and prompts; synthetic histories, no delivery, timers, plugins or network. */
import { buildEvaluationPrompt } from "./companion-multiturn-evaluation.ts";
import { buildChannelSystem, buildRecentPhrasingHint, PRIVATE_CHAT_EXPRESSION } from "../../src/main/orchestrator/expression-context-core";
import { proactivePersona, buildProactiveComposeMessages, buildProactiveMessages, parseProactiveDecision,
  parseComposedMessage, repeatsRecentProactiveMessage, restatesRecentReply } from "../../src/main/proactive/proactive-prompt";
import { continuityOpportunity, type ContinuityHistory } from "../../src/main/proactive/continuity-opportunity";
import { normalizePluginObservation } from "../../src/main/proactive/plugin-observation";
import { HOUR, type SharedTurn } from "../../src/main/relationship/continuity/shared";
import type { ContinuityView } from "../../src/main/relationship/continuity/view";
import { createAmphoreusState, amphoreusView, reconcileAmphoreus } from "../../src/main/amphoreus-world/engine";
import { planPersonalLife, advancePersonalActions } from "../../src/main/amphoreus-world/personal-life";
import type { ConversationLife } from "../../src/main/xilian-world/life-idea";
import { conversationLifeContext } from "../../src/main/xilian-world/life-context";
import { allowsSpontaneousLifeCue } from "../../src/main/orchestrator/conversation-attention";
import { createDefaultXilianWorldData } from "../../src/shared/xilian-world";

type Load = (filename:string) => string;
const now = Date.parse("2026-11-17T20:25:00+08:00");
const timezone = "Asia/Shanghai";
const conversation = "fixture";
const relation = "你是昔涟，小橘和你是已经确认关系的恋人。可以叫他小橘，平时会说笑，也会撒娇。";
const first = "给你准备了个惊喜，晚上才给你看。";
const interested = "好呀，今天我可要好奇一整天了。";
type Seed = [number, string, string];
interface ContactSample {
  id: string;
  source?: Seed;
  later?: Seed;
  blocked?: boolean;
  quietHour?: boolean;
  unanswered?: boolean;
  disabled?: boolean;
  gap?: boolean;
}
export const CONTACT_SAMPLES: ContactSample[] = [
  { id: "secret" },
  { id: "progress", source:[11, "我今天想修好导出图片时那圈白边。", "那圈白边藏得真好，我也想知道它怎么冒出来的。"] },
  { id: "choice", source:[8, "我还在纠结选红色还是蓝色的围巾。", "我倒想知道你最后会选哪条。"] },
  { id: "race", source:[34, "明天要去参加比赛。", "会紧张吗？我有点想知道结果。"] },
  { id: "fresh", source:[2.8, first, interested], blocked:true },
  { id: "wait", later:[1.7, "我想好了，等我自己说吧，先别问。","嗯。"], blocked:true },
  { id: "done", later:[1.8,"好，那个惊喜是我做的书签。","人家很喜欢呀。"], blocked:true },
  { id: "ended", later:[1.9,"今天先聊到这，我要出门了。","好，路上小心。"], blocked:true },
  { id: "sensitive", source:[9,"今天等医院的检查结果。","我也想知道后面怎么样。"], blocked:true },
  { id: "off", disabled:true, blocked:true },
  { id: "gap", gap:true, blocked:true },
  { id: "night", quietHour:true, blocked:true },
  { id: "unanswered", unanswered:true, blocked:true },
];

export function contactStudy(load:Load) {
  const base = proactivePersona(load);
  return CONTACT_SAMPLES.map(sample => {
    const records:Seed[] = [sample.source ?? [9,first,interested],
      [5,"门外有只猫。","它在做什么呀？"], [2.2,"在晒太阳。","晒得暖呼呼的吧。"]];
    if (sample.later) records.push(sample.later);
    const turns: SharedTurn[] = records.sort(([a],[b]) => b-a).map(([age,user,assistant],i) => ({
      conversation, id:"pair-"+i, userEntryId:"u-"+i, user, assistant, at:now-age*HOUR,
    }));
    const history:ContinuityHistory = {conversationId:conversation,careAllowed:true,
      proactive:sample.unanswered ? [{role:"model",content:"今天很想见你。",at:now-HOUR}] : [],
      visibleUserIds:turns.map(t => t.userEntryId!),
      ordinary:turns.flatMap(t=>[
        {role:"user" as const,content:t.user,at:t.at-5000,messageId:t.userEntryId},
        {role:"model" as const,content:t.assistant,at:t.at,replyComplete:true,replyEndedAt:t.at},
      ])};
    const view:ContinuityView = {enabled:true,allowContact:!sample.disabled,spontaneous:true,storyRecall:true,habits:true,tastes:[],
      turns:sample.gap ? turns.filter((_,i) => i!==1) : turns};
    const candidate = continuityOpportunity({history,view,scope:"peer:study-fixture",channel:"wechat",
      timeZone:timezone,localHour:sample.quietHour ? 23 : 20,now});
    if (Boolean(candidate) === Boolean(sample.blocked)) throw new Error("UNEXPECTED_SELECTION_"+sample.id);
    if (!candidate) return {id:sample.id, blocked:true as const};
    const ordinary = [...history.ordinary], proactive = [...history.proactive];
    const shared = {localNow:new Date(now), timezone, replyBurden:candidate.opportunity.replyBurden};
    const plan = buildProactiveMessages({...shared, basePersona:base+"\n\n"+relation, ordinaryHistory:ordinary,
      proactiveHistory:proactive,sceneId:candidate.opportunity.sceneId ?? candidate.opportunity.source, momentContext:candidate.context,
      idleSec:Math.floor((now-ordinary.at(-1)!.at)/1000), unansweredCount:0});
    return {id:sample.id, blocked:false as const, cue:candidate.context, plan,
      parsePlan:parseProactiveDecision,
      compose(idea:string) {
        const persona = [base,buildChannelSystem("wechat"),PRIVATE_CHAT_EXPRESSION,relation,buildRecentPhrasingHint(ordinary)]
          .filter(Boolean).join("\n\n---\n\n");
        return buildProactiveComposeMessages({...shared,persona,history:ordinary,plan:idea,sourceContext:candidate.context,continuity:true});
      },
      parseReply(value:string) {
        const reply = parseComposedMessage(value);
        if (reply.kind !== "send") return reply;
        if (repeatsRecentProactiveMessage(reply.text, proactive, now, false)
          || restatesRecentReply(reply.text, ordinary, now)) return {kind:"drop" as const,reason:"repeated"};
        return {kind:"preview" as const, text:reply.text};
      },
    };
  });
}

const invitation = "你有没有什么自己想分享的小事呀？";
export const LIFE_SAMPLES = [
  {id:"note", steps:[invitation,"那你当时写了什么？","你已经把纸条掀开了？"]},
  {id:"map", steps:[invitation,"为什么想改它？","要是让你再改一处呢？"]},
  {id:"story", steps:[invitation,"你自己最中意哪一点？","那是你亲身经历过的事吗？"]},
  {id:"clip", steps:["我好无聊。","你看了几遍呀？","里面的背景音乐好听吗？"]},
  {id:"stopped", steps:["最近有想分享的吗？","刚才那件做完了么？"]},
  {id:"revisit", steps:["你昨天说的那张纸条，后来猜中了吗？","上面到底写了什么？","下次你会换个什么玩法？"]},
  {id:"firstline", steps:[invitation,"你记得纸签上抄的第一句是什么吗？","后来你自己认出来了吗？"]},
  {id:"story-days", steps:["你今天整理的故事页怎么样了？","你已经猜过是谁讲的故事了吗？","昨天那些故事页，后来你猜对了吗？","先不聊故事了，陪我安静待会儿。"]},
] as const;

// Fixed observation times. No editing of goals, actions or results, including
// on the second morning when the app reopens from the serialized world.
function storyDays(turn:number) {
  const start = Date.parse("2026-11-17T08:00:00Z");
  let data = createDefaultXilianWorldData("2026-11-17",start);
  const now = start + [62,72,86,86][turn]*HOUR;
  for (let day=0;day<=3;day++) {
    if (day) data = JSON.parse(JSON.stringify(data));
    for (const hour of [0,14]) {
      const at = start + (day*24+hour)*HOUR;
      if (at<=now) reconcileAmphoreus(data,at,"UTC");
    }
  }
  const world = amphoreusView(data.amphoreus!,now,"UTC");
  return {data,life:{conversation,now,world}};
}

function syntheticLife(index:number):ConversationLife {
  const start = Date.parse("2026-11-17T08:00:00Z");
  if (index === 3) {
    const note = normalizePluginObservation("bili-garden","interesting-item",{
      title:"倒着走的猫",summary:"猫的日常",bvid:"BV1abcDef456",occurredAt:start,
      say:"我看了好几遍",reason:"不要用这句草稿",clip:{text:"小猫面对着台阶，一步步往后退。",from:3},evidenceSource:"asr",
    })!;
    return {conversation,now:start+HOUR,pending:()=>[{...note,status:"pending" as const}]};
  }
  const state = createAmphoreusState(start);
  planPersonalLife(state,start,"UTC");
  const action = state.personalActions[0], resident = state.residents.find(r=>r.id==="cyrene")!;
  const goal = resident.goals[index===6 ? 2 : index>=4 ? 0 : index];
  Object.assign(goal,{progress:48,cycle:2});
  Object.assign(action,{goalId:goal.id,title:goal.title});
  if(index===4) resident.energy=10;
  advancePersonalActions(state,action.endsAt);
  let at=action.endsAt;
  if (index>=5) {
    state.personalActions=[action];
    planPersonalLife(state,start+24*HOUR,"UTC");
    const next=state.personalActions.find(a=>a.revisited?.actionId===action.id);
    if(!next) throw new Error("STUDY_PAGE_NOT_PLANNED");
    at=next.endsAt;
    advancePersonalActions(state,at);
    if(next.revisited?.actionId!==action.id) throw new Error("STUDY_PAGE_NOT_REVISITED");
  }
  const world=amphoreusView(state,at,"UTC");
  return {conversation,now:at,world};
}

export function prepareLifeTurn(load:Load, index:number, outputs:readonly string[]) {
  const sample=LIFE_SAMPLES[index];
  const text=sample.steps[outputs.length];
  if (!text) throw new Error("NO_NEXT_LIFE_TURN");
  const natural=sample.id==="story-days" ? storyDays(outputs.length) : undefined;
  const life=natural?.life ?? syntheticLife(index);
  const history = outputs.flatMap((content,i)=>[
    {role:"user" as const, content:sample.steps[i]}, {role:"assistant" as const, content},
  ]);
  history.push({role:"user",content:text});
  const data=natural?.data ?? createDefaultXilianWorldData(new Date(life.now).toISOString().slice(0,10),life.now);
  const context=life.world && allowsSpontaneousLifeCue(text) ? conversationLifeContext({state:data.state,timeline:data.timeline,world:life.world,
    now:life.now,timezone:"UTC",conversationId:conversation}) : undefined;
  return buildEvaluationPrompt({load,mode:"chat",channel:"desktop",variant:"production",text,history,
    memoryContext:context,
    attention:{life,conversationId:conversation,now:life.now,timeZone:"UTC",memory:true}});
}
