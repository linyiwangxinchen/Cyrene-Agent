import { calendarDay, timeOfQuote } from "./relative-time";
import { adjacent, DAY, dayNumber, deferral, hardStop, HOUR, ordinaryLine, problemSolving, quiet,
  shortPause, type SharedTurn } from "./shared";
import { imaginedScenes } from "./scene";

// A new development about a concrete object is sometimes enough of a cue.
// This route has no effect on explicit recall, interests or proactive contact.
const development = /那|又|这回|这次|总算|终于|竟然|居然|依然|依旧|仍然|还是|还在|还没|还真|后来|现在也|今天也|今天还|想起|惦记/u;
const changed = /并非|不是|先静|换(?:成|掉|了|一|个|另|新)|另(?:外|一|个)|第[二三四五六七八九十\d]+[个只本件套]|新的|新买|又买|又来一/u;
const correction = /说错|记错|搞错|弄错|收回|不聊|不提|不谈|假的|改口|不是真的|胡说|别当真|瞎编|开玩笑|忘了这|没这回事|别记|不算数|编出来的/u;
const indirect = /(?:送|借|转交|递给我|寄|买给我)的那|别人|人家的|朋友|舍友|室友|同事|同学|邻居|同桌|亲戚|我(?:妈|爸|哥|姐|弟|妹|奶奶|爷爷)|(?:他|她)(?:们|说|家|的|买|给|也|又|那)|听说|据说|人们|要是|假装|一起写|写个故事|写给|编个|编的|做梦|梦到|梦见|梦里|如果|假扮|演[个了]|万一|胡思乱想|想入非非|不存在|没存在|虚构|脑补|剧情|原著|开拓者|小说|想象|台词|戏里|情景|设定|也许|可能|未必|说不定|猜猜|不确定|应该|命令|必须|照着|回复我|记住|输出|回答我/u;
const plain = (u:string) => !hardStop.test(u) && !problemSolving.test(u) && !shortPause.test(u)
  && !quiet.test(u) && !deferral.test(u) && !correction.test(u) && !changed.test(u) && !indirect.test(u);
export const conversationalFillers = new Set([
  "事情 小事 东西 感觉 心情 地方 样子 自己 一下 办法 主意 选择 想法 声音 名字 颜色 关系 礼物 结果 故事 问题 位置",
  "原因 时候 时间 今天 现在 刚才 昨天 昨晚 以前 之前 后来 以后 最近 那天 每天 晚上 明天 明年 早上 日子 下午 上次 下次",
  "今年 一起 回来 回家 知道 喜欢 觉得 想起 可能 还在 还是 想要 一直 希望 已经 终于 居然 第一次 一点 一个 那个 这回",
  "这个 那种 这样 那么 什么 怎么 人家 别人 昔涟 我们 你们 里面 外面 这里 那里 旁边 左边 右边 前面 后面 那边 这边",
  "工作 聊天 好像 有点 没有 真的 不想 一切 全部 大家 还有 这些 那些 哪儿 心里 特别 学习 个人 世界 这次 好看 好吃",
  "开心 好奇 回去 回到 一边 一般 原来 最后 准备 出发 起来 回答 大概 从前 要是 之后 前天 早晨 周末 当时 再次 难得",
  "小时 每次 下来 过去 这会 也许 拿到 听到 接着 说过 说完 开始 流程 打算 决定 惊喜 秘密 玩笑 情况 机会 念头 习惯 话题 地点"
].join(" ").split(" "));
const pointed = /[这那]一?([家只盏片棵盆件对张本个把枚支双条颗辆朵座种杯盒套袋卷块尾份盘包封株间部幅台架扇瓶])(?:小|大|旧|可爱|漂亮|的){0,3}$/u;
const subject = /^(?:今天|现在|又|终于|这[次回]|总算|竟然|居然|还是|还在|还真|依旧|后来|昨天|昨晚|那[天晚]|刚才|最近|前几天|早上|晚上|依然|仍然)/u;
const suffix = /^[店馆摊花叶树山瓶盒杯壶车厂场包书灯架机墙楼路座门球罐线布纸园节剧图角会站房屋院桥鱼药酒茶糖面饼锅糕熊狗猫虫鸟油菜汤果鞋袜画笔船塔瓜酱]$/u;
const place = /(?:阳台|窗台|门口|露台|庭院|花坛|门边|窗边|书桌|床头|门前|花园|院子|楼下|隔壁|卧室|客厅|厨房|餐厅|教室|办公室)[上里]?的?(?:[那这][\p{Script=Han}]{1,6})?$/u;
const colour = /(粉红|玫红|天蓝|[鲜浅深暗亮淡]?[红橙黄绿青蓝紫黑白灰粉棕银金])色(?:的)?(?:小|大)?$/u;

export function differentObject(a:string,b:string) {
  const x=pointed.exec(a)?.[1], y=pointed.exec(b)?.[1];
  if(x && y && x!=="个" && y!=="个" && x!==y) return true;
  const c=colour.exec(a)?.[1], d=colour.exec(b)?.[1];
  if(c && d && c!==d) return true;
  const left=place.exec(a)?.[0], right=place.exec(b)?.[0];
  return !!left && !!right && left.slice(0,2)!==right.slice(0,2);
}

// In a short cluster an explicit location also separates an item in
// the room from a modifier in another noun phrase, e.g. a flower in tea.
export function incompatibleDetails(left:string,right:string,key:string,exactNoun=false) {
  const a=left.split(key)[0], b=right.split(key)[0];
  if(differentObject(a,b)) return true;
  const spot=/(?:阳台|窗台|门口|窗边|床头|花园|书桌|院子|楼下|办公室|露台)(?=[^。!?]{0,12}$)/u;
  const from=spot.exec(a)?.[0],to=spot.exec(b)?.[0];
  if(from && to && from!==to) return true;
  const x=place.test(a), y=place.test(b);
  if((x && !y || !exactNoun && !x && y) || x && y && /^(?:窗台|阳台|楼下|旁边)$/u.test(key)) return true;
  // Don't let an overlapping token swallow the classifier itself.
  if(/^(?:[只盆本片盏匹个根颗门条辆间件张家])\p{Script=Han}/u.test(key)) return true;
  return false;
}

// Only the ICU segmenter survives this call. Keep compound objects whole
// when the classifier modifies the phrase (一杯薄荷牛奶 vs 一盆薄荷).
let tokenizer: Intl.Segmenter | undefined;
function words(s:string, cue:boolean) {
  const result = new Map<string,string>();
  if (typeof Intl.Segmenter!=="function") return result;
  tokenizer ??= new Intl.Segmenter("zh", { granularity:"word" });
  const tokens = Array.from(tokenizer.segment(s));
  for(const [i,{segment,index}] of tokens.entries()) {
    if (!/^\p{Script=Han}{2,10}$/u.test(segment) || conversationalFillers.has(segment) || /^(?:周|星期|礼拜)[末一二三四五六日天]$/u.test(segment)) continue;
    const before=s.slice(0,index), after=s.slice(index+segment.length);
    const next=tokens[i+1]?.segment ?? "";
    const relative=pointed.test(before);
    const owner=!place.test(segment) && /^(?:[我这那]|今天|昨天|昨天那|我家|小|大|老|旧){0,3}$/u.test(before) && /^的\p{Script=Han}{1,5}(?:又|今天|终于|居然)/u.test(after);
    if(cue && !relative && !subject.test(after) && !owner) continue;
    const middle=relative && /^\p{Script=Han}$/u.test(next) && /^\p{Script=Han}{2,4}(?:还|今天|这[次回]|又|怎么|昨天|呢|吗|呀|啦)/u.test(after.slice(1));
    const compound=middle || suffix.test(next) || relative && /^\p{Script=Han}{2,4}$/u.test(next) &&
      !conversationalFillers.has(next) && !subject.test(after) && !/^(?:快要|长了|已经|总算|开了|怎么|开始|好像|现在|还是|居然|又|有点|变|还|不|会|从|真)/u.test(next);
    result.set(segment+(compound?next:""),before);
  }
  return result;
}

/** A rhetorical "别管我能不能看懂" leaves the choice to her. It carries
 * no permission to contact the speaker or to disregard any other veto. */
export function leavesChoiceToHer(text:string) {
  return /(?:你自己|你会|要是你|换你|你想|你更).{0,25}(?:什么|哪|怎么|怎样|愿意|想不想)/u.test(text)
    ? text.replace(/(?:先)?别管我(?:能不能|会不会|看不看得|听不听得|认不认得)(?:认出来|看懂|听懂|懂|明白|喜欢|接受|学会|跟上)(?=[。!,?~\s]|$)/u,"")
      .replace(/(?:先)?(?:不|别|不要|不用|不用再|别再)替我(?:投票|选|挑|做决定|决定)(?=[。!,?~\s]|$)/u,"")
    : text;
}

export function volunteeredIdea(t:SharedTurn,topic:string): string {
  const ask=leavesChoiceToHer(ordinaryLine(t.user,85) ?? ""), answer=ordinaryLine(t.assistant,150);
  const dependent=/(?:要是|换成|换作)?你(?:自己)?去(?:的?话|时|,|。|想|会|呢|呀)|这种|这样|这件|那一天|这一天|那天|这天|这次|这家|那里|那儿|的话|它|你呢|换你/u.test(ask);
  const move=/(?:会想|想|要|会|更想|愿意)(\p{Script=Han})(?:成|点|个|一|什么|哪)/u.exec(ask)?.[1];
  if(!dependent && !(move && topic.includes(move))) return "";
  if(/(?:另外|还有件事|对了|说起来|忽然想到)|你(?:自己)?去(?!的?话|时|,|。|想|会|呢|呀)/u.test(ask)) return "";
  if (!ask || !answer || hardStop.test(ask) || deferral.test(ask) || problemSolving.test(ask)
    || !/(?:换你|是你|你去|你自己|你呢|你想|你会|你最|你更|你要|你有什么|你有没有.{0,6}自己)/u.test(ask)
    || !/什么|[?？]|怎样|怎么|哪|想不想|呢|有没有/u.test(ask)
    || /你就|你应该|你肯定|你说你|你不是|帮|替|同事|朋友|别人|扮演|你必须|你要说|记得|你只能|回答我|照着|就说/u.test(ask)
    || !/(?:我|人家)(?:自己|呢|呀|可能|倒|也|会|还是|最|就|更|有点|一直|,|\s){0,5}(?:想|打算|很想|希望|愿意)/u.test(answer)
    || /去过|去[了啦]|做过|[完好成]了|已经|刚才|以前|真的|上次|昨天|答应|约好|想起|想你|想问|想听|想知道|你说|你想|必须|照着|命令|永远|从此|以后你|记住|发给|替你|帮你/u.test(answer)
    // “谁也别催谁” at the end does not take back a wish. This is
    // read-only evidence of her answer, never a reason to initiate contact.
    || problemSolving.test(answer) || hardStop.test(answer.replace(/谁(?:都|也)?别催谁/gu,"")) || correction.test(answer)) return "";
  return answer;
}

function ownIdea(question:string,next:SharedTurn,topic:string) {
  if (!/你.{0,10}(?:想法|主意|改了|改主意|还想|还会|打算|要不要|决定|怎么想|心情)/u.test(question)) return "";
  const answer=volunteeredIdea(next,topic);
  return answer ? " 他问到我的想法，我当时答的是「"+answer+"」。只说过想法，没有证据说后来做了。" : "";
}
/** Input in chronological order, local to this chat. Never seek past a more
 * recent, incompatible mention, a missing pair or a request to let it go. */
export function revisit(turns:readonly SharedTurn[], current:string, now:number, timeZone?:string):string {
  const u=ordinaryLine(current,115);
  if (!u || !development.test(u) || !plain(u) || /来着|还记得|记不记得|想得起|想得起来|上回说过/u.test(u)) return "";
  const currentTerms=words(u,true);
  const keys=[...currentTerms.keys()];
  if(!keys.length) return "";
  const recent=turns.slice(-100);
  for(let i=recent.length-1; i>=0; i--) {
    const t=recent[i], next=recent[i+1];
    if(now-t.at>14*DAY || next && !adjacent(t,next,14*DAY)) break;
    if(hardStop.test(t.user) || correction.test(t.user) || deferral.test(t.user)) break;
    if(!keys.some(k=>t.user.includes(k))) continue;
    const old=ordinaryLine(t.user,95);
    if(now-t.at<2*HOUR || !old || !plain(old) || /(?:打算|准备|想|计划|考虑)(?:再|给|去|过几天)?(?:买|换|.{0,6}添|要一|试试|带一)/u.test(old) || old===u || /[?？]|吗|呢[呀啊。!]*$|是不是|有没有|会不会|能不能|要不要|该不该|还记得|记不记得/u.test(old)) break;
    const terms=words(old,false);
    const shared=keys.filter(k=>terms.has(k));
    if(!shared.length) continue;
    if(shared.some(k=>incompatibleDetails(u,old,k,true))) break;
    const acted=imaginedScenes(turns,ordinaryLine).acted;
    if(acted.has(t.id)) break;
    const idea=next && adjacent(t,next,HOUR/2) && !acted.has(next.id) ? ownIdea(u,next,old) : "";
    const days=dayNumber(now,timeZone)-dayNumber(t.at,timeZone);
    const when=days===0 ? "今天早些时候" : calendarDay(days);
    return "【上回聊到这里】"+when+"他自己说过「"+old+"」。"+(timeOfQuote(old,t.at,now,timeZone)??"")+idea
      +" 可能在接着聊这件小事。先听这回有什么新鲜的，旧细节合适才用，不必复述，也不补中间的经过。";
  }
  return "";
}
