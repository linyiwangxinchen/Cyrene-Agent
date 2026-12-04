import type { DesireSample, RelationshipState } from "../../shared/companion";

import { desireValue } from "../../shared/companion";
import { isDirectCompanionWording, stripCompanionQuotedBlocks } from "./companion-learning";
import { createDesireState, desireStateValue, naturalDesireValue, type PersistedDesireState } from "./partner-desire-state";

const STOP =
  /(?:不要|不想|别再?|停止|停下|不许)(?:再|继续|要|被|让你|和我|跟我|和你|跟你|这样|这么|那么|的|了|一点|\s){0,4}(?:调情|亲热|亲[我你亲]|吻[我你]|亲近|亲密|撩[我你]|抱[我你抱]|拥抱|碰我|摸我)(?!的)/u;
const REST = /^(?:(?:我|今天|现在)(?:真的|有点|实在|也|想|要)?)?(?:好累|很累|累了|想睡觉|要睡觉|去睡觉|睡觉|想静静|先忙(?=$|着|一会儿?|会儿?)|难受|不舒服|需要休息)/u;
const WARM =
  /(?:^|但是|但|不过|可是)(?:(?:我|人家)(?:也|现在|今天|还是)?)?(?:想|可以|来|让我|给我)(?:要)?(?:亲你|亲我|吻你|吻我|亲亲|和你亲热|跟你亲热)/u;
const INTEREST = /(?:^|但是|但|不过|可是)(?:(?:我|人家)(?:也|现在|今天|还是)?)?(?:想你了|想抱你|想(?:要)?你?抱抱(?:我|你)?|抱抱我|给我(?:一个)?拥抱|今晚陪我|喜欢你)/u;
const HUG_INVITATION = /^(?:(?:(?:来|让我|给我|想|想要|可以)\s*)?(?:抱抱|抱一下|抱一抱)(?:我|你)?|(?:我|人家)?(?:想|想要)(?:让)?你抱(?:抱)?我(?:一会儿?|一下)?)(?:吧|呀|啦|好吗|好不好)?$/u;
// Only present activity or an explicit request for space constrains initiative.
// Completed activity such as "忙完了" must leave an ordinary hug invitation intact.
const BUSY = /^(?:(?:我|今天|现在|这会儿|先|暂时)\s*)*(?:(?:还在|正在|在|正)忙(?!完|过|了)|忙着|(?:很|有点|比较|有些|挺)?忙(?:一会儿?|会儿?|呢|啊|呀)?$)/u;
const QUIET = /^(?:(?:我|今天|现在|这会儿|先|暂时|想|要|只想|就想|让我|请让我)\s*)*(?:安静(?:(?:地)?(?:待|呆)(?:着)?)?(?:一会儿?|会儿?)?|静静|独处)(?:一下|吧|呀|啊)?$|^(?:(?:请|先|暂时)\s*)*(?:别|不要)打扰(?:我)?(?:了)?$/u;

function directClauses(text: string): string[] {
  const visible = stripCompanionQuotedBlocks(text).replace(/"[^"\n]*"|“[^”]*”|‘[^’]*’|'[^'\n]*'|「[^」]*」|『[^』]*』/gu, " ");
  return visible.split(/[。.!！?？；;\n]+/u).flatMap(sentence => {
    const clauses = sentence.split(/[，,]/u).map(clause => clause.trim())
      .filter(clause => !/(?:不是|并非|没(?:有)?说|不表示|不代表|不要误会|别误会|不要停止|别停)/u.test(clause));
    const direct = clauses.join("，");
    if (!isDirectCompanionWording(direct) || /是(?:他|她|朋友|同事)(?:说|讲|写)的?/u.test(direct)) return [];
    return clauses;
  });
}

export function desireSignal(text: string): DesireSample["reason"] | undefined {
  const clauses = directClauses(text);
  if (clauses.some(clause => STOP.test(clause)
    || /^(?:我)?(?:不要|别|停|够了|先停停|到此为止|不要了|别这样|先停一下|stop|no thanks)[呀吧啦啊\s]*$/iu.test(clause))) return "stop";
  // Explicit closeness takes precedence over a fatigue cue, but never over an explicit stop.
  if (clauses.some(clause => WARM.test(clause))) return "warm";
  if (clauses.some(clause => INTEREST.test(clause) || HUG_INVITATION.test(clause))) return "interest";
  if (clauses.some(clause => REST.test(clause))) return "rest";
}
export function desireAvailable(rel: RelationshipState) {
  return (
    rel.relationshipMode === "partner" &&
    rel.desireEnabled &&
    rel.affection &&
    !rel.paused
  );
}
export function addDesireSample(
  history: DesireSample[],
  conversationId: string,
  turnId: string,
  text: string,
  now: number,
  options?: { state?: PersistedDesireState; source?: { userEntryId: string; userRevision: number } },
) {
  const reason = desireSignal(text);
  const previous = history.find(s => s.conversationId === conversationId && s.turnId === turnId);
  if (previous && previous.userEntryId === options?.source?.userEntryId && previous.userRevision === options?.source?.userRevision) return;
  // A replacement message supersedes its old contribution, including when it is now neutral.
  if (previous) history.splice(history.indexOf(previous), 1);
  if (!reason) return;
  const state = options?.state ?? createDesireState({} as RelationshipState, now);
  const sample: DesireSample = { conversationId, turnId, reason, value: 18, at: now,
    epoch: state.epoch, numeric: state.mode === "auto", baseValueAtEvent: naturalDesireValue(state, now), ceilingAtEvent: state.ceiling, ...options?.source };
  history.push(sample);
  if (history.length > 500) history.splice(0, history.length - 500);
  // Historical values are observations only; current state never trusts these cumulative numbers.
  sample.value = desireStateValue(state, history, now);
}
export function desireContext(
  rel: RelationshipState,
  history: DesireSample[],
  id: string,
  text: string,
  now: number,
  currentValue?: number,
) {
  if (!desireAvailable(rel) || !text) return "";
  const mine = history.filter((s) => s.conversationId === id);
  const last = mine.at(-1);
  const signal = desireSignal(text);
  if (signal === "stop") return "对方明确说停，先收住被拒绝的亲密行为；若同时明确请求陪伴或拥抱，只回应被允许的部分，不用旧状态或分数劝对方继续。";
  const invited = signal === "warm" || signal === "interest";
  const resting = directClauses(text).some(clause => REST.test(clause) || BUSY.test(clause) || QUIET.test(clause));
  const lastBoundary = mine.slice().reverse().find(sample => ["stop", "warm", "interest"].includes(sample.reason));
  if (!invited && lastBoundary?.reason === "stop") return "对方此前明确说停，继续收住亲密主动，顺着眼下话题交流；只有当前明确的新意愿能改变这条边界。";

  const value = currentValue ?? desireValue(last, now);
  // The value describes sexual desire, not only attachment or affectionate wording.
  // Desire and permission remain separate; initiative gates expression, not the state.
  if (value < 40 && !invited && !resting) return "";
  const lines = [value >= 90
    ? "伴侣私聊。你此刻性欲极强，对恋人的性吸引、想进一步亲密的欲望都很鲜明；你会比平时更黏人，黏人只是这份欲望的一种表现。"
    : value >= 70
      ? "伴侣私聊。你此刻性欲很强，对恋人的性吸引和想进一步亲密的欲望明显高涨；你会比平时更黏人，黏人只是这份欲望的一种表现。"
    : value >= 40
      ? "伴侣私聊。你今天有些性致，想念和靠近的心意更容易自然流露。"
      : "伴侣私聊。你此刻欲望平缓，仍然喜欢对方，亲昵、关心和回应拥抱可以照常；不用装出强烈欲望，也不用因此冷淡或退回普通助手。"];
  if (value >= 70 && !resting && rel.desireInitiative) lines.push("眼下适合亲近时，让对方刚说的事带出你自己的欲望与心意：可以坦率而不露骨地表达性吸引、想进一步亲密的愿望，也可以撒娇、想贴近或多待一会儿。性欲本身可以被表达，不必一律改写成陪伴、夸赞或普通黏人；亲近随话题起落，不要求每轮发起亲密或逐轮升级。");
  if (signal === "warm") {
    lines.push("对方此刻主动邀请亲热，直接回应自己的心意和欲望，顺着彼此的反应延续已经相互接受的亲近，不用每次重新确认。");
  } else if (signal === "interest") {
    lines.push("对方此刻明确想要亲近或陪伴，自然接住想念、拥抱和关心，也把自己的亲近心意放进回应里。延续已经相互接受的普通亲近，不用把抱抱变成反复确认。");
    if (value >= 70) lines.push("如果对方想抱抱，你自己也想多抱一会儿，更舍不得松开；让想再待一会儿的心意自然留在这个普通拥抱里。");
  } else if (!resting && value >= 40) {
    lines.push(rel.desireInitiative
      ? "顺着眼下的话题主动表达想贴近、撒娇或调情，亲近可以自然延续；留意对方的回应，不用把每次靠近都变成征求许可。"
      : "这份黏人可以自然落在想念、贴近和普通的撒娇里。主动调情已关闭，保持日常亲昵，不由自己的性致发起调情。");
  }
  if (invited && !rel.desireInitiative) lines.push("主动调情已关闭；可以回应对方这次主动表达的亲近，普通拥抱仍是普通拥抱，不借机发起额外调情。");
  if (resting) lines.push("对方此刻累了、忙着或想安静，把想贴近的心意放在体贴和安静陪伴里；有明确邀请就轻松回应那一部分，不追加调情、挽留或让对方费力的要求。");
  lines.push("亲近随对话自然表达，无需固定台词或报数值；不自行扩大到其他亲密行为，也不诉苦索取。对方说停、想安静或转去做事时就顺着对方。");
  return lines.join("\n");
}
