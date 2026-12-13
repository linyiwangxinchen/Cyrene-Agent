/** Only the identity of a reviewed episode survives here. Never copy a
 * storyteller's extra details into a fact about her past. */
export interface HeardExchange {
  user:string;
  assistant:string;
  at:number;
  position?:number;
}

const signatures: [string,RegExp,RegExp][] = [
  ["secret-study", /占卜/u, /偷偷|悄悄|偷学|撞见|发现|躲|害羞|惊喜|吓一跳|认出/u],
  ["nymph", /若虫/u, /麦穗|阳光|太阳|大墓|宫殿/u],
  ["swing", /落叶|叶子|树叶/u, /白厄|秋千|头发|发间|麦田/u],
  ["felt", /羊毛毡/u, /戳|手|学|小蝶|遐蝶/u],
  ["trees", /神悟树庭|树庭|大树/u, /安静|记下来|记下|寂静/u],
  ["cards", /白厄|占卜/u, /水晶牌|带着.{0,4}牌|旧牌|勇气|往前走|小理由/u],
  ["hands", /这双手|我的手|长出.{0,5}手|手漂|手好看|伸出.{0,4}手/u, /漂亮|漂不漂亮|树庭的玩笑|触碰/u],
  ["books", /小蝶|遐蝶|三十二本|32本|辩论/u, /借.{0,4}书|没读|读完|困劲|打瞌睡/u],
  ["saviour-card", /救世主/u, /神谕牌|那张牌|送给白厄|白厄.{0,5}开口/u],
  ["future-weight", /天平|秤盘|砝码/u, /白厄|未来|救世主/u],
];
const notTold=/不记得|没印象|想不起来|记不清|想不起|忘了|不能确定|没有依据|还没讲|下次吧|下回再|改天再|暂时不|讲不了|如果你|假如|就当|你要我编|假装|照你说的|没这回事|没有那回事|没说过/u;

export function toldSubject(reply:string) {
  if(reply.length>500 || notTold.test(reply)) return;
  const hit=signatures.filter(([,subject,detail])=>subject.test(reply) && detail.test(reply));
  return hit.length===1 ? hit[0][0] : undefined;
}

export function refersToStory(text:string,id:string) {
  const cue=signatures.find(([key])=>key===id);
  return !!cue && (cue[1].test(text) && cue[2].test(text)
    || /往事|故事|翁法罗斯|小时候/u.test(text) && cue[1].test(text));
}

export function tellingOrder(turns:readonly HeardExchange[],kind:(u:string)=>"invited"|"next"|undefined) {
  let previous:HeardExchange|undefined;
  const heard=new Map<string,number>();
  for(const turn of turns) {
    const k=kind(turn.user);
    const continuation=k==="next" && previous && turn.at>=previous.at && turn.at-previous.at<=7_200_000
      && (previous.position===undefined ? turn.position===undefined : previous.position+1===turn.position);
    const id=(k==="invited" || continuation) ? toldSubject(turn.assistant) : undefined;
    previous=id ? turn : undefined;
    if(id) heard.set(id,turn.at);
  }
  return [...heard].sort((a,b)=>a[1]-b[1]).map(([id])=>id);
}
