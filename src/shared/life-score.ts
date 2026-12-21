/** A view of regular numeric parts in a handwritten page. Never rewrite the
 * prose, infer a named instrument, open a resource, or evaluate a score script. */
export interface WrittenScore {
  bpm:number;
  beats:number;
  parts:Array<{name:string;line:string}>;
}
export interface ScoreNote {part:number;start:number;pitch:number;length:number}

export function writtenScore(text:string):WrittenScore|undefined{
  if(!text || text.length>1600)return;
  const rows=text.normalize("NFKC").split(/\r?\n/u).map(s=>s.trim());
  const parts:WrittenScore["parts"]=[];
  let bpm=0,stated=0;
  for(const row of rows){
    const tempo=[...row.matchAll(/(?:♩|速度|每分钟|\bBPM\b)\s*[:=]?\s*(\d{2,3})(?![\d.])|(\d{2,3})\s*BPM\b/giu)];
    if(tempo.length){
      for(const t of tempo){
        const n=Number(t[1]??t[2]);
        if(n<40 || n>210 || bpm && bpm!==n)return;
        bpm=n;
      }
      const count=/(?:^|[,;·\s])(?:共|全长)?\s*(\d{1,3})\s*拍(?:$|[.,，。;；\s])/u.exec(row);
      if(count && !row.includes("每分钟")){
        const n=Number(count[1]);
        if(!n || stated && stated!==n)return;
        stated=n;
      }
      continue;
    }
    const hit=/^([^:]{1,28}):\s*([0-9|—–\s-]+)$/u.exec(row);
    // Ignore surrounding prose. An unrecognized additional part must not
    // silently drop out of the playback.
    if(!hit){
      if(/^(?:[^:]*:\s*)?[|—–\d-][|—–\d\s-]/u.test(row))return;
      continue;
    }
    const name=hit[1].trim(),line=hit[2].replace(/[|\s]/gu,"").replace(/[—–]/gu,"-");
    if(parts.length>=4 || !name || parts.some(p=>p.name===name || p.line.length!==line.length) ||
      !/^[0-7-]{3,64}$/u.test(line) || !/[1-7]/u.test(line))return;
    parts.push({name,line});
  }
  if(!bpm || parts.length<2 || stated && stated!==parts[0].line.length)return;
  return {bpm,beats:parts[0].line.length,parts};
}

export function scoreNotes(score:WrittenScore):ScoreNote[]{
  const notes:ScoreNote[]=[];
  score.parts.forEach(({line},part)=>{
    let active:ScoreNote|undefined;
    for(const [start,c] of [...line].entries()){
      if(c==="-"){if(active)active.length++;continue;}
      active=undefined;
      if(c==="0")continue;
      active={part,start,pitch:Number(c),length:1};
      notes.push(active);
    }
  });
  return notes;
}

export function partFacts(score:WrittenScore){
  const sounding=score.parts.map(()=>Array<boolean>(score.beats).fill(false));
  for(const n of scoreNotes(score))sounding[n.part].fill(true,n.start,n.start+n.length);
  const counts=Array.from({length:score.beats},(_,t)=>sounding.filter(row=>row[t]).length);
  return {
    说明:"按谱面排时间。0 休止，横线延续前一拍，开头没有前音时按静默读。没有听过演奏。",
    每分钟拍数:score.bpm,总拍数:score.beats,
    各行:score.parts.map((p,i)=>({
      行名:p.name,起首没有前音的横线数:p.line.match(/^-+/u)?.[0].length??0,
      起音:[...p.line].flatMap((v,j)=>/[1-7]/u.test(v)?[j+1]:[]),
      只有这行在响:counts.flatMap((c,j)=>c===1 && sounding[i][j]?[j+1]:[]),
    })),
    同时有多行在响:counts.flatMap((c,j)=>c>=2?[j+1]:[]),
    全部静默:counts.flatMap((c,j)=>c===0?[j+1]:[]),
  };
}

export function partSummary(score:WrittenScore){
  const facts=partFacts(score);
  const lone=facts.各行.filter(row=>row.只有这行在响.length).map(row=>
    "第 "+row.只有这行在响.join("、")+" 拍只有"+row.行名+"。");
  return [score.bpm+" 拍 / 分钟 · 共 "+score.beats+" 拍 · "+facts.同时有多行在响.length+" 拍有重叠",
    ...lone,
    facts.全部静默.length?"第 "+facts.全部静默.join("、")+" 拍全部静默。":"",
    "数字为音级，0 休止，横线延音。开头没有前音时按静默读。按谱合成试听，行名不指定真实乐器。"].filter(Boolean);
}
