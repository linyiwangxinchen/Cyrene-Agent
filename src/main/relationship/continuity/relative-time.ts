import { dayNumber } from "./shared";

/** A time in a message is relative to the speaker's calendar day, even
 * across midnight or a clock change. These labels never rewrite a quote
 * or turn a prediction into evidence that something actually happened. */
const relativeDay = /(?:大[前后]天|(?<![之以目提当])前天|昨天|今天|明天(?!气)|(?<![然之以随最])后天)(?:早上|清晨|早晨|上午|中午|下午|傍晚|晚上|夜里|凌晨)?|(?<![睡之以])前晚|[昨今明]日(?=$|[\s。,.!?]|清晨|早上|晚上|再|也|要|想|我|你|见|去|出发|有空)|昨[夜晚早晨]|今[夜晚早晨]|明[早晚晨]/gu;
const offset: Record<string, number> = { 前:-2, 昨:-1, 今:0, 明:1, 后:2 };
const period: Record<string, string> = { 日:"", 夜:"夜里", 晚:"晚上", 早:"早上", 晨:"早晨" };

export function calendarDay(distance:number) {
  if (distance < -2) return -distance+"天后";
  if (distance > 2) return distance+"天前";
  return ["后天","明天","今天","昨天","前天"][distance+2];
}

/** Relative to now. Use only when a verified line is already in scope. */
export function timeOfQuote(text:string, at:number, now:number, timeZone?:string) {
  const words = new Set(text.replace(/《[^》]*》|〈[^〉]*〉/gu,"").match(relativeDay));
  if (!words.size || !Number.isFinite(at) || !Number.isFinite(now) || at>now) return;
  const days = dayNumber(now,timeZone)-dayNumber(at,timeZone);
  if (days<=0) return;
  const notes:string[]=[];
  for (const word of words) {
    const long = word[0]==="大";
    const delta = long ? (word[1]==="前" ? -3 : 3) : offset[word[0]];
    const part = word.includes("天") ? word.slice(word.indexOf("天")+1) : period[word[1]];
    notes.push("那时的「"+word+"」是"+calendarDay(days-delta)+part);
    if (notes.length===3) break;
  }
  return notes.join("，")+"。";
}
