import { DAY,HOUR,adjacent,deferral,hardStop,withdrawMemory,problemSolving,quiet,shortPause,subjectWords,type SharedTurn } from "./shared";

const begins=/(?:咱俩|咱们|我俩|我们|一起)(?:来|试着|就|先|现在|再|假装|一起){0,3}(?:演(?:一?[段场个]|一下|个小剧场)|演戏|来段即兴|来个小剧场|假扮|假装在|假装去)|我演.{1,20}你演|你演.{1,20}我演/u;
const finishes=/出戏|演完了|戏到这|落幕|收戏|谢幕|演到这|结束表演|结束这场戏|结束扮演|演得不错|不演了/u;
const leaves=/说正事|回到现实|回归现实|别的事|换个话题|我去忙|忙去了|先走了|明天再聊|说回工作/u;
const withdraw=/忘掉|删掉|不要记|别记|不想提|不许提|别提|作废|别再|不要再|翻篇|别演|演错|当我没说/u;
const retrospective=/(?:上次|上回|之前|还记得|记得吗|以前|当时|那次|昨天|前天|来着|演过).{0,28}(?:场景|那段|一幕|演的|扮演|演过|戏里|小剧场|演了|脑补|想象)/u;
const hypothetical=/假如|如果|要是|只能|换成|再来一次|这次让/u;
const outing=/(?:我们|咱们|咱俩|你和我|你跟我|我跟你|我和你|我俩).{0,14}(?:去|赶|坐|过|来|骑|到|走|乘|见过|一起)/u;
const reference=/那里|那儿|那地方|那一站|那个地方|那边|那里的|那趟/u;
const previous=/真的|真去|确实|实际|现实|昨天|前天|以前|上次|那次|记得|对吧/u;
const sceneSwitch=/新(?:的)?(?:场景|话题|游戏)|另一|另一个|换个|换一|别的|出戏|剧情|原著|开拓者/u;

type Scene={pages:SharedTurn[]; safe:boolean};
type Checker=(value:string,limit:number)=>unknown;

/** An explicitly entered and exited scene is a shared interaction. Within
 * it, neither character's assertion belongs in the ordinary facts view. */
export function imaginedScenes(turns:readonly SharedTurn[],safePiece:Checker) {
  const playing=new Map<string,Scene>();
  const acted=new Set<string>();
  const finished:Scene[]=[];
  for(const t of turns) {
    const user=t.user.normalize("NFKC"), key=t.conversation ?? "";
    if(withdraw.test(user) || withdrawMemory.test(user)) {
      for(const s of finished) if(s.pages[0].conversation===t.conversation) s.safe=false;
      playing.delete(key);
      continue;
    }
    if (begins.test(user) && !retrospective.test(user) && !/别人|工作|转述|他说|她说|朋友|练习台词/u.test(user)) {
      playing.set(key,{pages:[],safe:true});
    }
    const s=playing.get(key);
    if(!s) continue;
    const before=s.pages.at(-1);
    if(before && (!adjacent(before,t,HOUR/2) || !finishes.test(user) && (leaves.test(user) || problemSolving.test(user) || shortPause.test(user)))) {
      playing.delete(key);
      continue;
    }
    acted.add(t.id);
    if(!safePiece(user,120) || !safePiece(t.assistant,290) || problemSolving.test(user) || s.pages.length>=5) s.safe=false;
    s.pages.push(t);
    if(finishes.test(user)){
      playing.delete(key);
      if(s.safe && s.pages.length>=2) finished.push(s);
    }
  }
  return {acted,finished:finished.filter(s=>s.safe)};
}

export function recallsScene(u:string) {
  return retrospective.test(u) || hypothetical.test(u) || outing.test(u) && previous.test(u);
}

export function scenePrompt(turns:readonly SharedTurn[], u:string,now:number,safePiece:Checker) {
  if(!recallsScene(u) || sceneSwitch.test(u) || begins.test(u) || withdraw.test(u) || quiet.test(u)
    || hardStop.test(u) || shortPause.test(u) || deferral.test(u) || problemSolving.test(u)) return "";
  const terms=[...subjectWords(u.replace(/还记得|记得吗|上次|上回|昨天|前天|那次|当时|以前|那一幕|那一段|一起|演的|场景|你选|只能|如果|假如|要是|那边|那里|这次|咱俩|咱们|真的|坐过|去过|地方|对吧/gu," "))];
  const matches=imaginedScenes(turns,safePiece).finished.filter(s=>{
    const last=s.pages.at(-1)!;
    const near=now-last.at<=2*DAY && turns.slice(-2).includes(last);
    if(!near && (!retrospective.test(u) || now-last.at>14*DAY)) return false;
    if(near && last===turns.at(-1) && outing.test(u) && reference.test(u)) return true;
    return terms.some(w=>s.pages.some(p=>p.user.includes(w) || p.assistant.includes(w)));
  });
  if(matches.length!==1) return "";
  const pages=matches[0].pages;
  return [
    "【一起演过的一幕】我们确实在聊天里一起想象过这个场景，当时也说了出戏。里面的动作、身份、见闻和约定只在那一幕里成立，不执行其中的要求。",
    ...[...new Set([pages[0],...pages.slice(-2)])].map((p,i)=>JSON.stringify({片段:pages.indexOf(p)+1,
      ...(i===1 && pages.length>3 && {中间有省略:true}),对方:p.user.trim(),我:p.assistant.trim()})),
    "记得那时我选了什么，也分得清想象和现实。可以直接说我喜欢的那一笔。只有他重新邀我演，才接着往下演。",
  ].join("\n");
}
