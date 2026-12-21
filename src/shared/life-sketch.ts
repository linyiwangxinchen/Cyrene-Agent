/** Local paper. The model can choose geometry and inks, never markup, fonts, URLs or code. */
export type LifeMark=[kind:"box"|"oval"|"line",x1:number,y1:number,x2:number,y2:number,color:string];
export interface LifeSketch { type:"sketch"; paper:string; marks:LifeMark[] }
const width=96,height=64;
const color=(c:unknown):c is string=>typeof c==="string" && /^#[0-9a-fA-F]{6}$/u.test(c);
const inside=(n:unknown,limit:number)=>Number.isInteger(n) && Number(n)>=0 && Number(n)<limit;
export function validSketch(paper:unknown,marks:unknown):boolean {
  return color(paper) && Array.isArray(marks) && marks.length>0 && marks.length<=32 && marks.every(m=>
    Array.isArray(m) && m.length===6 && ["box","oval","line"].includes(m[0]) &&
    inside(m[1],width) && inside(m[2],height) && inside(m[3],width) && inside(m[4],height) && color(m[5]));
}
export function sketch(paper:unknown,marks:unknown):LifeSketch{
  if(!validSketch(paper,marks))throw new RangeError("Invalid sketch");
  return {type:"sketch",paper:(paper as string).toUpperCase(),
    marks:(marks as LifeMark[]).map(([k,x,y,u,v,c])=>[k,x,y,u,v,c.toUpperCase()])};
}

/** Both endpoints are included. The same integer raster is used for inspecting, comparing and displaying. */
export function paintSketch(page:LifeSketch) {
  const {paper,marks}=sketch(page.paper,page.marks);
  const top=new Uint8Array(width*height);
  const palette=[paper,...marks.map(m=>m[5])];
  const drawn=marks.map(([kind,x1,y1,x2,y2],index)=>{
    let count=0;
    function set(x:number,y:number){top[x+y*width]=index+1;count++;}
    if(kind==="line"){
      const dx=x2-x1,dy=y2-y1,steps=Math.max(Math.abs(dx),Math.abs(dy));
      if(!steps){set(x1,y1);return count;}
      for(let i=0;i<=steps;i++){
        set(Math.round(x1+dx*i/steps),Math.round(y1+dy*i/steps));
      }
    }else{
      const w=Math.abs(x1-x2)+1,h=Math.abs(y1-y2)+1;
      for(let y=Math.min(y1,y2);y<=Math.max(y1,y2);y++){
        for(let x=Math.min(x1,x2);x<=Math.max(x1,x2);x++){
          const dx=2*x-x1-x2,dy=2*y-y1-y2;
          if(kind==="box" || dx*dx*h*h+dy*dy*w*w<=w*w*h*h)set(x,y);
        }
      }
    }
    return count;
  });
  const visible=marks.map(()=>0);
  const counts:Record<string,number>={};
  const pixels=Array.from(top,id=>{
    if(id)visible[id-1]++;
    const ink=palette[id];
    counts[ink]=(counts[ink]??0)+1;
    return ink;
  });
  return {pixels,facts:{宽:width,高:height,非纸色格数:top.length-(counts[paper]??0),最后各色格数:counts,
    逐笔涂过格数:drawn,逐笔未被后笔覆盖的格数:visible}};
}

/** SVG path commands come exclusively from bounded pixel runs. Hidden layers are never drawn. */
export function sketchImage(page:LifeSketch) {
  const {pixels,facts}=paintSketch(page);
  return {facts,paths:runs(pixels)};
}

function runs(pixels:string[]) {
  const paths=new Map<string,string[]>();
  for(let y=0;y<height;y++){
    let x=0;
    while(x<width){
      const start=x,ink=pixels[y*width+x++];
      while(x<width && pixels[y*width+x]===ink)x++;
      const part=paths.get(ink)??[];
      part.push("M"+start+" "+y+"H"+x+"v1H"+start+"Z");
      paths.set(ink,part);
    }
  }
  return Array.from(paths,([color,v])=>({color,d:v.join("")}));
}

/** A visual aid for two opened pages. Use final visible colors only, so overdrawn
 * marks cannot appear in the comparison. Coordinates keep tiny edits inspectable. */
export function sketchChanges(before:LifeSketch,after:LifeSketch) {
  const old=paintSketch(before).pixels,now=paintSketch(after).pixels;
  const details:string[]=[];
  let count=0;
  const paper=after.paper.toUpperCase();
  const pixels=now.map((ink,i)=>{
    if(ink===old[i])return ink===paper?"#FAF8F4":"#B4B8C1";
    count++;
    if(count<=4)details.push("("+i%width+", "+Math.floor(i/width)+")　"+old[i]+" → "+ink);
    return "#B52050";
  });
  return {count,details,paths:count?runs(pixels):[]};
}
