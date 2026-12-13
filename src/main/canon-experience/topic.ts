import { CYRENE_EPISODES, type CyreneEpisode } from "./episodes";
import { CYRENE_SOURCES } from "./sources";
import { earlierEpisode, relatedEpisode } from "./episode-match";
import { detailClues, focusDetail } from "./close-reading";
import { refersToStory, tellingOrder, toldSubject, type HeardExchange } from "./told";

const compiled = CYRENE_EPISODES.map(episode => ({
  episode, keys: episode.anchors.map(value => value.toLowerCase().split("+")),
}));
const byHash = new Map<string, number>(CYRENE_SOURCES.map(s => [s.sha256, s.page]));
export const cyreneSourcePage = (sha256: string) => byHash.get(sha256);
const norm = (s: string) => s.slice(-1500).normalize("NFKC").toLowerCase().replace(/[\s「」『』《》“”‘’]/gu, "")
  .replace(/出(?:了|了那|了那个)?小村庄|从(?:那个|那座|小)?村庄出发/gu, "从村子出发")
  .replace(/三千多万|3000万|三千萬/gu, "三千万").replace(/(?:毛毡戳戳乐|羊毛氈)/gu, "羊毛毡");
const exitTopic = /换(?:个|一?下)?(?:话题|件事)|先?不(?:提|谈|聊|说|讲)(?:这个|那个|这些|那件事|往事|剧情|了)|说点别的|说正事|到此为止|别再(?:说|问|提)|不想(?:听|聊|说|谈)|先不问|无关|打住|题外话|翻篇|回到现实|别剧透|不要剧透/u;
const newSubject = /(?:今天|刚才|现在|周末|今晚|明天|刚刚|昨天|我家|我这|下班|楼下|公司|同事|工作|群里|微信|帮我|开会|编译|测试|代码|睡不着|我饿|我累|我去|我买|我刚|我想吃|你在干[嘛吗]|早安|晚安|好想你|抱抱)/u;
const anaphora = /(?:当时|那时|那会|那[个些段件本支张首只场封棵句话位两几次里边年天份人把晚]|这[个些段件本支张首只场封棵句话位几次里份]|后来|然后|接着|接下|继续|再讲|说下去|最后|起初|还[有记]|还剩(?:下)?(?:几|多|哪|什么|谁)|(?:确实|亲[眼耳]|实际|真)(?:听|看|知|记)|是[谁否]|是不是|真的|没想起|想不起来|记不清|好奇|算啦|算了|[她它他][们呢又说当的]|^(?:那|所以|可|你|再|还|有)?(?:怎么|为何|为什么|多久|哪[儿里个位几]|什么|还有|对吗|再后来|接下来|然后|所以|还记得|嗯|哦))/u;
const otherDomain = /(?:同事|开会|面试|甲方|客户|上班|朋友聚会|公司|吃什么|外卖|点餐|文件|电脑|代码|快递|我家|我老家|旅游攻略|公交|酒店预订|火车票)/u;
const historical = /那次|那时|那会|当年|当时|过去|出发前|原著|主线|往事|曾经|小时候|逐火|轮回|故事里/u;
const uncertainty = /(?:不确定|拿不准|说不准|怎么知道|没听清|确定吗|记得|不记得|忘[了记]|有印象|有把握|你猜的|想起来|想得起来|听谁说)/u;
// "Did you remember *everything*?" asks about the speaker's memory itself.
// A detail question ("do you remember the name?") stays with the same event.
const extentOfRecall = /(?:什么|所有|一切|全部|每一|每件|三千万|都能|全都).{0,10}(?:记得|记住|想起|记清)|(?:记得|记住).{0,12}(?:全部|每一|一切|轮回里所有)|记忆.{0,9}(?:完整|齐全|清楚|恢复|找回|回来|还剩)|(?:真正|到底|确实|真|清楚|还能够|还能)(?:够)?记得(?:的|哪些|什么)|(?:只剩|还剩|记得).{0,6}(?:片段|零星)/u;
const lore = /剧情|原作|原著|主线|开拓者|翁法罗斯|逐火|哀丽秘榭|迷迷|往昔的涟漪|黑塔女士|如我所书|三月七|岁月祭司|来古士|欧洛尼斯|白厄|刻律德菈|海瑟音|神悟树庭|阿格莱雅|德谬歌|一页永恒/u;
const notStory = /(?:我(?:今天|明天|昨天|准备|打算|正要|给你(?:准备|买|寄|带|送)|要去|妈|爸|同事|朋友|生日)|咱(?:们|俩)(?:昨天|今天|上周|明天)|我(?:想|要)?(?:送|带|寄)你|刚买|我家的|我家那|我养的|出差|赶车|扎(?:破|到)手|打包行李|旅游|回老家|看一下代码|你吃[过饭]|你困[了吗]|你忙[吗不]|你想我|我爱你|接吻|我先走|听歌|推荐(?:一|几)|你在做什么)/u;
const endOnly = /^(?:嗯+|哦+|好(?:的|啦|吧)?|知道啦|明白了|晚安|到这吧|谢谢|先这样|不问了|算了)[啊呀哦吧~!！.。,，]*$/u;
const stopBeforeSubject = /^(?:(?:先|今天|我|还是|这次|那就|我们|暂时){0,4})(?:先?别|先?不想|不希望|不愿意?|不许|不要|不用|不再)(?:(?:让)?你)?(?:再|继续|跟我|和我|给我)*(?:提|问|讲|说|聊|听|剧透|回忆|想起)/u;

// A direct request to hear about her old life can start with a small memory. An
// everyday word, a greeting or the name of the world on its own never qualifies.
// A reaction or a question about motive can omit its subject. It must still
// describe the preceding exchange. A concrete new task or everyday object wins.
const sceneReaction = /(?:听|看|写|读|说|讲|想|做|问|走|聊)(?:完|到|的时候|过后|下去|起来|起那)|(?:那一刻|那一瞬|这句话|那句话|这番|这段|那段|他|她|它).{0,10}(?:就|会|能|还|也|不|又|真)|(?:靠近|面对|发现|知道|明白|改口|见到|遇到|听见|醒来|出发|回去|离开|回来).{0,7}(?:后|时|之前|以后|之后)|(?:你|她|他)(?:有没有|有|真|会|当时|那时候|想|就|还){0,3}(?:直接|试图|开口|跟上|说出来|说出口|问出来|停下来|帮上|认出来)|(?:你想|你会|你愿意)(?:先|再|接着|继续).{1,5}哪|^(?:那|是|你|因为|所以){0,3}(?:怕|担心|好奇|愿意|觉得|相信|舍不得|害怕|在意|难过|高兴|看出|后悔|没想过|想过|希望|有想过|想不想)|(?:也|还|要|得|也得|能)(?:靠你|靠他|靠她|自己|从头|继续|再去|坚持|再试|等他|等你)/u;
const asksFurther=/(?:临别|当初|临近|当场|那会儿|说起|答应|解释|先前|门后|事先|回忆|剩下|见证|通话|见到|现出|揭晓|出发|临走|故事|隔着|挂断|碰到|刚醒).{0,22}(?:[?？]|什么|谁|哪|怎么|吗|呢)|你(?:认同|刚才说|说他|说她|听见).{0,22}(?:你觉得|这句话|是指|什么意思|什么|谁|[?？])/u;
const reactionAfter = /(?:之前|以后|之后|的时候|那一刻|过后|话音刚落).{0,19}(?:[?？]|会不会|有没有|吗|呢|么|什么|谁|哪|几|怎么|为什么)|(?:是|听|从|因为|看).{0,5}(?:语气|口气|话里|声音|反应|眼神|表情|动作).{0,14}(?:所以|觉得|看出来|听出来|让你|吗|呢|[?？])/u;
const talkOfNow = /^(?:对了|说起来|说到这|另外|顺便|话说|诶|那个|嗯|[。!,，…]){0,5}(?:你|咱们|我们)?(?:这几天|今天|现在|最近|这阵子|平时|平常|这周|明天|下个?周|刚才)/u;
const merchandise = /手办|立牌|周边|海报|同人图|抽卡|配队|复刻|光锥|展会|漫展|卡池|游戏账号|出货|联名款|cos服|同款|挂件|手机壳|抱枕|贴纸|攻略|游戏直播|痛包|徽章|谷子店/u;

// “我又…” starts a different person's experience. Shared objects or words
// like “后来” and “记不清” by themselves do not make it part of her story.
const personalReport = /^(?:(?:嗯|哦|噢|对了|然后|话说|刚才|昨天|今天|不过|其实|那个|那|诶|哎|啊|[,。…]){0,6})我/u;
const discussing = /(?:我(?:也|就|只是|就是|还|是|有点|倒是|倒|有些|好|特别|想|可|真|觉得){0,5}(?:好奇|听|再听|问|猜|以为|记得|记错|不记得|知道|不太懂|没听|想起|理解|忘了|没懂|的意思|说的是|觉得|没想到|不明白|在想|还以为|听说|来猜|替你|误会|没关系)|我在.{0,8}等你.{0,6}(?:时|那会)|我说的.{0,8}(?:对|是)|我们|我和你|我跟你)/u;
function newPersonalSubject(text: string) {
  if (text.length < 5) return false;
  if (personalReport.test(text) && !discussing.test(text)) return true;
  return /(?:你家|我家|我这边|我们家|刚到家|我朋友|我昨天|我刚才|我今天|我同事|我室友|我们公司|我妈|我爸|你那里|下班后|下课了|这周末|明早|明晚)/u.test(text)
    || /^(?:顺便问下|你知道|你会|你能|你可以|能不能).{2,20}(?:怎么|怎样|哪里|在哪|哪家|多少钱|该不该|要不要)/u.test(text)
       && !historical.test(text) && !/[他她它]/u.test(text);
}

function mentionsDetail(episode: CyreneEpisode, text: string) {
  // A lone character such as 手 in 手机 is weak evidence after a topic change.
  if (episode.details.some(k => (k.length >= 2 || text.length <= 5) && text.includes(k))) return true;
  if (text.length > 36 || !/[?？]|吗|呢|呀|怎么|为什么/u.test(text)) return false;
  const words = text.match(/[\p{Script=Han}]{3,}/gu) ?? [];
  return words.some(group => {
    for (let i = 0; i <= group.length-3; i++) {
      const term = group.slice(i,i+3);
      if (!/[他她我的你吗呢就了是也在]/u.test(term) && episode.fact.includes(term)) return true;
    }
    return false;
  });
}

const asksForStory = /(?:想听|讲讲|说说|聊聊|谈谈|回忆一下|讲一?个|讲一?件|讲一?段|说一?件|讲点|讲一?点|说点|分享一?件|讲给我|和我讲|跟我讲)/u;
const herPast = /(?:你|昔涟)(?:你|的|自己|小时候的|当时的|在那边的){0,3}(?:过去|往事|童年|小时候|以前的(?:事|生活)|旧事|回忆)|以前的你|曾经的你|翁法罗斯.{0,9}(?:小时候|以前|那时候|往事|回忆|小事|日常|生活|从前|童年)|过去在翁法罗斯|哀丽秘榭.{0,6}(?:生活|小时候|童年|日常|往事)/u;
const nextStory = /^(?:还想听|想再听|再(?:给我|和我)?(?:来|说|讲)|换)(?:另)?一?(?:段|件|个)(?:呢|啊|嘛|吧|往事|小事|故事|回忆|别的|吗|可以吗|给我听)*[。.!?~…]*$/u;
const everyday = ["secret-study","nymph","swing","felt","trees","cards","hands","books"];
const village = ["swing","saviour-card","future-weight"];
const requestsRepeat=/(?:上回|上次|昨天|之前|以前|先前|刚才).{0,9}(?:你讲|给我讲|你说|说的|讲过|那件往事|讲的|那段往事)|(?:再讲|再说|再听).{0,6}一(?:遍|次)/u;
const invitation=(s:string)=>asksForStory.test(s) && herPast.test(s)
  && !/咱俩|我们俩|我和你|你和我|我跟你|你跟我|假如|假设|编个|编一|写个|写一|扮演|改变了|有什么关系|怎么理解|我们认识|写信|自编|续写|电影|动画片|童话书|童话故事|这个童话|课外书|那本书|这个小说/u.test(s);
function previousInvitation(user:string) {
  const text=norm(user);
  if(stopBeforeSubject.test(text) || exitTopic.test(text) || otherDomain.test(text) || notStory.test(text)) return;
  if(nextStory.test(text)) return "next";
  if(invitation(text) || lore.test(text) && /讲|说|以前|还记得|那次|后来|当时/u.test(text)) return "invited";
}

interface StoryOptions {
  available?: (episode: CyreneEpisode) => boolean;
  limit?: number;
  /** The host supplies only verified turns from this conversation. Lazy:
   * ordinary exchanges should never pay for scanning an old story list. */
  prior?: () => readonly HeardExchange[];
  /** Replies to prior turns in the current window, aligned with turns. */
  replies?: readonly string[];
}

/** Resolve turns in order. The source of a topic is a user turn, never an assistant's unsupported guess.
 * Returning an empty list matters: neither a single shared bigram nor an old completed subject opens a scene. */
export function selectEpisodes(turns: readonly string[], options: StoryOptions = {}): CyreneEpisode[] {
  let active: { episode: CyreneEpisode; weight: number }[] = [];
  const heard=new Map<string,number>();
  const told = new Set<string>();
  let subjects = everyday;
  let seen:string[]|undefined;
  const remembered = ()=> seen ??= options.prior ? tellingOrder(options.prior(),previousInvitation) : [];
  for (let i=Math.max(0,turns.length-6);i<turns.length;i++) {
    const input=turns[i];
    const text = norm(input);
    if (!text) continue;
    if (endOnly.test(text) || stopBeforeSubject.test(text)) { active = []; continue; }
    const change = exitTopic.exec(text);
    const fresh = change ? text.slice((change.index ?? 0) + change[0].length) : text;
    if (change) active = [];
    if (!fresh) continue;
    if(!active.length) heard.clear();
    for(const [rank,t] of active.entries()) heard.set(t.episode.id,rank);
    const matches: typeof active = [];
    for (const {episode, keys} of compiled) {
      let weight = 0;
      for (const parts of keys) {
        if (parts.every(k => fresh.includes(k))) weight = Math.max(weight, parts.join("").length + (parts.length - 1) * 2);
      }
      if (weight && (!options.available || options.available(episode))) matches.push({ episode, weight });
    }
    const explicit = lore.test(fresh);
    const requested=invitation(fresh);
    // A different work with its own title isn't a cue to choose a random
    // memory of her childhood, even if both plots have similar endings.
    if(!explicit && !matches.length && /《[^》]+》/u.test(input)) { active=[]; continue; }
    if (merchandise.test(fresh) && !/(?:原著|剧情|故事里|那段回忆|那次|当时)/u.test(fresh)) { active = []; continue; }
    if (!explicit && !requested && !requestsRepeat.test(fresh) && (newPersonalSubject(fresh)
      || talkOfNow.test(fresh) && !historical.test(fresh) && !matches.length)) { active = []; continue; }
    // A name from the question is not enough to abandon a specific
    // setting ("the swing by the lake" vs the performance in the village).
    const here=active.filter(t=>detailClues(t.episode,fresh)>0);
    const sameMoment=here.some(t=>detailClues(t.episode,fresh)>1) && matches.length &&
      matches.every(m=>m.episode.page!==here[0].episode.page && detailClues(m.episode,fresh)===0);
    if(sameMoment && !/换|说回|再说|回到|另一|别的|说到/u.test(fresh)) matches.length=0;
    if (!matches.length && active.some(t=>t.episode.page===48) && extentOfRecall.test(fresh)
        && !change && !otherDomain.test(fresh) && !notStory.test(fresh) && !newSubject.test(fresh)
        && !/(?:我们俩|咱们|你和我|我说的|我告诉|我的事|我给|昨天|上周|这周|手机)/u.test(fresh)) {
      const memory=CYRENE_EPISODES.find(e=>e.id==="fragments");
      if(memory && (!options.available || options.available(memory))) matches.push({episode:memory,weight:6});
    }
    // A specific new anchor wins. A name alone can point into a previous
    // scene instead of opening the most common episode for that character.
    if (heard.size>=2 && !change && !requested && !otherDomain.test(fresh) && !notStory.test(fresh)
        && !newPersonalSubject(fresh) && (!newSubject.test(fresh) || /说回|回到|刚才那个|再说/u.test(fresh))) {
      const previous=earlierEpisode(fresh,heard);
      if(previous && !active.some(a=>a.episode===previous.episode) && matches.every(m=>
        m.episode===previous.episode || m.weight<=3 && !m.episode.details.some(k=>k.length>=2 && fresh.includes(k)))) {
        matches.splice(0,matches.length,{episode:previous.episode,weight:previous.score+4});
      }
    }
    if (matches.length !== 1 && !requested && !change
        && (explicit || !otherDomain.test(fresh) && !notStory.test(fresh) && (!newSubject.test(fresh) || historical.test(fresh)))) {
      const related = relatedEpisode(fresh,active[0]?.episode.page);
      if (related && (!here.length || matches.length>0 || related.score>=5 && !sameMoment)) {
        const current=matches.find(m=>m.episode===related.episode);
        if (current) current.weight+=related.score;
        else if (!matches.length && (!options.available || options.available(related.episode))) {
          matches.push({episode:related.episode,weight:related.score});
        }
      }
    }
    const repeat=requestsRepeat.test(fresh) && /再听|再讲|再说|还想听|一遍/u.test(fresh)
      && !otherDomain.test(fresh) && !notStory.test(fresh) && !change && !/你和我|我和你|我们|咱俩|假如|假装|演的|编的/u.test(fresh);
    if(!matches.length && repeat) {
      const prior=remembered();
      const match=[...prior].reverse().find(id=>refersToStory(fresh,id))
        ?? (/那(?:件|段|个)往事/u.test(fresh) ? prior.at(-1) : undefined);
      const episode=match && CYRENE_EPISODES.find(e=>e.id===match);
      if(episode && (!options.available || options.available(episode))) matches.push({episode,weight:4});
    }
    if (!matches.length && !change && !otherDomain.test(fresh) && !notStory.test(fresh)
      && (!repeat && requested || (active.length && nextStory.test(fresh)))) {
      if (requested) subjects = /童年|小时候|哀丽秘榭/u.test(fresh) ? village : everyday;
      const order=remembered();
      const fixed=i<turns.length-1 && options.replies?.[i] ? toldSubject(options.replies[i]) : undefined;
      // A visible telling fixes that earlier choice. When first opening
      // a new story, prefer an untold one, then the least recently heard.
      const rank=(id:string)=>id===fixed ? -2 : order.indexOf(id);
      for (const id of [...subjects].sort((a,b)=>rank(a)-rank(b))) {
        if (told.has(id) || active.some(row => row.episode.id === id)) continue;
        const episode = CYRENE_EPISODES.find(item => item.id === id);
        if (episode && (!options.available || options.available(episode))) {
          matches.push({episode, weight: 4});
          break;
        }
      }
    }
    if (!explicit && (otherDomain.test(fresh) || notStory.test(fresh))) active = [];
    else if (!explicit && !historical.test(fresh) && /(?:村里|村子|村庄|小村)/u.test(fresh)
      && !/那[份个次]|还记得|当初|离开|以前|启程|粉色.+礼物/u.test(fresh) && !active.length) active = [];
    else if (matches.length) {
      active = matches;
      for (const row of matches) told.add(row.episode.id);
    }
    else if (newSubject.test(fresh) && !historical.test(fresh)) active = [];
    else if (!here.length && !asksFurther.test(fresh) && !anaphora.test(fresh) && !uncertainty.test(fresh) && !(fresh.length <= 40 && (sceneReaction.test(fresh) || reactionAfter.test(fresh))) && !/^(?:一共|多少|几[样本次个份]|到底|后来|接下去|(?:我)?(?:还想|想再)听|再多说|说详细|真的吗|为啥|哪[个件样一]|可不可以|真的假的|是不是真的)/u.test(fresh)
      && !active.some(({episode}) => mentionsDetail(episode, fresh))) active = [];
    if (active.length) active = active.map(({episode, weight}) => ({
      episode, weight: weight * 0.68 + 3 * episode.details.filter(k => k.length >= 2 && fresh.includes(k)).length,
    })).sort((a, b) => b.weight - a.weight);
  }
  return active.slice(0, Math.max(0, options.limit ?? 3)).map(r => r.episode);
}

export function episodeReference(episode: CyreneEpisode): string {
  const source = CYRENE_SOURCES[episode.page - 1];
  return source.chapter + "《" + source.title + "》" + episode.lines.map(([a,b]) => a === b ? a : a + "–" + b).join("、");
}

export function renderStoryRecall(episodes: readonly CyreneEpisode[], current = "", replies: readonly string[] = []): string {
  if (!episodes.length) return "";
  const question = norm(current);
  const open = /讲讲|说说|聊聊|聊起|印象怎么样|印象如何|什么感受|想听|说一点|说一点点|讲一点|讲一件/u.test(question)
    && !/哪些|梳理|总结|完整|从头|详细|一[共一]|都带了|都装了|全部|分别|每一|清单|时间线|到底|一口气/u.test(question);
  const close = /算啦|就算了|没有?关系|没事的|只是好奇|就问问|随口(?:一问|问的)/u.test(question)
    && !/[?？]|到底|什么|哪个|哪一|几[样个]|多久|怎么|那就|接着讲|还是讲|为什么|能不能|谁/u.test(question);
  const closing="对方只是随口好奇，已经在收尾。前面的解释和细节别重说一遍。可以很短，不追问，也不把未经证实的事认成忘了。";
  // A request to tell a story needs a beginning. Keep the rest available
  // for the next turn, when the listener decides which way to go.
  const firstOnly=open && /想听|讲讲|聊聊|说一件|讲一点/u.test(question)
    && !/怎么|什么|后来|一起|究竟|印象|最后|原因|谁|哪|对话|两位/u.test(question);
  const focused=firstOnly ? episodes.slice(0,1) : episodes;
  const aside=close ? "" : focusDetail(focused,question,replies);
  // An invitation to remember her feelings is different from asking her
  // to confirm a premise or to apply an old constraint to life today.
  const reflection=!close && !/对吧|对吗|那么就|所以|是不是|那就是|也就是|难道|确定是|现在|如今|今天|我们|咱们|那我|还剩|还能/u.test(question)
    && /为什么|怎么|怎样|那时|当时|心里|印象|你觉得|什么变化|什么感受|哪里来的|什么联系/u.test(question);
  const boundary=reflection ? "我心里有数就好，问到才说　" : "当时能确定的范围：";
  return [
    "【昔涟的往事】原著中的开拓者与现在聊天的人是不同的人。记在心里就好，不报出处，不主动强调身份区别。",
    ...focused.map(e => "〔" + e.perspective + " · " + e.title + "〕" + e.fact + (e.limit ? "\n" + boundary + e.limit : "")),
    ...(aside ? ["想到的细节　"+aside] : []),
    "那是我自己的往事。我可以说当时多想做的那件事、记得特别清楚的一句话，也会分清听来的和猜的。问话和玩笑不会增加记忆。没提到的事仍然说不准，不等于当时没想过、没发生或后来忘了。" + (reflection ? "只有对方真的在问的那一处需要说清，别在结尾替他纠正一个他没说过的误会。" : ""),
    ...(/原话|逐字|一字不差|原句|一字一句|哪几个字/u.test(question) ? ["记得大意就说大意。具体措辞要有把握才当成原话。"] : []),
    close ? closing
      : open ? "我最先想起的是哪个瞬间？让对方也听见那一刻。有一个小细节就够了，后来的事可以留给下回再聊。"
      : extentOfRecall.test(question) ? "对方问到了记忆本身。可以先聊记忆当时是什么样的，留一个还记得的片段慢慢说。刚才说过的内容不必再说一遍。"
        : "说到他刚好问的地方。能确定的，放心说。拿不准的地方一句就够了，别解释自己怎么判断的。顺着问下去也可以只是想多听一点，前面没说错的不用改口。",
  ].join("\n");
}
