import { diffArrays, structuredPatch, type StructuredPatchHunk } from "diff";

const CONTEXT = 3;
// 小改动直接交给 jsdiff。整段重写时，继续逐个尝试编辑距离会在主进程消耗数秒。
const DIRECT_EDIT_LIMIT = 256;

// 大范围重排时按匹配密度选择算法。对相同的括号、空行等不逐对分配回溯节点。
const MAX_MATCH_PAIRS = 100_000;
// 位图缓存和单次回溯的行各最多约 8 MiB 的有效位，超长文件分段重算。
const TABLE_BITS = 64 * 1024 * 1024;

interface Match {
  index: number;
  previous?: Match;
}

function linePositions(lines: string[]): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const list = positions.get(line);
    if (list) list.push(index);
    else positions.set(line, [index]);
  });
  return positions;
}

/** 密集重复行的位并行 LCS。每行的第 j 位表示匹配到第 j 列时，公共子序列是否增长。 */
function denseMatches(left: string[], right: string[]): string[] {
  if (left.length < right.length) return denseMatches(right, left);
  if (!right.length) return [];
  const positions = linePositions(right);
  const rowLimit = Math.max(1, Math.floor(TABLE_BITS / right.length));
  const masks = new Map<string, bigint>();
  function advance(row: bigint, line: string): bigint {
    let mask = masks.get(line);
    if (mask === undefined) {
      mask = 0n;
      const indices = positions.get(line);
      if (!indices) return row;
      for (const index of indices) mask |= 1n << BigInt(index);
      // 优先缓存高频行。命中门槛的行最多有 rowLimit 种。
      if (indices.length * rowLimit >= right.length) masks.set(line, mask);
    }
    // 位并行递推。借位会在相邻的旧增长点之间找到本行最早可用的匹配位置。
    const candidates = row | mask;
    return candidates & ~(candidates - ((row << 1n) | 1n));
  }

  const result: string[] = [];
  let column = right.length - 1;
  function recover(start: number, end: number, initial: bigint) {
    if (column < 0) return;
    if (end - start > rowLimit) {
      const mid = Math.floor((start + end) / 2);
      let pivot = initial;
      for (let i = start; i < mid; i++) pivot = advance(pivot, left[i]);
      recover(mid, end, pivot);
      recover(start, mid, initial);
      return;
    }
    let row = initial;
    const rows: bigint[] = [];
    for (let i = start; i < end; i++) {
      row = advance(row, left[i]);
      rows.push(row);
    }
    // 相同则沿对角线回退。否则若当前列未增长，可跳过该列，反之跳过该行。
    for (let i = end - 1; i >= start && column >= 0; i--) {
      while (column >= 0 && left[i] !== right[column] && !(rows[i - start] & (1n << BigInt(column)))) column--;
      if (column >= 0 && left[i] === right[column]) result.push(right[column--]);
    }
  }
  recover(0, left.length, 0n);
  return result.reverse();
}

function matchingLines(oldLines: string[], newLines: string[]): string[] {
  const positions = linePositions(newLines);
  const pairCount = oldLines.reduce((sum, line) => sum + (positions.get(line)?.length ?? 0), 0);
  if (pairCount > MAX_MATCH_PAIRS) {
    const left = oldLines.filter(line => positions.has(line));
    const shared = new Set(left);
    const right = newLines.filter(line => shared.has(line));
    // 排除两边独有的行之后，格式化等常见操作通常只剩很小的差异。
    const diff = diffArrays(left, right, { maxEditLength: DIRECT_EDIT_LIMIT });
    if (diff) return diff.flatMap(part => part.added || part.removed ? [] : part.value);

    // 只为重排部分建位图，特别是两边有很长的相同前后缀时。
    let start = 0;
    let oldEnd = left.length;
    let newEnd = right.length;
    while (start < oldEnd && start < newEnd && left[start] === right[start]) start++;
    while (oldEnd > start && newEnd > start && left[oldEnd - 1] === right[newEnd - 1]) {
      oldEnd--;
      newEnd--;
    }
    const middle = denseMatches(left.slice(start, oldEnd), right.slice(start, newEnd));
    return left.slice(0, start).concat(middle, left.slice(oldEnd));
  }

  // 稀疏匹配用 Hunt–Szymanski 算法。
  // tails[i] 保存长度为 i+1 的公共子序列在新文件中最早的结束位置。
  // 同一旧行对应的多个位置必须倒序访问，防止重复使用这一行。
  const tails: Match[] = [];
  for (const line of oldLines) {
    const indices = positions.get(line);
    if (!indices) continue;
    for (let i = indices.length - 1; i >= 0; i--) {
      const index = indices[i];
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid].index < index) lo = mid + 1;
        else hi = mid;
      }
      if (tails[lo]?.index !== index) tails[lo] = { index, previous: tails[lo - 1] };
    }
  }
  const matches: string[] = [];
  for (let match = tails.at(-1); match; match = match.previous) matches.push(newLines[match.index]);
  return matches.reverse();
}

/** Review 只展示行，不展示补丁中的文件尾标记。保留换行符参与比较，输出时再去掉。 */
export function reviewDiffHunks(before: string, after: string): StructuredPatchHunk[] {
  const patch = structuredPatch("", "", before, after, "", "", {
    context: CONTEXT, maxEditLength: DIRECT_EDIT_LIMIT,
  });
  if (patch) return patch.hunks;

  // 只出现于一侧的行必然被删或新增，不可能属于最长公共子序列。
  // 在剩余行上匹配公共子序列，再从原文补回所有增删行和上下文。
  const oldLines: string[] = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newLines: string[] = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const hunks: StructuredPatchHunk[] = [];
  let oldAt = 0;
  let newAt = 0;

  function contextUntil(hunk: StructuredPatchHunk, end: number) {
    for (let i = hunk.oldStart - 1 + hunk.oldLines; i < end; i++) {
      hunk.lines.push(" " + oldLines[i].replace(/\n$/, ""));
      hunk.oldLines++;
      hunk.newLines++;
    }
  }

  function change(oldEnd: number, newEnd: number) {
    if (oldEnd === oldAt && newEnd === newAt) return;
    let hunk = hunks.at(-1);
    const previousEnd = hunk ? hunk.oldStart - 1 + hunk.oldLines : 0;
    // 上下文有交集或刚好相接的变更共用一个 hunk。
    if (!hunk || oldAt - previousEnd > 2 * CONTEXT) {
      if (hunk) contextUntil(hunk, previousEnd + CONTEXT);
      const lead = Math.min(CONTEXT, oldAt, newAt);
      hunk = { oldStart: oldAt + 1 - lead, oldLines: 0, newStart: newAt + 1 - lead, newLines: 0, lines: [] };
      hunks.push(hunk);
    }
    contextUntil(hunk, oldAt);
    while (oldAt < oldEnd) {
      hunk.lines.push("-" + oldLines[oldAt++].replace(/\n$/, ""));
      hunk.oldLines++;
    }
    while (newAt < newEnd) {
      hunk.lines.push("+" + newLines[newAt++].replace(/\n$/, ""));
      hunk.newLines++;
    }
  }

  // 按序从未消费的位置前进，重复行也只匹配一次。
  for (const line of matchingLines(oldLines, newLines)) {
    change(oldLines.indexOf(line, oldAt), newLines.indexOf(line, newAt));
    oldAt++;
    newAt++;
  }
  change(oldLines.length, newLines.length);
  const last = hunks.at(-1);
  if (last) contextUntil(last, Math.min(oldLines.length, last.oldStart - 1 + last.oldLines + CONTEXT));
  return hunks;
}
