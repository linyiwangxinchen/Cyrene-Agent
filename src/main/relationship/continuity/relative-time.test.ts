import { describe, expect, it } from "vitest";
import { calendarDay, timeOfQuote } from "./relative-time";

const here="Asia/Shanghai";
const a=Date.parse("2026-12-31T23:59:00+08:00");
const b=Date.parse("2027-01-01T00:01:00+08:00");

describe("when someone said 'last night'",()=>{
  it.each([
    ["昨天凌晨","前天凌晨"],["昨晚","前天晚上"],["昨夜","前天夜里"],["前晚","3天前晚上"],
    ["前天清晨","3天前清晨"],["大前天","4天前"],["今天","昨天"],["今早","昨天早上"],
    ["今晚","昨天晚上"],["今天下午","昨天下午"],["明晚","今天晚上"],["明日","今天"],
    ["明天上午","今天上午"],["后天","明天"],["大后天","后天"],
  ])("uses calendar days across the new year for %s",(word,day)=>{
    expect(timeOfQuote(word,a,b,here)).toBe("那时的「"+word+"」是"+day+"。");
  });
  it("maps the same twenty-minute gap only where midnight actually passed",()=>{
    expect(timeOfQuote("今晚",a,b+18*60_000,"UTC")).toBeUndefined();
    expect(timeOfQuote("今晚",a,b+18*60_000,here)).toContain("昨天晚上");
    expect(timeOfQuote("今晚",b,a,here)).toBeUndefined();
    expect(timeOfQuote("今晚",NaN,b,here)).toBeUndefined();
  });
  it("keeps different days distinct but does not interpret the title of a work",()=>{
    expect(timeOfQuote("我今天见到你，今天又说了明晚。",a,b,here)).toBe("那时的「今天」是昨天，那时的「明晚」是今天晚上。");
    expect(timeOfQuote("那首《明天会更好》",a,b,here)).toBeUndefined();
    expect(timeOfQuote("昨天听的《明天会更好》",a,b,here)).not.toContain("明天");
  });
  it("ignores a daylight saving offset change inside one calendar day",()=>{
    const p=Date.parse("2026-11-01T00:15:00-04:00");
    const q=Date.parse("2026-11-01T23:45:00-05:00");
    expect(timeOfQuote("昨晚",p,q,"America/New_York")).toBeUndefined();
    expect(calendarDay(17)).toBe("17天前");
    expect(calendarDay(-12)).toBe("12天后");
  });
});

it.each(["然后晚饭我就吃这个。","目前天气不太好。","睡前晚安还是要说的。","我想玩明日方舟。","说明天气变了。","我叫她明日香。"])("avoids a date inside %s",text=>{
  expect(timeOfQuote(text,a,b,here)).toBeUndefined();
});
