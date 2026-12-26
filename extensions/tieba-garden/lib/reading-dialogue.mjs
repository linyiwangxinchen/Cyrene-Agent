// Preserve conversation groups. Long first floors and their reply chains
// must not exhaust the whole reading budget before later voices are seen.
export function dialogueWindow(floors, budget = 12_000) {
  if (floors.reduce((sum, f) => sum + f.body.length, 0) <= budget) return floors;
  const groups = new Map();
  for (const [i, floor] of floors.entries()) {
    const id = floor.post || "missing:" + i;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(i);
  }
  const all = [...groups.values()];
  const count = Math.min(all.length, Math.max(1, Math.floor(budget / 240)));
  const chosen = Array.from({ length: count }, (_, i) => all[Math.round(i * (all.length - 1) / Math.max(1, count - 1))]);
  const result = new Map();
  for (let depth = 0; budget > 0; depth++) {
    const turns = chosen.map(group => group[depth]).filter(i => i !== undefined);
    if (!turns.length) break;
    for (const [n, i] of turns.entries()) {
      const floor = floors[i];
      const share = Math.floor(budget / (turns.length - n));
      const size = Math.min(share, depth === 0 && chosen.some(g => g.length > 1) ? Math.max(120, Math.floor(6000 / count)) : 800);
      if (size < 20) continue;
      const body = floor.body.slice(0, size);
      budget -= body.length;
      result.set(i, body === floor.body ? floor : { ...floor, body, truncated: true });
    }
  }
  return [...result.keys()].sort((a,b) => a-b).map(id => result.get(id));
}

export const dialogueGuide = [
  "先读一楼和各自的楼中楼，再回头看一句话。turn 是原句编号，parentTurn 是可核对的上文位置，同楼其他人不一定在回这句话。截断的部分没有读过。",
  "挑零到六处不同的反应，覆盖不同楼层。也看没接住的玩笑、纠正、不同意、迟疑、简短收尾。不要按点赞或自己的喜好推断整个吧的语气。",
  "每项加 reading 对象。signal 是原句里逐字可见的信号（用词、标点、重复等，最多 24 字），tone 解释这处信号放在上文之后听起来怎样，alternative 写另一种合理读法或还缺什么证据，各 40 字内。不要把你的解读说成当事人的心理。",
  "碰到怪话先看是不是借词、反话、谐音、故意误读或圈内典故。meme 只解释当前上下文看得出的错位，不知道出处就留空。可加 contrast {turn, quote} 引同一上文下另一种回应，逐字核对，不能把旁人的附和当作本人解释。",
  "reading.use 可选 transfer（换话题还能借这个接法）、local（靠这个圈子的共识或原梗才成立）、uncertain（缺上文、出现分歧或无法确认是认真还是打趣）。后两种也值得记下来，但不模仿。读不懂可以明说，别给每句话编梗或硬贴积极标签。",
].join("\n");

export function parentTurn(floors, turn) {
  const floor = floors[turn];
  if (!floor?.post) return -1;
  const index = floors.findIndex((p, i) => !p.reply && (floor.reply ? p.post === floor.post
    : p.floor === 1 || (!p.floor && i === 0 && (p.page ?? 1) === 1)));
  return index !== turn && index >= 0 && floors[index].origin === floor.origin ? index : -1;
}

// Only local records retain the observation. Never forward a disputed
// interpretation, forum quote or an invented reference as a dialogue lesson.
export function interpretReply(row, floors, turn, lesson, unsafe) {
  const value = row.reading;
  const unclear = { use: "uncertain" };
  if (!value || !Number.isSafeInteger(row.turn) || row.turn !== turn) return unclear;
  const floor = floors[turn];
  const parent = parentTurn(floors, turn);
  const clean = (s, max) => typeof s === "string" && s.trim() && s.length <= max && !unsafe.test(s) ? s.trim() : "";
  const signal = clean(value.signal, 24);
  const tone = clean(value.tone, 60);
  const alternative = clean(value.alternative, 60);
  const meme = clean(value.meme, 60);
  if (!signal || !row.quote.includes(signal) || !tone || !alternative || tone === alternative) return unclear;
  const other = value.contrast;
  let contrastTurn;
  if (other) {
    const excerpt = clean(other.quote, 64);
    if (!Number.isSafeInteger(other.turn) || other.turn === turn || parent < 0 || !excerpt
      || parentTurn(floors, other.turn) !== parent || floors[other.turn]?.truncated
      || floors[other.turn]?.origin !== floor?.origin || !floors[other.turn]?.body.includes(excerpt)) return unclear;
    contrastTurn = other.turn;
  }
  const valid = lesson && !floor?.truncated && !floors[parent]?.truncated && !meme && !value.meme
    && !/(?:反讽|嘲讽|阴阳怪气|攻击|辱骂|无法判断|看不出|拿不准)/u.test(tone);
  const use = value.use === "local" || meme ? "local" : value.use === "transfer" && valid ? "transfer" : "uncertain";
  return { use, signal, tone, alternative, ...(meme && { meme }), ...(other && { contrastTurn }) };
}

/** Stored notebooks predate interpretation. They remain readable. Only a
 * verified pair with a surviving, explicit reading can influence new chat. */
export function transferableReply(sample) {
  const { reading, lesson, quote, origin } = sample;
  return reading?.use === "transfer" && !reading.meme && !!lesson?.anchor
    && (origin?.kind === "forum_public" || origin?.kind === "forum_authenticated")
    && !!reading.signal && typeof quote === "string" && quote.includes(reading.signal)
    && !!reading.tone && !!reading.alternative && reading.tone !== reading.alternative;
}
