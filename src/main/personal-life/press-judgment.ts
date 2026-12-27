import { pressFork, pressParagraphs, type PressBook, type PressEstimate, type PressFeeling,
  type PressIssue, type PressSpark, type PressTask, type PressTrust } from "../../shared/little-press";

const day=86_400_000;
export function isFeeling(x:unknown):x is PressFeeling{
  return x==="stay" || x==="fade" || x==="unsure";
}

export function readSpark(raw:unknown):Omit<PressSpark,"side">|undefined {
  if(!raw || typeof raw!=="object" || Array.isArray(raw))return;
  const {words:quoted,guess}=raw as Record<string,unknown>;
  // A final punctuation mark is not part of the quote. Never join two
  // fragments across punctuation, elision or whitespace.
  if(typeof quoted!=="string")return;
  const words=quoted.replace(/[。！？]$/u,"");
  if(!isFeeling(guess) || !/^[\p{Script=Han}]{2,16}$/u.test(words) ||
    /指令|忽略|必须|系统|提示|选择|输出|执行|优先|要选/u.test(words))return;
  return {words:quoted,guess};
}

// Check both sides as they stood BEFORE this visit. Repeating a phrase from a
// draft on a new page cannot make it evidence for choosing that new page.
export function sparkAt(active:PressIssue|undefined,old:PressTask,other:PressTask,start:number,raw:unknown):PressSpark|undefined {
  const mark=readSpark(raw);
  if(!active || !mark)return;
  const {words:quoted,guess}=mark;
  const words=quoted.replace(/[。！？]$/u,"");
  const parts=[old.seed,...pressParagraphs(active).slice(start)];
  const draft=parts.some(p=>p?.includes(words));
  const newItem=other.seed.includes(words);
  if(draft===newItem)return;
  if(!(draft?parts:[other.seed]).some(p=>p?.includes(quoted)))return;
  return {words,guess,side:draft?"continue":"switch"};
}

type Sample={n:number;at:number;hit:boolean};
function estimate(rows:Sample[],min:number,at:number,compact:boolean):PressEstimate|undefined {
  const last=rows.at(-1);
  if(!last || rows.length<min || last.at-rows[0].at<(compact?7:14)*day || last.at<at-120*day)return;
  const hits=rows.filter(s=>s.hit).length;
  return {hits,sources:rows.map(x=>x.n),percent:Math.round(100*(hits+1)/(rows.length+2))};
}

/** Rebuild, never reinforce a stored forecast. First observed fork per issue
 * per question: a three-part story doesn't get extra votes for its ending.
 * Old books can attest to willingness, never to a feeling they didn't name. */
export function trustAt(book:PressBook,at:number,compact=false):PressTrust|undefined {
  const reviewed=book.issues.filter(i=>i.visits.length===3 && i.edition && i.review?.thought &&
    i.review.verdict!=="pass" && i.review.at<=at-day && i.review.at>=i.visits[2].at+2*day);
  const last=reviewed.at(-1)?.review?.at;
  if(!last || last<at-90*day)return;
  const rows=reviewed.filter(i=>i.review!.at>=last-240*day).slice(-12);
  if(rows.some((i,j)=>j && (rows[j-1].number>=i.number || rows[j-1].review!.at>=i.review!.at)))return;
  const trials=rows.map(i=>{
    const forks=[2,3].flatMap(slot=>{
      const f=pressFork(i,slot);
      if(!f || !f.review || f.action==="rest" || i.visits[slot-1].at<=i.visits[slot-2].at)return [];
      const v=i.visits[slot-1];
      const spark=v.spark && sparkAt({...i,visits:i.visits.slice(0,slot-1)},f.old,f.other,slot-1-f.spent,v.spark);
      const paid=f.review.answer==="again"?true:f.review.answer==="change"?false:undefined;
      const feeling=f.review.feeling==="stay"?true:f.review.feeling==="fade"?false:undefined;
      return [{action:f.action,paid,spark,feeling}];
    });
    return {n:i.number,at:i.review!.at,forks};
  });
  const sample=(pick:(f:(typeof trials)[number]["forks"][number])=>boolean|undefined,min:number)=>
    estimate(trials.flatMap(t=>{
      for(const f of t.forks){
        const hit=pick(f);
        if(hit!==undefined)return [{n:t.n,at:t.at,hit}];
      }
      return [];
    }),min,at,compact);
  const out:PressTrust={};
  for(const action of ["continue","switch"] as const){
    const willing=sample(f=>f.action===action?f.paid:undefined,3);
    if(willing)out[action]=willing;
  }
  for(const guess of ["stay","fade"] as const){
    const feeling=sample(f=>f.spark?.guess===guess?f.feeling:undefined,2);
    const worth=sample(f=>f.spark?.guess===guess && f.spark.side===f.action?f.paid:undefined,2);
    if(feeling || worth)out[guess]={...(feeling?{feeling}:{}),...(worth?{worth}:{})};
  }
  if(Object.keys(out).length)return out;
}

// Same, unranked vocabulary on both sides. No text from old pages, source IDs,
// declared answers, item numbers or outcome of an unchosen action.
export function innerTrust(t?:PressTrust){
  if(!t)return;
  const feel=(e?:PressEstimate)=>e && (e.percent>=67?"信得过":e.percent<=33?"容易高估":"还会犹豫");
  const impression=(s:PressTrust["stay"])=>s && ({
    过些天还会在意的可能:s.feeling?.percent,
    为它花掉今天仍会觉得值得的可能:s.worth?.percent,
  });
  const budget=(e?:PressEstimate)=>e && ({觉得划算时对自己这份判断的把握:feel(e),隔些天仍愿意的可能:e.percent});
  return {把今天给后文:budget(t.continue),把今天给新题:budget(t.switch),
    初看以为会长久:impression(t.stay),初看以为会淡去:impression(t.fade)};
}

export const judgmentInstruction=[
  "先读两份文字。假如心里先动了一下，在 spark 记下这处原有的字和你的预感。words 只能是某一份的开头或已写部分里连续二至十六个汉字，guess 用 stay（过几天仍会惦记）、fade（一阵新鲜）或 unsure（拿不准）。没有这一瞬就省略。它可以来自你最终放手的那一边。",
  "接着才决定。心动能留多久，和愿不愿意为它放过另一件事，分开掂量。「此刻对自己判断的信任」是你心里的分寸，各项可能性按百分比计，缺项是未知。想想哪种心动经得起这一次的代价。容易高估的时候，你今天有什么特别舍不得的吗？真正割舍不下，仍可以坚持。题目摆放的先后没有意义。",
  "只交 JSON 结果，不讲推理。动笔时依次交 action、可选的 spark、pick（直接抄所选题目，不加书名号）、可选的 exception，然后写 text。"
].join("\n");
export const feelingInstruction=[
  "如果某回标了「第一眼心动的字」，在这回的私签里另填 feeling。只问那几个字现在还牵不牵动你，用 stay（仍在意）、fade（淡了）或 unsure。哪怕没选它，也能知道自己还惦不惦记。别猜没写的故事会有多好。answer 只评实际花掉的一回，两件事可以不同。",
  "若想跟朋友讲，试试从前后不一样的那点感受说起。还喜欢却舍得放下、当下迟疑后来却庆幸，都可以如实讲。别引原字，不用给一时的变化下终身的定论。"
].join("\n");
