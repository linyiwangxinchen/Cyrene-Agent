import type { LifeCreation, LifeEdition } from "../../shared/personal-life";

/** Compare two permitted, adjacent artifacts. Never return deleted text or infer motive. */
export function textChange(prior:LifeEdition|undefined, page:LifeEdition) {
  const a=prior?.creation, b=page.creation;
  if(prior?.by!=="her" || page.by!=="her" || a?.type!=="text" || b?.type!=="text")return;
  const before=a.text.split(/\r?\n/u), after=b.text.split(/\r?\n/u);
  let start=0,end=0;
  const limit=Math.min(before.length,after.length);
  while(start<limit && before[start]===after[start])start++;
  if(start===limit && before.length===after.length)return {changed:false,summary:"这次原文没变"};
  while(end<limit-start && before.at(-end-1)===after.at(-end-1))end++;
  const oldLength=before.length-start-end, length=after.length-start-end;
  const action=oldLength===0?"添了"+length+"行":length===0?"删了"+oldLength+"行":
    "原来"+oldLength+"行，现在"+length+"行";
  return {changed:true,summary:"从第"+(start+1)+"行起，"+action+(end?"，末尾"+end+"行没动":"")};
}

export function writtenEvidence(creation?:LifeCreation) {
  if(creation?.type!=="text")return;
  const blanks=creation.text.match(/_{2,}|＿{2,}|□+|[（(][ \t　]+[)）]|\[[ \t　]*\]/gu)?.length;
  return {
    留空标记:blanks || undefined,
    范围:"能确认的是写下了这些字。这次写作没有拍摄、录音或测量的能力。若问做到哪了，直说手头有稿、没有相应的实测或媒体。想象可以接着说，别把猜想写成亲历。"+
      (blanks?"空着的地方不补结果。":""),
  };
}

/** A prediction is committed with her new material. Only local arithmetic,
 * never generated prose, supplies the outcome. No other page or user data. */
export function checkGuess(input:unknown,creation:LifeCreation|undefined) {
  if(!creation || !input || typeof input!=="object" || Array.isArray(input))return;
  const {metric,value}=input as Record<string,unknown>;
  if(typeof value!=="number" || !Number.isSafeInteger(value) || value<0 || value>1600)return;
  let result:number, subject:string;
  if(creation.type==="pattern" && metric==="ink"){
    result=creation.counts.slice(1).reduce((sum,n)=>sum+n,0); subject="十六行里的非底色格数";
  }else if(creation.type==="draw" && metric==="first"){
    result=creation.picks[0]+1; subject="第一张抽到的签在原签里的序号";
  }else if(creation.type==="text" && metric==="length"){
    result=[...creation.text.replace(/\s/gu,"")].length; subject="稿子去掉空白后的字符数（含标点）";
  }else return;
  const prediction:LifeEdition["prediction"]={metric,value};
  return {prediction,result,observation:{label:"这一版的猜想与本地核对",text:subject+"，落笔时猜 "+value+"，实际 "+result+
    (value===result?"，猜中了。":"，差 "+Math.abs(value-result)+"。")}};
}

/** Only consecutive, released attempts of one kind. Recompute every number
 * from its own page. A later note can refer to a much earlier attempt. */
export function trialHistory(pages:readonly LifeEdition[]){
  const attempts=[];
  const metric=pages.at(-1)?.prediction?.metric;
  if(!metric)return;
  for(let i=pages.length-1;i>=0 && attempts.length<3;i--){
    const page=pages[i];
    if(page.by!=="her" || (page.reach!=="talk" && page.reach!=="offer") ||
       page.bodyPrivate || page.prediction?.metric!==metric || page.checkedEdition!==page.id)break;
    const trial=checkGuess(page.prediction,page.creation);
    if(!trial)break;
    attempts.unshift({at:page.at,guess:trial.prediction.value,result:trial.result,
      width:page.creation?.type==="pattern"?page.creation.seed.length:undefined});
  }
  return attempts.length>1?attempts:undefined;
}
