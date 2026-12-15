import { describe,it,expect } from "vitest";
import { describeExperience, experienceAnchors, overlap } from "./experience-frame";
import { rankEpisodes, verifiedExcerpt, type EpisodeMatch } from "./episode-priority";
import type { L2Memory } from "./memory-types";

const episode = (id:string, text:string, at:number, score=2):EpisodeMatch => ({
  item: { id, content:text, triggerText:text, createdAt:10_000-at, basis:{certainty:"explicit",attribution:"user_explicit"} } as L2Memory,
  excerpt:text, at, score, topics:[0],
});
describe("从原话判断时间、证据和适用范围",()=>{
  it("只把用户能核对的一句话当证据，保留前后条件",()=>{
    const m=episode("a","喝咖啡",34).item;
    const raw="我只在今天喝咖啡";
    expect(verifiedExcerpt(m,[{text:raw,role:"user"}])).toBe(raw);
    expect(verifiedExcerpt(m,[{text:raw,role:"assistant"}])).toBeUndefined();
    expect(verifiedExcerpt(m,[{text:"我不喝茶",role:"user"}])).toBeUndefined();
    expect(verifiedExcerpt({...m,isSummary:true},[{text:raw,role:"user"}])).toBeUndefined();
    expect(verifiedExcerpt(m,[{text:raw,role:"user"},{text:raw,role:"user"}])).toBeUndefined();
  });
  it("以原消息为准，纠正只影响有关主题，忘记新说法后不留下永久降权",()=>{
    const before=episode("before","我一直喜欢咖啡",100,4);
    const after=episode("after","我现在不喝咖啡了，改喝热茶。",300,2);
    const other=episode("device","我喜欢咖啡机",200,1);
    const ranked=rankEpisodes([other,before,after],"我现在还喜欢咖啡吗？",false);
    expect(ranked[0].item.id).toBe("after");
    expect(ranked.find(r=>r.item.id==="before")?.note).toContain("较早");
    expect(ranked.find(r=>r.item.id==="device")?.note).toBe("");
    expect(rankEpisodes([before,after],"我以前喜欢咖啡吗？",false)[0].item.id).toBe("before");
    expect(rankEpisodes([before,after],"三月喝咖啡吗？",true).find(r=>r.item.id==="before")?.note).toBe("");
    expect(rankEpisodes([before],"咖啡",false)[0].note).toBe("");
  });
  it("临时例外、计划、他人转述和不确定性不覆盖长期习惯",()=>{
    const old=episode("habit","我一直喜欢拿铁",100);
    const rows=["我就今天不喝拿铁了","朋友说他不喜欢拿铁了","我打算改喝拿铁","也许我会不喝拿铁了"];
    const all=rankEpisodes([old,...rows.map((s,i)=>episode("misc"+i,s,200+i))],"我平时喜欢拿铁吗？",false);
    expect(all[0].item.id).toBe("habit");
    expect(all[0].note).toBe("");
    expect(all.map(e=>e.note).join(" ")).toMatch(/限那一次/);
    expect(all.map(e=>e.note)).toEqual(expect.arrayContaining([expect.stringContaining("转述"),expect.stringContaining("打算"),expect.stringContaining("未确定")]));
    expect(describeExperience("我从今天开始不喝拿铁了")).toMatchObject({revised:true,temporary:false});
  });
  it("相似度高的结果能排在微弱字面匹配前面，精确匹配和多个话题仍保留",()=>{
    const weak=episode("weak","海边的花",400,0.2);
    const strong={...episode("strong","山谷拍的星轨",200,0),similarity:0.83};
    const exact=episode("exact","拍摄星空的地点",100,4);
    const fresh={...weak,item:{...weak.item,id:"new"},at:500};
    const result=rankEpisodes([weak,strong,exact,fresh],"拍摄星空的地点",false);
    expect(result.map(r=>r.item.id)).toEqual(["exact","strong","new"]);
  });
  it("识别拆开的中文短名，避免只凭词内重叠合并事物",()=>{
    expect(overlap(experienceAnchors("我平时喜欢拿铁"),experienceAnchors("我以前喝过拿铁"))).toContain("拿铁");
    expect(overlap(experienceAnchors("我喜欢咖啡"),experienceAnchors("我喜欢咖啡机"))).toEqual([]);
  });
});
