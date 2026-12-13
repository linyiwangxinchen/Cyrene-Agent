import { CYRENE_EPISODES, type CyreneEpisode } from "./episodes";

/**
 * A second route into a reviewed note. Exact anchors are still authoritative.
 * This small index is built entirely from the published notes, never from
 * queries, model replies, limits on knowledge, or a person's conversation log.
 */
const entities = /往昔的涟漪|卡芙卡|银狼|莉维娅|披索|缇宁|记忆的花|星穹列车|螺丝咕姆|哀丽秘榭|神悟树庭|翁法罗斯|阿格莱雅|德谬歌|如我所书|一页永恒|欧洛尼斯|奥赫玛|刻律德菈|吕枯耳戈斯|赞达尔|开拓者|海瑟音|来古士|长夜月|三月七|赛飞儿|黑塔|万敌|那刻夏|白厄|迷迷|缇安|遐蝶|丹恒|风堇|凯撒|若虫|岁月祭司|帕西提亚|大墓|阿卡迪亚|命运重渊|神谕牌|水晶花|岁月迷宫|创世涡心|留影石机|圣城/gu;
const generic = /^(?:回到|回头|前面|再说|说回|这个|那个|刚才|离开|愿意|时间|喜欢|感觉|应该|想听|好奇|关系|清楚|笑话|怎么|什么|怎样|哪[个些]|多少|还是|因为|后来|最后|只是|那些|这些|过去|当时|时候|那时|现在|之前|已经|一直|自己|知道|记得|记忆|告诉|想起|发现|第一|看到|听到|说过|开始|觉得|为什么|有没有|想知道|之后|以后|对方|原来|明明|真正|大家|好像|那次|有点|这么|这样|第一次|有些|名字|这样子|一起|真的|可能|事情|故事|那会|然后|终于|原本|一点|当初|到底)$/u;
const boundaries = /[我你他她它谁吗呢啊呀诶嘛着了的是也让就跟给在说问都和有可不]|[^\p{Script=Han}0-9]/gu;
const hasEntity = new RegExp(entities.source, "u");
const fold = (s:string) => s.normalize("NFKC").replace(/小蝶/gu,"遐蝶").replace(/粉色头发/gu,"粉头发")
  .replace(/(?:初见|见到|遇见)三月(?!七|份|底|\d)/gu,"初见三月七")
  .replace(/请托|拜托/gu,"请求").replace(/梦里|梦中/gu,"梦境")
  .replace(/沐浴|泡澡/gu,"洗澡").replace(/结尾|收尾/gu,"尾声").replace(/合写/gu,"一起写")
  .replace(/(?:相同|同样|同一(?:个|种)?)的?结局|结局(?:老|总|一直|始终|又|都)(?:是|还|都)?(?:一样|相同|没变|不变)/gu,"同一结局")
  .replace(/(?:偷偷|悄悄)(?:地)?/gu,"悄悄").replace(/之前|以前/gu,"从前");

function terms(text: string) {
  const normal = fold(text);
  const names = new Set(normal.match(entities) ?? []);
  const spans = new Map<string, number>();
  const plain = normal.replace(entities, " ").replace(boundaries, " ");
  for (let size = 4; size >= 2; size--) {
    for (let start = 0; start <= plain.length - size; start++) {
      const word = plain.slice(start, start + size);
      if (word.includes(" ") || generic.test(word) || spans.has(word)) continue;
      spans.set(word, start);
    }
  }
  return { names, spans };
}
const frequency = new Map<string,number>();
const named = new Map<string,number>();
const index = CYRENE_EPISODES.map(episode=>{
  const { names, spans }=terms([episode.title, episode.fact, ...episode.anchors, ...episode.details].join(" "));
  const words = new Set(spans.keys());
  for (const word of words) frequency.set(word, (frequency.get(word)??0)+1);
  for (const name of names) named.set(name,(named.get(name)??0)+1);
  return { episode,names,words };
});
const lookingBack = /当时|那时|那次|那会|那一|那回|那场|当年|先前|后来|第一次|以前|之后|以后|醒来|之前|过去|时候|时[，,]|还记得|忍不住|想起|记不记得|初见|当初/u;
const aboutHer = /你|人家|昔涟|涟漪|迷迷/u;
const addressing = /[?？]|为什么|怎么|讲讲|聊聊|说说|什么|想听|还记得|谈谈|是哪|是谁|吗|呢/u;

function overlap(query:ReturnType<typeof terms>,row:typeof index[number]) {
  const words: string[] = [];
  const taken: Array<[number, number]> = [];
  for (const [word, start] of query.spans) {
    if (!row.words.has(word)) continue;
    const end = start + word.length;
    if (taken.some(([a,b]) => start < b && end > a)) continue;
    words.push(word);
    taken.push([start,end]);
  }
  const specific=words.filter(w=>w.length>=3 || (frequency.get(w)??0)<=3);
  return {words,specific};
}

export interface RelatedEpisode {
  episode: CyreneEpisode;
  score: number;
}

/** A named participant needs a second clue. With no name, require several
 * independent, distinctive clues and a question about her past. A repeated
 * word, or every overlapping part of a single long word, only counts once. */
export function relatedEpisode(text: string, page?:number): RelatedEpisode | undefined {
  if (text.length<5 || text.length>220 || !addressing.test(text)) return;
  const retrospective=lookingBack.test(text) && aboutHer.test(text);
  // Retelling a movie, another book or a story the pair wrote together
  // can resemble her account of writing the epic. Titles and narrators matter.
  if (!page && !hasEntity.test(text) && /电影|剧透|写信|童话书|童话故事|这个童话|漫画|电视剧|绘本|小说|小朋友|讲给我|给我编|你编的|我编的|咱俩|我们写|我写的|上次|上回/u.test(text)
      && /讲|写|故事|结局|尾声/u.test(text)) return;
  if (!page && !retrospective && !hasEntity.test(text)) return;

  const query=terms(text);
  const candidates:RelatedEpisode[]=[];
  for(const row of index) {
    const shared=[...query.names].filter(n=>row.names.has(n));
    if(query.names.size && !shared.length) continue;
    const {words,specific}=overlap(query,row);
    // Two new independent details can move to a nearby event in a
    // chapter just named by the speaker, even when they omit every name.
    const local=page===row.episode.page && aboutHer.test(text) && specific.length>=2
      && specific.some(w=>w.length>=3 || frequency.get(w)===1);
    if(!shared.length && !local && (!retrospective || words.length<3 || specific.length<2)) continue;
    if(shared.length===1 && !specific.length && words.length<2) continue;
    const score=shared.reduce((sum,n)=>sum+((named.get(n)??1)>10 ? 1 : 2),0)
      + words.reduce((sum,w)=>sum+Math.min(w.length,3)/Math.sqrt(frequency.get(w)??1),0);
    candidates.push({episode:row.episode,score});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const [best,next]=candidates;
  if(!best || best.score<2.9 || next && next.score>best.score*.82) return;
  return best;
}

const resume = /先前|回头看|说回|回到|回过头|回头说|再说|接着刚才|还是说|回头想|刚才那个|前面那个|之前那个|先前那|还是问|聊回|提回|再问问/u;
const pointing = /那[个件把张位只场句话回次时]|当时|提到|所说|刚才|说到|你说|他那|她那|你当|你对|你怎|你问|你认|你提/u;

/**
 * Reopen only an earlier branch grounded in this short run of questions.
 * A unique, specific noun can stand in for the whole first question. The
 * name of a recurring participant needs an explicit return or another clue.
 */
export function earlierEpisode(text:string, seen:ReadonlyMap<string,number>):RelatedEpisode|undefined {
  if(seen.size<2 || text.length>160 || !addressing.test(text)) return;
  const back=resume.test(text);
  if(!back && !pointing.test(text)) return;
  const query=terms(text);
  const candidates:RelatedEpisode[]=[];
  for(const row of index) {
    if(!seen.has(row.episode.id)) continue;
    const names=[...query.names].filter(n=>row.names.has(n));
    if(query.names.size && !names.length) continue;
    const {words,specific}=overlap(query,row);
    if(!specific.length && !(back && names.length) && words.length<2) continue;
    if(!back && !names.length && words.length<2 && !specific.some(w=>w.length>=3 || frequency.get(w)===1)) continue;
    const score=names.length*(seen.get(row.episode.id)===0 ? 2.5 : 1.5)+words.reduce((n,w)=>n+w.length/Math.sqrt(frequency.get(w)??1),0);
    candidates.push({episode:row.episode,score});
  }
  const [best,next] = candidates.sort((a,b)=>b.score-a.score);
  if(!best || best.score<1 || next && next.score>=best.score*.8) return;
  return best;
}
