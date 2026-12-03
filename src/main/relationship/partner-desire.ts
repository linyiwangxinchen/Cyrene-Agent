import type { DesireSample, RelationshipState } from "../../shared/companion";

import { desireValue } from "../../shared/companion";
import { isDirectCompanionWording, stripCompanionQuotedBlocks } from "./companion-learning";

const HOUR = 3600000;
const STOP =
  /(?:不要|不想|别再?|停止|停下|不许)(?:再|继续|要|被|和我|跟我|和你|跟你|这样|这么|那么|的|了|一点|\s){0,4}(?:调情|亲热|亲[我你亲]|吻[我你]|亲近|亲密|撩[我你]|抱[我你]|碰我|摸我)(?!的)/u;
const REST = /^(?:(?:我|今天|现在)(?:真的|有点|实在|也|想|要)?)?(?:好累|很累|累了|想睡觉|要睡觉|去睡觉|睡觉|想静静|先忙|难受|不舒服|需要休息)/u;
const WARM =
  /(?:^|但是|但|不过|可是)(?:(?:我|人家)(?:也|现在|今天|还是)?)?(?:想|可以|来|让我|给我)(?:要)?(?:亲你|亲我|吻你|吻我|亲亲|和你亲热|跟你亲热)/u;
const INTEREST = /(?:^|但是|但|不过|可是)(?:(?:我|人家)(?:也|现在|今天|还是)?)?(?:想你了|想抱你|想(?:要)?你?抱抱(?:我|你)?|抱抱我|给我(?:一个)?拥抱|今晚陪我|喜欢你)/u;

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
  if (clauses.some(clause => INTEREST.test(clause))) return "interest";
  if (clauses.some(clause => REST.test(clause))) return "rest";
}
export function desireAvailable(rel: RelationshipState) {
  return (
    rel.recordHistory &&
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
) {
  const reason = desireSignal(text);
  if (
    !reason ||
    history.some(
      (s) => s.conversationId === conversationId && s.turnId === turnId,
    )
  )
    return;
  const mine = history.filter((s) => s.conversationId === conversationId);
  const last = mine.at(-1);
  const previous = desireValue(last, now);
  const recent = mine.filter(
    (s) => now - s.at < 4 * HOUR && s.reason === reason,
  ).length;
  const value =
    reason === "stop"
      ? 0
      : reason === "rest"
        ? Math.max(0, previous - 16)
        : Math.min(
            100,
            previous +
              Math.max(
                2,
                Math.round((reason === "warm" ? 33 : 12) / (1 + recent)),
              ),
          );
  history.push({ conversationId, turnId, reason, value, at: now });
  if (history.length > 500) history.splice(0, history.length - 500);
}
export function desireContext(
  rel: RelationshipState,
  history: DesireSample[],
  id: string,
  text: string,
  now: number,
) {
  if (!desireAvailable(rel) || !text) return "";
  const mine = history.filter((s) => s.conversationId === id);
  const last = mine.at(-1);
  const signal = desireSignal(text);
  if (signal === "stop") return "对方明确说停，先收住被拒绝的亲密行为；若同时明确请求陪伴或拥抱，只回应被允许的部分，不用旧状态或分数劝对方继续。";
  if (signal === "warm")
    return "伴侣私聊。可以真诚表达自己的欲望，也可以依此刻的感受婉拒，听对方的回应。";
  if (signal === "interest") return "对方此刻明确想要亲近或陪伴，可以自然回应想念、拥抱和关心；只回应当前表达的亲近，不自行扩大到其他亲密行为。";
  if (signal === "rest") return "对方此刻累了或想休息，体贴地回应眼前的需要，少让对方费力；疲惫本身不等于拒绝所有亲近。";
  const lastBoundary = mine.slice().reverse().find(sample => ["stop", "warm", "interest"].includes(sample.reason));
  if (lastBoundary?.reason === "stop" && now - lastBoundary.at < 12 * HOUR) return "对方此前明确说停，继续收住亲密主动，顺着眼下话题交流；只有当前明确的新意愿能改变这条边界。";
  if (rel.desireInitiative && desireValue(last, now) >= 40)
    return "伴侣私聊。你今天有些性致；如果眼下话题、对方的状态和边界合适，可以先调情一句，等对方回应。";
  return "";
}
