import { formatContextTimestamp, resolveChatContextTimezone } from "../chat-time-context";

export function memoryTimeLabel(
  createdAt: number,
  sources: readonly ({ at: number } | undefined)[],
  timezone?: string,
  now = Date.now(),
): string {
  const zone = resolveChatContextTimezone(timezone);
  const known = [...new Set(sources.flatMap(source => typeof source?.at === "number" && Number.isFinite(source.at)
    && source.at > 0 && source.at <= Math.min(now, 8_640_000_000_000_000) ? [source.at] : []))].sort((a, b) => a - b);
  const unknown = sources.some(source => !source || !Number.isFinite(source.at) || source.at <= 0 || source.at > Math.min(now, 8_640_000_000_000_000));
  const dates = known.length > 3
    ? `${formatContextTimestamp(known[0], zone, now)} ～ ${formatContextTimestamp(known.at(-1), zone, now)}（${known.length} 个时间点）`
    : known.map(at => formatContextTimestamp(at, zone, now)).join("；");
  const timing = dates ? dates + (unknown ? "；另有原消息时间未知" : "") : "时间未知";
  return `[原消息：${timing}；记录：${formatContextTimestamp(createdAt, zone, now)}]`;
}

export const MEMORY_CHRONOLOGY_RULE = "原消息时间只表示何时提及，记录时间只表示何时整理，都不是事件日期。旧原话中的相对日期按原消息日期理解；时间未知时不要拿现在补齐。旧计划、心情和约定不能自动当作现在的状态或已完成的事实。";
