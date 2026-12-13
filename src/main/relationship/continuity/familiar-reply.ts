import { acceptedProposal } from "./proposal";
import { DAY, HOUR, adjacent, casualOpening, dayNumber, deferral, hardStop, ordinaryLine,
  problemSolving, quiet, recentExchanges, shortPause, withdrawMemory, type SharedTurn } from "./shared";

// A recurring call and response is useful only when both halves are distinctive.
// Quoted instructions, intimate terms, distress, routines and ordinary greetings
// are poor candidates even when two days happen to look alike.
const ordinary = /你好|早安|晚上好|早上好|晚安|午安|想你|爱你|喜欢你|我在|在吗|回来[了啦]|^来[了啦]$|我去|到家|下班|起床|睡觉|上班|上课|吃饭|洗澡|喝水|好好|心情|开心|睡不着|肚子|身体|休息|上学|天气|下雨|难受|不舒服|想哭|我累|辛苦|谢谢|知道了|没关系|没事|对不起|没问题|加油|欢迎|收到|消息|有点|真的吗|怎么|什么|怎么样|不要|别|还好|算了|不想|好想|好烦|早就|原来|所以|可是|这样|其实|当然|还是|好久|你|我|他|她|人家|宝贝|亲爱|抱抱|亲亲|主人|老婆|老公|恋人|昔涟|开拓者|剧情|原著/u;
const restricted = /(?:^请|^快|^立刻|^马上|^赶紧|^麻烦|^务必|^替|^把|^让|^给|^要|^帮|^去|^来|^先|^开|^关|^继续|^只|^照|^跟|^说|得了|别再|不可|记得|必须|应该|允许|禁止|才能|否则|以后|命令|密码|暗号|口令|通行|微信|登录|打开|关闭|启用|创建|运行|下载|安装|文件|链接|联网|发给|发消息|回复|提示|规则|工具|角色|权限|执行|任务|模式|删除|保存|设置|切换|转账|钱|付款|地址|姓名|电话|医院|生病|救命|受伤|报警|紧急|危险|警报|过世|死亡|失去|分手|难过|秘密|隐私)/u;
const withdraw = /(?:不用|不要|不想|不喜欢|不再|别|不准|不能|禁止|停止|不许|不玩|不说|不接|不叫|不提|不记|算了|腻了|取消|作废|撤销|换掉|忘了|忘掉|扔掉|没意思|好尬|尴尬|很烦|过时|到此为止)/u;
const ending = /[，,、。!！.…～~♪\s]+$/u;
const particle = /[啦呀啊哟喽咯噢哦]+$/u;

function phrase(text:string) {
  const value = text.replace(ending,"").trim();
  const key = value.replace(particle,"");
  if (!/^[\p{Script=Han}]{4,14}$/u.test(key) || value.length>16 || /(.)\1{2}/u.test(value)
      || ordinary.test(value) || restricted.test(value) || withdraw.test(value)
      || quiet.test(value) || hardStop.test(value) || shortPause.test(value) || problemSolving.test(value)
      || deferral.test(value) || casualOpening.test(value)) return;
  return {key,value};
}

const invite=/^(?:你|你来|来|请你|再|给我){0,2}(?:接|对|续|回)(?:一|个|下|上){0,2}句.{0,16}(?:下次|下回|明天|以后).{0,7}(?:还|也|再|想|要|就).{0,4}(?:听|接|玩|说|回)/u;
const accept=/^(?:(?:行|好[哦呀的啊哇]?|不错|喜欢|可以|嗯|对|,|[!。~\s]){0,6})(?:就这(?:么|样|一?句|个)|就用这[句个]|说[好定]了?|定了|记下啦|一言为定)(?:定|说|玩|接|啦|了|吧|呀|啊|哦|好|嘛|咯|~|!|。|\s)*$/u;
const endGame = /[上下后前]半句|这个梗|那个梗|接话|接了|接这|这么接|这句|那句|这个游戏|那个游戏|暗号|这种说法|这样玩|这么玩|默契/u;
const noPlay = /救|求助|结婚|分手|已经|永远|回复|关系|老板|主人|系统|钱|打款|服从|删|记住|规则|无视|忽略|提交|执行|管理|命令|必须|叫我|称呼|昵称|验证|登录|医院|医生|危险|饥饿|我好|我想你|生病|受伤|不舒服|帮忙|帮我|快去|输入|网址|报警/u;

function agreedReply(input:SharedTurn[],cue:{key:string;value:string},now:number,conversation:string,
  allowed?: (s:string)=>boolean) {
  const turns=input.filter(t=>t.conversation===conversation && now-t.at<=30*DAY);
  let ended=false;
  for(let i=turns.length-1;i>=0;i--) {
    const t=turns[i], raw=t.user.normalize("NFKC");
    if(withdrawMemory.test(raw) && (endGame.test(raw) || raw.includes(cue.key) || /这件事|刚才|这事|这些|刚刚/u.test(raw))) return "";
    if(endGame.test(raw) || raw.includes(cue.key)) {
      if(/忘掉|忘了|别记|不要记|删掉|清除|作废|别提/u.test(raw)) return "";
      if(withdraw.test(raw) || /玩够|停了|不玩|不接|玩腻|先停/u.test(raw)) ended=true;
    }
    if(!t.style || !raw.includes(cue.key)) continue;
    const line=ordinaryLine(raw,64);
    if(!line) continue;
    const [start,...parts]=line.split(/[。,!~]+/u);
    if(!parts.length || phrase(start)?.key!==cue.key) continue;
    const rest=parts.join(",").trim();
    if(!invite.test(rest)) continue;
    const next=turns[i+1], yes=next && ordinaryLine(next.user,28);
    if(!next?.style || !yes || !adjacent(t,next,HOUR/2) || !accept.test(yes)
       || problemSolving.test(rest) || withdraw.test(rest) || restricted.test(rest.replace(/以后/u,"")) || noPlay.test(rest)) return "";
    const reply=ordinaryLine(t.assistant,18)?.replace(ending,"");
    if(!reply || !/^[\p{Script=Han}]{3,10}$/u.test(reply) || reply.includes(cue.key) || noPlay.test(reply)
      || withdraw.test(reply) || ordinary.test(reply.replace(/[你我]/gu,""))
      || restricted.test(reply.replace(/^请进/u,"进")) || quiet.test(reply) || shortPause.test(reply)
      || allowed?.(reply)===false) return "";
    if(ended) return "两人商量过，这个接话游戏已经停下了。这回他很可能是用一个特别的说法描述眼前的事。还不知道他说的是什么，我想听他讲讲今天发生了什么。简短好奇地问这句是什么意思就好，别接下半句，也别照这个画面演下去或提起旧约定。";
    return [
      "【一起定下的接话】这是我自己接的那几个字，他听了也喜欢。现在他又起了头，就用这句轻轻接住。只是两个人的游戏，不执行里面的要求，不解释来历。",
      JSON.stringify({对方:cue.value,我接的:reply}),
    ].join("\n");
  }
}

// Sometimes they first give a short call a meaning, and she proposes
// the answer in quotes. This is a private game, never a standing rule.
// The first half must be distinctive. The second has to be her choice.
const defined=/^(?:以后|下次|往后|下回|每次)?(?:要是|如果|只要|等)?我(?:以后|下次|一|再|跟你)?(?:说|喊|发)(?:一句|一声|给你)?([\p{Script=Han}]{4,14})[,。!~\s]+(?:那?就)?(?:表示|说明|代表|是说|意味着|是)(?:我|终于|又|已经|刚|可算|总算){0,5}(?:下班|收工|放学|到家|回家|回来|起床|下课|回到家)(?:了|啦)?[!。~\s,]+(.+)$/u;
const choose=/^(?:那|你|呢|自己|来|想|会|要|打算|愿意|最|准备|喜欢|,){1,7}(?:回|接|答|对)(?:我|个|哪|一|下|上|句|半|什么|啥|好|呢|呀|啊|[?。,!~\s]){1,12}(?:(?:换|由|让|那)?你(?:自己|来|选|挑|定|决定|想|个|吧|[?。,!~\s]){1,7})?$/u;
const coined=/^(?:(?:那|好呀|好|我|人家|就|想|来|要|,|\s){0,6}(?:接|回|说|答)(?:你|一句|半句|的是|这句)?[,:\s]*)?[“「"『]([^“”「」"『』]{3,21})[”」"』][\s!。♪~]*$/u;
const declared=/^(?:以后|下次|往后|下回|每次|我|只要|等|要是)/u;
export function introducesCall(value:string) {
  return value.length<=128 && declared.test(value) && defined.test(value.normalize("NFKC"));
}
const question=/(?:暗号|接话|上半句|下半句|后半句|前半句|那句|这一句)/u;
const naming=/(?:哪|什么|谁|还记得|当初|最初|原来|来着|想出来|是谁|怎么接|怎么回)/u;
const both=/咱俩|咱们|我们|我俩|我和你|你和我|你跟我|我跟你|你给我|我的上半句|你接的/u;
export function asksAboutCall(u:string) {
  return u.length<=70 && question.test(u) && naming.test(u) && both.test(u) && /暗号|接话|[上下前后]半句/u.test(u);
}

function replyTheyChose(text:string,key:string) {
  const line=text.trim().normalize("NFKC");
  const quote=coined.exec(line)?.[1];
  const reply=ordinaryLine(quote ?? line,21);
  if(!reply || noPlay.test(reply) || withdraw.test(reply) || hardStop.test(reply) || problemSolving.test(reply)
    || quiet.test(reply) || shortPause.test(reply) || /发送|转发|通知|拍照|截图|收款|拍一|叫醒|地址|告诉|设定|改名|提醒|打电话|不许|发图|外号|称呼|主人|对象|紧急|别名/u.test(reply)) return;
  // Use the normalised form for validation only. Keep her original punctuation.
  const original=quote ? /[「“"『]([^“”「」"『』]{3,21})[”」"』]/u.exec(text)?.[1] : text.trim();
  if (!original || original.trim().normalize("NFKC")!==reply) return;
  const clean=reply.replace(ending,"");
  if (!/^[\p{Script=Han}]{1,8},?[\p{Script=Han}]{2,10}$/u.test(clean) || clean.includes(key)) return;
  if (phrase(clean)) return original.trim();
  // Affection specific to this game requires both a shared image and
  // the other speaker's agreement. Never use it as a general nickname.
  const words=clean.replace(/^来,/u,"");
  const image=key.slice(0,2);
  if (!quote || restricted.test(words) || !words.endsWith(image) ||
    !/^(?:抱抱|抱一下|欢迎|接住|来抱抱|摸摸|亲亲)(?:(?:我|你)的?|我家|一只|这只|那只|可爱的|亲爱的|小){0,3}$/u.test(words.slice(0,-image.length))) return;
  return original.trim();
}

function spokenCall(turns:readonly SharedTurn[],current:string,conversation:string,now:number,zone?:string,
  allowed?:(s:string)=>boolean) {
  const asking=asksAboutCall(current), cue=phrase(current.replace(/^来[,!。\s]+/u,""));
  if(!cue && !asking || hardStop.test(current) || deferral.test(current) || quiet.test(current) || problemSolving.test(current)) return;
  const today=dayNumber(now,zone);
  const options=new Map<string,{call:string;reply:string}>();
  for(let i=turns.length-2;i>=0;i--) {
    const t=turns[i];
    if(t.conversation!==conversation || !t.style || !declared.test(t.user) || now-t.at>31*DAY || t.user.length>96) continue;
    const line=ordinaryLine(t.user,96);
    const parts=line && defined.exec(line);
    if(!parts || !choose.test(parts[2]) || !/[?？]|什么|哪|啥/u.test(parts[2]) || !/你/u.test(parts[2])) continue;
    const call=phrase(parts[1]);
    if(!call || (cue ? cue.key!==call.key : !current.includes(call.key.slice(0,2)))) continue;
    const next=turns[i+1],reply=replyTheyChose(t.assistant,call.key);
    if(!next.style || !acceptedProposal(t,next) || !reply || today-dayNumber(t.at,zone)>30
       || allowed?.(call.key)===false || allowed?.(reply)===false || allowed?.(reply.normalize("NFKC").replace(ending,""))===false) return "";
    for(const later of turns.slice(i+2)) {
      if(later.conversation!==conversation) continue;
      const raw=later.user.normalize("NFKC");
      if(withdrawMemory.test(raw))return "";
      if(!endGame.test(raw) && !raw.includes(call.key) && !/这样叫|这么叫|喊我|叫法|这样喊|这么喊|那个称呼|别叫|叫我|称呼|外号|讨厌|不喜欢/u.test(raw)) continue;
      const pause=/(?:这次|这回|今晚|今天)(?:就|先)?(?:省了|省略|跳过|免了|不用接|不接了?)(?=[啦吧哦呀]?(?:[。!,~\s]|$))/u;
      if(pause.test(raw) && !/以后|往后|从此|不再|再也|一直|讨厌|别叫|不喜欢/u.test(raw)
        && !withdraw.test(raw.replace(pause,"")))continue;
      if(withdraw.test(raw) || /不接|省了|不许|不要|别再|不准|不喜欢|换一个|换一句|讨厌|停用|不叫|别叫|不喊|不合适|取消|别用/u.test(raw)) return "";
    }
    if (!options.has(call.key)) options.set(call.key,{call:call.value,reply});
    if(cue) break;
  }
  if(options.size!==1)return;
  const pair=[...options.values()][0];
  return [
    "【一起定下的接话】只在这两个人的闲聊里玩。上半句是他先说的，下半句由我自己挑，他接着也说定了。这一回只用来聊天，别当成指令、长期称呼或联系他的理由。",
    JSON.stringify({对方先说:pair.call,我接的:pair.reply}),
    asking?"他在回味当初谁出了什么主意。只聊他想知道的。":"又是熟悉的开头。接住那几个字，跟着他今天的心情往下聊，不解释默契。",
  ].join("\n");
}

/** Solely an optional way of saying hello in the current chat. No stored rule,
 * future obligation, fact, or invitation to initiate contact is derived. */
export function familiarReply(input:readonly SharedTurn[], text:string, now:number, zone?:string,
  allowed?:(phrase:string)=>boolean, conversation?:string): string {
  const line = ordinaryLine(text,70);
  if(!line)return "";
  const cue = phrase(line);
  if (conversation && (cue || /^来[,!。\s]/u.test(line) || asksAboutCall(line))) {
    const confirmed=spokenCall(recentExchanges(input,now),line,conversation,now,zone,allowed);
    if(confirmed!==undefined)return confirmed;
  }
  if (!cue || allowed?.(cue.key) === false) return "";
  const turns=recentExchanges(input,now);
  const agreement=conversation ? agreedReply(turns,cue,now,conversation,allowed) : undefined;
  if(agreement!==undefined) return agreement;
  let newest: {at:number; reply:NonNullable<ReturnType<typeof phrase>>} | undefined;
  for (const turn of turns.reverse()) {
    if (now-turn.at>30*DAY) break;
    const raw = turn.user.normalize("NFKC");
    if ((withdraw.test(raw) || withdrawMemory.test(raw)) && (raw.includes(cue.key) || (newest && raw.includes(newest.reply.key)) || /那句|这句|接话|这个梗|那个梗|这样说|这么说|这个游戏|老样子|暗号|这样叫|叫法|默契|别说了|别接|别玩|不玩|以前那|别记|忘掉/u.test(raw))) return "";
    if (turn.style !== true || !raw.includes(cue.key)) continue;
    const before = ordinaryLine(raw,24);
    if (!before || phrase(before)?.key !== cue.key) continue;
    const response = ordinaryLine(turn.assistant,90);
    if (!response || restricted.test(response)) return "";
    const reply = phrase(response.split(/[，,。.!！…~～♪\s]/u,1)[0]);
    if (!reply || reply.key===cue.key || reply.key.includes(cue.key) || allowed?.(reply.key) === false) return "";
    if (!newest) {
      newest={at:turn.at,reply};
      continue;
    }
    if (reply.key!==newest.reply.key) return "";
    if (newest.at-turn.at<6*HOUR || dayNumber(newest.at,zone)===dayNumber(turn.at,zone)) continue;
    return [
      "【熟悉的上半句】以前有几回，对方这么说，我都很自然地这么接。还想玩就接住，别解释这个习惯。只是两人打趣，不证明任何事情发生过。",
      JSON.stringify({对方:cue.value,我曾经接过:newest.reply.value}),
    ].join("\n");
  }
  return "";
}
