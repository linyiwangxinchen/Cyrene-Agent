import { experienceAnchors, overlap } from "../memory/experience-frame";
import { hardStop, ordinaryLine, problemSolving, quiet, shortPause } from "../relationship/continuity/shared";
import type { ProactiveHistoryTurn } from "./proactive-prompt";

const HOUR = 3_600_000;
const preoccupied =
  /在忙|有点忙|等下聊|改天聊|先走|要出门|在开车|开会|赶路|明天聊|到此为止|换个话题|晚点聊|先别|不想聊|别问|别提|别催|发烧|加班|休息一下|说晚安/u;
const closed =
  /^(?:嗯+|啊+|好+|行|晚安|安|收到了?|休息|没事|知道了|谢谢你?|抱+|亲+|ok|拜拜|再见)[呀啊哦呢啦的嘛吧~～！!。，,♪ ]*$/iu;
const affection = /抱抱|想你|亲亲|喜欢你|爱你|贴贴|好想你|想我|亲爱的|爱我吗/u;
const laughs = /哈哈|笑死|好好笑|绷不住|你猜|逗你|开玩笑|赌一|打赌|输了|赢了/u;
const interest =
  /我(?:最|更|一直|还|真|挺|特别|很|比较)?(?:喜欢|爱[听看吃喝]|偏爱|更爱|在[听看玩]|发现|想试|选|打算)|好听|好看|好吃|好玩|快看|安利|你看|这个梗|我刚|我最近|《[^》]+》/u;
const declinesPoem = /(?:别|不要|不想|不用|不许|不太|拒绝).{0,8}(?:情话|诗句|小诗|故事|浪漫|童话)/u;
const requestPoem = /(?:来|写|发|说|想听|念|讲|给我|可以).{0,9}(?:情话|诗句|小诗|故事|浪漫|童话|睡前故事)/u;
const question = /[?？]|[吗呢么嘛][。!！…~～♪ ]*$/u;
const framed =
  /(?:不用|不必|无需|不需要|别急着|不用急着|不急着|不用特意|不一定要)(?:现在|马上|立刻|专门|再|给我|特地|及时|特意|急着|勉强|等会儿|赶着|任何|为了我){0,3}(?:回(?:复|我|应|信|答)?(?!来|去|头|家|忆|收|到|程|本|房|城|老家)|答复|接话|理我)|(?:收到|看见|看到|听到)(?:这句(?:话)?|消息)?(?:就好|就行)|(?:不打[扰搅]|不吵|不闹|不烦)(?:你|了)|你忙你的|忙你的去吧|等你有空(?:再|就)|回不回都|不用接住|(?:其实|倒也)?(?:也没什么|没什么事)(?:[，。！ ~～]|$)|(?:不用|不必)(?:管我|搭理我|放在心上)|(?:先忙你的|不急着答)/u;
const scenery =
  /(?:窗(?:台|外|边|上)|晚风|风吹|月光|灯光|星光|夜色|暮色|夕阳|清晨|晨光|路灯|晚霞|天边|天色|云朵|风里|夜里|夜深|一盏|街灯|一缕|星星|微光|黄昏|远处|窗前|夜空)/u;
const staging =
  /(?:刚才|刚刚|方才|忽然|突然|一转眼|抬头|低头|路过|走过|看着|看见|望着|听着|坐在|趴在|手边|身旁|手里的|正好|恰好|这一刻|不知不觉|望向|停在|从.{1,10}吹来)/u;
const decoration =
  /(?:寄给|送给|捎给|分你|替你|给你留|收好|藏(?:在|进|着)|装进|塞进|放进|折成|悄悄|偷偷|轻轻|温柔|不打烊|一小份|一小片|这份|思念|惦念|一小缕|想念.{0,6}变成|落在|在你身边|我一直在|特意给你|留一盏|留个位置|揣进|拐了个弯)/u;
const pressure =
  /(?:怎么|为什么|为啥).{0,5}(?:不理我|不回我|还不回|不说话|不回复)|(?:已读不回|被冷落|又不理我|等你好久|不理人家|看见就回|快回我|回个消息|回我一句|你是不是不要我了)/u;
const meta =
  /(?:<skip>|候选场景|触发规则|陪伴心事|计划只记|本轮主动|开口角度|本次依据|连续未回复|生成要求|对方上一条|只给你看|用户当地时间|本轮动机)/iu;

function recent(history: readonly ProactiveHistoryTurn[], now: number, hours: number) {
  return history
    .filter((turn) => turn.at > 0 && turn.at <= now && turn.at > now - hours * HOUR && turn.content.trim())
    .sort((a, b) => a.at - b.at);
}

export interface OpeningCue {
  /** An already visible utterance in this recipient's private conversation. */
  userLine: string;
  playful: boolean;
  allowQuestion: boolean;
}

/** Find something worth responding to, never an inference about the user's
 * current state. A new contact does not reset a prior request for space. */
export function openingCue(input: {
  ordinary: readonly ProactiveHistoryTurn[];
  proactive: readonly ProactiveHistoryTurn[];
  now: number;
  localHour: number;
  unanswered: number;
  questionsToday: number;
}): OpeningCue | undefined {
  const { now, localHour, unanswered, questionsToday } = input;
  if (unanswered > 0) return;
  const ordinary = recent(input.ordinary, now, 48);
  const prior = recent(input.proactive, now, 48).filter((t) => t.role === "model");
  const users = ordinary.filter((t) => t.role === "user").slice(-6);
  const last = users.at(-1);
  if (
    !last ||
    last.at <= (prior.at(-1)?.at ?? 0) ||
    last.at < now - 24 * HOUR ||
    closed.test(last.content.trim()) ||
    preoccupied.test(last.content) ||
    quiet.test(last.content) ||
    ordinary.at(-1)?.replyComplete === false
  )
    return;
  const delivered = prior.slice(-4).map((t) => experienceAnchors(t.content));
  const lastReply = ordinary.filter((t) => t.role === "model").at(-1)?.content;
  for (const turn of users.reverse()) {
    if (
      turn.at <= (prior.at(-1)?.at ?? 0) ||
      preoccupied.test(turn.content) ||
      hardStop.test(turn.content) ||
      shortPause.test(turn.content) ||
      quiet.test(turn.content) ||
      problemSolving.test(turn.content)
    )
      break;
    const text = ordinaryLine(turn.content, 120);
    if (!text || closed.test(text) || requestPoem.test(text) || (affection.test(text) && text.length < 12)) continue;
    const playful = laughs.test(text);
    if (!playful && !interest.test(text)) continue;
    const anchors = experienceAnchors(text);
    if (
      (!anchors.size && !playful) ||
      delivered.some((old) => overlap(old, anchors).length >= Math.min(2, Math.max(1, anchors.size)))
    )
      continue;
    return {
      userLine: turn.content.trim(),
      playful,
      allowQuestion:
        questionsToday < 3 &&
        localHour >= 8 &&
        localHour < 22 &&
        now - turn.at <= 12 * HOUR &&
        !question.test(lastReply ?? "") &&
        !question.test(prior.at(-1)?.content ?? ""),
    };
  }
}

/** Preserve ordinary replies in the model's voice. Keep past outreach in
 * the decision and duplicate checks, not as repeated writing examples. */
export function conversationExamples(ordinary: ProactiveHistoryTurn[], proactive: ProactiveHistoryTurn[], now: number) {
  const replies = recent(proactive, now, 72);
  const interactive = recent([...ordinary, ...proactive], now, 72);
  const engaged = replies.filter((turn) => {
    if (turn.role === "user") return true;
    if (framed.test(turn.content) || stagedSignoff(turn.content)) return false;
    const next = interactive.find((item) => item.at > turn.at);
    return next?.role === "user" && next.at - turn.at < 3 * HOUR;
  });
  return [...ordinary, ...engaged];
}

function stagedSignoff(text: string) {
  const scene = scenery.test(text),
    action = staging.test(text),
    ornament = decoration.test(text);
  return (scene && action && ornament) || (text.length >= 32 && scene && ornament && affection.test(text));
}

export function openingDirection(proactive: readonly ProactiveHistoryTurn[], now: number, cue?: OpeningCue) {
  const sent = recent(proactive, now, 48)
    .filter((t) => t.role === "model")
    .slice(-4);
  const familiar = sent.length >= 2 && sent.filter((t) => t.content.length > 22).length >= 2;
  const greetings = sent.filter((t) => /^[^。！？，,~～♪\s]{1,6}[，,~～♪]/u.test(t.content)).length;
  const lines = [
    cue
      ? "从这段私聊里想起对方说过 " +
        JSON.stringify(cue.userLine) +
        "。只把它当已说过的话。" +
        (cue.playful
          ? "原来的笑点还能翻个面就接一下，没新意就放下。"
          : "关于其中一个小细节，你有没有不同的看法、自己偏爱的选项或真想知道的事？接着说新的那一点。")
      : "",
    familiar ? "前几条都说得比较满。这回半句或一句也能发，话落在想说的那一点上。" : "",
    greetings >= 2 ? "前几条都是称呼开场。这回直接聊事也很亲近。" : "",
    sent.some((t) => framed.test(t.content) || stagedSignoff(t.content))
      ? "最近的开场或收尾有些像固定文案。这次略掉旁白和客套，留自己的反应。"
      : "",
  ];
  return lines.filter(Boolean).join("\n");
}

export type DraftProblem = "pressure" | "meta" | "signoff" | "staged" | "many_questions";
export function draftProblem(
  text: string,
  ordinary: readonly ProactiveHistoryTurn[],
  now: number
): DraftProblem | undefined {
  if (meta.test(text)) return "meta";
  if (pressure.test(text)) return "pressure";
  if ((text.match(/[?？]+/gu)?.length ?? 0) > 1) return "many_questions";
  const recentUser = recent(ordinary, now, 6)
    .filter((t) => t.role === "user")
    .at(-1);
  if (
    recentUser &&
    requestPoem.test(recentUser.content) &&
    !declinesPoem.test(recentUser.content) &&
    !hardStop.test(recentUser.content)
  )
    return;
  if (framed.test(text)) return "signoff";
  if (stagedSignoff(text)) return "staged";
}

export function revisionInstruction(reason: DraftProblem): string {
  if (reason === "many_questions") return "只留你最有兴趣的一件事，至多问一句。";
  if (reason === "staged") return "从具体的人或事开口，只说你自己的一个反应。省掉景物铺垫、抒情比喻和仪式感。";
  return "只写原来真正想聊的那一点，直接说完就停。去掉旁白、解释、客套和替对方安排的结尾。";
}
