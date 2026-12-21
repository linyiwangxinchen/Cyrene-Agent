import type { LifeCreation, LifeEdition, LifeReading } from "../../shared/personal-life";
import { paintSketch } from "../../shared/life-sketch";

/**
 * Small, complete originals. They are things to encounter, never statements about
 * the reader's preferences or her past. There is no assignment to finish these.
 */
const library = [
  ["空位", "排字工人收了一盒旧铅字。最常用的几个字磨得只剩轮廓。只有排版用的空铅，和出厂时一样新。她拿空铅排了一页，印出来的纸和没印过的纸在灯下有点不一样。"],
  ["走廊尽头", "展厅里贴着画家少年时写的一句话。走到最后一间，相同的字又出现了一次。策展人说，原来的纸条一直只有一张，中间那道墙是透明的。"],
  ["航次表", "周二，甲船八点开，乙船八点一刻开。甲船每隔二十分钟一班，乙船每隔半小时一班。候船室里有两张背靠背的长凳。一个孩子等了一上午，想听两声汽笛同时响。"],
  ["修表铺", "铺子关门了。人们开始路过橱窗时看自己的手表。它们以前差得很远，现在也差得很远。谁也没注意过那只木钟根本没有分针。"],
  ["摘录的背面", "从旧书里滑出一张纸，上面誊着书中最长的一个句子。翻过来，密密麻麻是同一句话，每行比上一行短一点。最后只剩一个地名。"],
  ["三块布", "染坊把三块同样的布分别挂在砖墙、白灰和树影前面。顾客指着树下那一块，问能不能再染得浅一些。伙计把它换到墙边。两人约好等一朵云过去再看。"],
  ["字典勘误", "第九版删掉了一条错释。编辑收到二十三封信，寄信人各自举出了按错释使用那个词的例子。第十版在词条下面添了一行小字，标明这种用法的起始年代。"],
  ["两份演出单", "排练记录上写，末段歇两拍。正式演出单上写，末段歇四拍。录音里只能听见三拍。那一晚观众席上有个人提早拍了一下手。"],
  ["换向", "小工把一段台阶的磨损画了下来。上半段左边浅，右边深；下半段刚好相反。中间平台的窗外是一棵很矮的橘子树。"],
  ["比赛", "跑道长十二格。一枚白子每次走三格，一枚黑子每次退两格。它们从同一格出发。裁判每一步都把刚才有人站过的格子涂掉，直到第一次找不到干净的地方插旗。"],
  ["借书卡", "小说里一对兄弟分家，一个人拿走了全部书，另一个人拿走了装借书卡的小抽屉。十年后，前者记得每本书摆在哪儿，后者还在和几位借书的人通信。"],
  ["空罐", "抽签箱里有四枚形状不一的木块。隔着布摸了三次，他把手缩回来，从口袋里掏出一颗圆石子，问能否把它也放进去。"],
  ["旁白", "纪录片拍一座桥。镜头从桥南走到桥北，一直没有解说。片尾字幕写着，录音那天，两位解说员都以为是对方的段落。"],
  ["小镇统计", "春天清点时，有十七家店卖剪刀。夏天，店主们签了协议，一家只卖一种长度。秋天，镇上出现了一家专门给剪刀加长手柄的店。"],
  ["菜谱", "纸角有个洞，正好漏掉糖的分量。三个学徒各做了一盘，味道相差很大。第二天，他们分别带来三张改好的菜谱，洞还留在同一个地方。"],
  ["地图边界", "旧地图上的小路止于纸边。另一张图上，对面续过来的却有两条路。两位绘图员沿路相向而行，午饭时在一家有前后门的店里碰了面。"],
] as const;

export interface ReadingChoice extends LifeReading { source: "library" | "reader" }
export function shelf(): ReadingChoice[] {
  return library.map(([title, text], index) => ({ id: "book-" + index, title, text, at: 0, source: "library" }));
}

function active(rule:number,group:number){return Boolean((rule>>group)&1);}

/** Check numbers from the released note alone. Do not infer the order of the edits. */
export function ruleDifference(note:string){
  if(!/邻域|非底色|色格/u.test(note))return;
  const pair=/规则\s*(?:从|第)?\s*(\d{1,3})\s*(?:与|和|到|变成|改成|改为|→|、)\s*(?:规则)?\s*(\d{1,3})(?!\d)/u.exec(note.normalize("NFKC"));
  if(!pair)return;
  const a=Number(pair[1]),b=Number(pair[2]);
  if(a===b || a>255 || b>255)return;
  const lines=[];
  for(let i=0;i<8;i++){
    if(active(a,i)===active(b,i))continue;
    const effect=(rule:number)=>"规则 "+rule+" 为"+(active(rule,i)?"非底色":"底色");
    lines.push("邻域 "+i.toString(2).padStart(3,"0")+" 时，"+effect(a)+"，"+effect(b)+"。");
  }
  return "按这段话里的编号核对，"+lines.join("")+"这只能说明规则的不同，不能据此推断动手的先后或成品。";
}

/** A finite row of cyclic cells. Adjacent colours, the centre cell and the rule determine the next row. */
export function weave(palette: string[], seed: string, rule: number): Extract<LifeCreation, { type: "pattern" }> {
  if (palette.length < 2 || palette.length > 6 || palette.some(c => !/^#[0-9a-f]{6}$/i.test(c)) ||
      new Set(palette.map(c=>c.toLowerCase())).size !== palette.length ||
      !/^[0-5]{4,32}$/.test(seed) || [...seed].some(c=>Number(c)>=palette.length) ||
      !Number.isInteger(rule) || rule < 0 || rule > 255) throw new Error("INVALID_PATTERN");
  const rows = [seed], counts = palette.map(()=>0);
  for (let i=1; i<16; i++) {
    const previous=rows[i-1], n=previous.length;
    rows.push([...previous].map((v,j)=>{
      const left=Number(previous[(j+n-1)%n]), right=Number(previous[(j+1)%n]);
      const mask=(Number(left>0)<<2)|(Number(Number(v)>0)<<1)|Number(right>0);
      return active(rule,mask) ? String(1+(left+right+Number(v))%(palette.length-1)) : "0";
    }).join(""));
  }
  for(const row of rows) for(const cell of row) counts[Number(cell)]++;
  return {type:"pattern", palette, seed, rule, rows, counts};
}

/** One character per beat. This is an inspectable, playable score, not evidence of hearing a performance. */
export function compose(melody: string, bpm: number): Extract<LifeCreation, { type: "score" }> {
  if(!/^[0-7]{3,64}$/.test(melody) || !/[1-7]/.test(melody) || !Number.isInteger(bpm) || bpm<40 || bpm>210)
    throw new Error("INVALID_SCORE");
  return {type:"score",melody,bpm,beats:melody.length,rests:[...melody].filter(v=>v==="0").length};
}

/** The contents are her choice. Only the host can draw a position. Repeated words are separate cards. */
export function deal(cards:string[],count:number,seed:number):Extract<LifeCreation,{type:"draw"}> {
  if(!Number.isInteger(seed) || !Array.isArray(cards) || cards.length<2 || cards.length>24 ||
    !Number.isInteger(count) || count<1 || count>cards.length ||
    cards.some(x=>typeof x!=="string" || !x.trim() || x.length>32 || /[\r\n]/.test(x)))throw Error("INVALID_DRAW");
  const positions=cards.map((_,i)=>i);
  let state=seed>>>0;
  const picks=Array.from({length:count},()=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return positions.splice(Math.floor(positions.length*state/4294967296),1)[0];
  });
  return {type:"draw",cards:cards.slice(),picks};
}

/** Read-only facts revealed on a second visit. The earlier judgement survives even if contradicted. */
export function departures(a:number,b:number,stepA:number,stepB:number,end:number){
  const run=(start:number,step:number)=>{
    if(!Number.isSafeInteger(step) || step<1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start<0 || start>=end || end>1440)throw Error("INVALID_CLOCK");
    const values:string[]=[];
    for(let m=start;m<end;m+=step)values.push(Math.floor(m/60)+":"+String(m%60).padStart(2,"0"));
    return values;
  };
  const left=run(a,stepA),right=run(b,stepB);
  return {left,right,both:left.filter(t=>right.includes(t))};
}

export function checkReading(item:LifeCreation){
  if(item.type!=="reading" || item.source!=="library")return;
  const index=library.findIndex(([title,excerpt])=>item.title===title && item.excerpt===excerpt);
  if(index===2){
    const check=departures(480,495,20,30,720);
    return {label:"按原班次计算的上午开船时间",
      text:"甲船 "+check.left.join("、")+"\n乙船 "+check.right.join("、")+"\n同时出发 "+(check.both.join("、")||"无")};
  }
  if(index===9){
    const moves=(step:number)=>Array.from({length:12},(_,i)=>((i+1)*step%12+12)%12);
    const a=moves(3),b=moves(-2);
    return {label:"若按环形跑道试走十二次",text:"起点记作 0。\n白子 "+a.join(" → ")+"\n黑子 "+b.join(" → ")+
      "\n两者同时落在同一格的步数 "+a.flatMap((x,i)=>x===b[i]?[i+1]:[]).join("、")};
  }
}

/** A result belongs to its input, even if a later visit produced the calculation. */
export function latestFinding(pages:LifeEdition[]){
  for(let i=pages.length-1;i>=0;i--){
    const artifact=pages[i];
    if(!artifact.creation)continue;
    for(let j=pages.length-1;j>=i;j--){
      const found=pages[j];
      if(!found.observation)continue;
      const subject=found.checkedEdition ?? (found.creation?found.id:
        artifact.kind==="read" && j===i+1?artifact.id:undefined);
      if(subject===artifact.id)return {version:i+1,found,result:found.observation};
    }
    return;
  }
}

function integer(text:string):number {
  if(/^\d{1,2}$/u.test(text))return Number(text);
  const digits="零一二三四五六七八九";
  const s=text.replace("两","二");
  if(s.length===1 && digits.includes(s))return digits.indexOf(s);
  if(/^零[一二三四五六七八九]$/u.test(s))return digits.indexOf(s[1]);
  if(!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(s))return NaN;
  const [a,b]=s.split("十");
  return (a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0);
}
function clock(value:string){
  const parts=value.split(/[:：点时]/u);
  if(parts.length!==2)return NaN;
  const h=integer(parts[0]),s=parts[1].replace(/分$/u,"");
  const m=!s || s==="整"?0:s==="一刻"?15:s==="半"?30:s==="三刻"?45:integer(s);
  return m<60 && h<12?h*60+m:NaN;
}
/** A short story with an editable timetable. Only accept an explicit, complete header.
 * A free rewrite without all four values has no answer key. Never carry over an old time. */
export function revisedTable(pages:LifeEdition[],text:string){
  const lastBook=pages.slice().reverse().find(p=>p.creation?.type==="reading")?.creation;
  if(lastBook?.type!=="reading" || lastBook.source!=="library" || lastBook.excerpt!==library[2][1])return;
  const header=text.slice(0,160).replace(/\s+/gu,"").replace(/^周[一二三四五六日天][,，]/u,"");
  const byTime=/^甲船([^，,；。]{1,9})开[，,]乙船([^，,；。]{1,9})开[；。]甲船每隔?([^，,；。]{1,7})一班[，,]乙船每隔?([^，,；。]{1,7})一班[。；]/u.exec(header);
  const byShip=/^甲船([^，,；。]{1,9})开[，,]每隔?([^，,；。]{1,7})一班[；。]乙船([^，,；。]{1,9})开[，,]每隔?([^，,；。]{1,7})一班[。；]/u.exec(header);
  if(!byTime && !byShip)return;
  const params=byTime?byTime.slice(1):[byShip![1],byShip![3],byShip![2],byShip![4]];
  const step=(s:string)=>s==="半小时"?30:s==="一小时"?60:s==="一刻钟"?15:s.endsWith("分钟")?integer(s.slice(0,-2)):NaN;
  const a=clock(params[0]),b=clock(params[1]),x=step(params[2]),y=step(params[3]);
  if(![a,b,x,y].every(Number.isFinite) || x<1 || y<1)return;
  const times=departures(a,b,x,y,720).both;
  return {label:"本版开头写明的班次（只算至中午十二点前）",
    text:"甲船 "+params[0]+" 起每 "+x+" 分钟，乙船 "+params[1]+" 起每 "+y+" 分钟。"+
      "同时出发 "+times.length+" 次"+(times.length?"，"+times.slice(0,20).join("、")+(times.length>20?" 等":""):"")+"。"};
}

function values(c:LifeCreation){
  if(c.type==="sketch")return paintSketch(c).pixels;
  return c.type==="pattern"
    ?c.rows.flatMap(row=>[...row].map(v=>c.palette[Number(v)].toLowerCase()))
    :c.type==="score"?[...c.melody]:c.type==="draw"?c.picks.map(i=>c.cards[i]):[];
}

/** Compare the actual material, even if the rule, palette indices or tempo differ. */
export function sameResult(a:LifeCreation,b:LifeCreation){
  if(a.type!==b.type || !["pattern","score","draw","sketch"].includes(a.type))return false;
  const first=values(a),second=values(b);
  return first.length===second.length && first.every((v,i)=>v===second[i]);
}

/** Compare actual colours or notes, even when parameters, intent and visual result disagree. */
export function compareResult(pages:LifeEdition[], result:LifeCreation, firstVersion=1){
  if(result.type!=="pattern" && result.type!=="score" && result.type!=="draw" && result.type!=="sketch")return;
  const peers=pages.flatMap((p,i)=>p.creation?.type===result.type?[{version:firstVersion+i,c:p.creation}]:[]);
  const previous=peers.at(-1);
  if(!previous)return;
  const after=values(result),before=values(previous.c);
  const count=after.filter((v,i)=>v!==before[i]).length+Math.max(0,before.length-after.length);
  const note="相对第 "+previous.version+" 版，";
  if(result.type==="sketch"){
    return {label:"叠好后逐格比较",text:note+count+" 格颜色不同，共 "+after.length+" 格。"};
  }
  const same=peers.find(p=>sameResult(p.c,result));
  if(result.type==="draw" && previous.c.type==="draw"){
    const unchanged=JSON.stringify([...result.cards].sort())===JSON.stringify([...previous.c.cards].sort());
    return {label:"按抽取顺序比较签文",text:note+(unchanged?"签池内容相同":"签池内容有变")+"，"+count+" 处不同。"+
      (same?"抽到的文字和顺序与第 "+same.version+" 版相同。":"")};
  }
  if(result.type==="pattern" && previous.c.type==="pattern"){
    return {label:"逐格比较实际颜色",text:note+(after.length===before.length?
      "位置上有 "+count+" 格颜色不同，共 "+after.length+" 格。":
      "列数从 "+previous.c.seed.length+" 变为 "+result.seed.length+"。")+
      (same?"本次结果与第 "+same.version+" 版逐格相同。":"")};
  }
  if(result.type==="score" && previous.c.type==="score"){
    const changes:string[]=[];
    for(let i=0;i<Math.max(after.length,before.length) && changes.length<8;i++){
      if(before[i]!==after[i])changes.push("第 "+(i+1)+" 拍 "+(before[i]??"无")+" → "+(after[i]??"无"));
    }
    return {label:"按谱面逐拍比较",text:note+count+" 拍不同，速度从 "+previous.c.bpm+" 到 "+result.bpm+" 拍每分钟。"+
      (changes.length?(count>changes.length?"前八处变化为":"")+changes.join("，")+"。":"")+
      (same?"音级与休止的排列和第 "+same.version+" 版相同。":"")};
  }
}

/** Something she can encounter before deciding to keep it. No model chose the outcome. */
export function sample(seed:number,kind:"pattern"|"score"){
  let value=seed>>>0;
  const draw=(n:number)=>{
    value=(Math.imul(value,1664525)+1013904223)>>>0;
    return Math.floor(n*value/4294967296);
  };
  if(kind==="score"){
    const size=4+draw(5);
    const line=Array.from({length:size},(_,i)=>draw(7)+(i===0?1:0));
    const variation=line.slice();
    variation[draw(size)]=draw(8);
    return compose([...line,...variation].join(""),55+draw(96));
  }
  const palette=["#"+draw(0x1000000).toString(16).padStart(6,"0")];
  const count=2+draw(4);
  while(palette.length<count) {
    const next="#"+draw(0x1000000).toString(16).padStart(6,"0");
    if(!palette.includes(next))palette.push(next);
  }
  const cells=Array.from({length:9+draw(16)},()=>draw(4)===0?1+draw(count-1):0);
  if(!cells.some(x=>x>0))cells[draw(cells.length)]=1;
  return weave(palette,cells.join(""),draw(256));
}
