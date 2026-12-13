import {describe,it,expect} from "vitest";
import {DAY,HOUR,dayNumber,adjacent,type SharedTurn} from "./shared";

describe("local continuity dates and verified source order",()=>{
  it("tracks the selected timezone across switches, midnight, daylight saving and an invalid zone",()=>{
    const t=Date.parse("2026-11-01T16:05:00Z"),base=Math.floor(t/DAY);
    for(let i=0;i<2;i++){
      expect(dayNumber(t,"Asia/Shanghai")).toBe(base+1);
      expect(dayNumber(t-HOUR,"Asia/Shanghai")).toBe(base);
      expect(dayNumber(t,"UTC")).toBe(base);
      expect(dayNumber(t,"Unknown/Zone")).toBe(dayNumber(t));
      expect(dayNumber(t,"Unknown/Zone")).toBe(dayNumber(t));
      expect(dayNumber(t,"Asia/Tokyo")).toBe(base+1);
      expect(dayNumber(t,"America/Los_Angeles")).toBe(base);
      expect(dayNumber(t-8*HOUR,"America/Los_Angeles")).toBe(base);
      expect(dayNumber(t-10*HOUR,"America/Los_Angeles")).toBe(base-1);
    }
  });
  it("never bridges an incomplete, reversed, duplicated or nonlocal pair",()=>{
    const one: SharedTurn={id:"1",at:HOUR,user:"要不要学手工",assistant:"好呀",conversation:"a",position:2};
    const two={...one,id:"2",at:2*HOUR,position:3};
    expect(adjacent(one,two,HOUR)).toBe(true);
    for(const t of [{...two,position:undefined},{...two,position:4},{...two,id:"1"},{...two,conversation:"b"},
      {...two,at:one.at-1},{...two,at:two.at+1}])expect(adjacent(one,t,HOUR)).toBe(false);
  });
});
