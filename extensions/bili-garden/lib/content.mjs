import { randomUUID } from "node:crypto";
import { videoId } from "./config.mjs";

const text = (value, max) =>
  String(value ?? "")
    .trim()
    .slice(0, max);
export function evidenceView(evidence, query = "") {
  let rows = (evidence.segments ?? []).map((s, i) => ({
    index: i,
    from: Number(s.from) || 0,
    text: s.text,
  }));
  if (query) {
    const terms = query
      .toLowerCase()
      .split(/[\s，。？！,?!]+/)
      .filter(Boolean);
    rows = rows
      .map((s) => ({
        ...s,
        score: terms.reduce(
          (n, q) => n + (s.text.toLowerCase().includes(q) ? 1 : 0),
          0,
        ),
      }))
      .sort((a, b) => b.score - a.score);
  }
  let chars = 0;
  const segments = rows.filter((s) => {
    chars += s.text.length;
    return chars < 24000;
  }).slice(0, query ? 30 : 160);
  return {
    bvid: evidence.bvid,
    source: evidence.source,
    totalSegments: evidence.segments.length,
    truncated: segments.length < rows.length,
    segments,
  };
}
export function validateCitations(evidence, indices) {
  if (!Array.isArray(indices) || !indices.length || indices.length > 6)
    throw new Error("请提供 1–6 个真实字幕片段编号");
  return [...new Set(indices)].map((i) => {
    if (!Number.isInteger(i) || !evidence?.segments?.[i])
      throw new Error("引用的字幕片段不存在");
    const s = evidence.segments[i];
    return {
      index: i,
      text: text(s.text, 500),
      from: Number(s.from) || 0,
      url: `https://www.bilibili.com/video/${evidence.bvid}?t=${Math.floor(Number(s.from) || 0)}`,
    };
  });
}
function personalLine(value, facts, limit) {
  if (typeof value !== "string" || value.trim().length > limit) return "";
  const line = text(value, limit);
  const key = s => s.normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "");
  if (/(?:前半(?:段|部[分]?|截)|开头|第一部分|先是|首先)(?:主要)?(?:讲|说|分析|介绍|解释|展示|讨论|列出).{0,65}(?:后半(?:段|部[分]?|截)|第二部分|接(?:着|下来)|随后|然后|最后)(?:又|再|还)?(?:讲|说|分析|介绍|解释|展示|讨论|列出|给出|总结|分享|演示)/su.test(line)) return "";
  if (!line || facts.some(s => typeof s === "string" && key(s) === key(line))) return "";
  if (/^(?:推荐理由|内容[概摘]要|本期|本片|视频简介|核心观点)|(?:这[条个部段]|该)视频(?:主要|讲述|展示|介绍|通过|围绕)|值得(?:一看|推荐)|https?:\/\//iu.test(line)) return "";
  return line;
}

export function saveReport(store, run, input, quota) {
  if (store.get("report", run.id)) return store.get("report", run.id);
  if (!Array.isArray(input.items) || input.items.length > quota)
    throw new Error(`本轮最多收录 ${quota} 条视频`);
  const seen = new Set();
  const items = input.items.map((item) => {
    const bvid = videoId(item.bvid);
    if (seen.has(bvid)) throw new Error("报告包含重复视频");
    seen.add(bvid);
    const evidence = store.get("evidence", bvid),
      video = store.get("video", bvid);
    if (!evidence?.text || !video) throw new Error(`尚未读取 ${bvid} 的内容`);
    const citations = validateCitations(evidence, item.citations);
    const summary = text(item.summary, 1600) || citations[0].text;
    const facts = [summary, video.title, ...citations.map(c => c.text)];
    const reaction = personalLine(item.reaction, facts, 200);
    const reason = text(item.reason, 600);
    const spoken = personalLine(item.say, reason && reason !== reaction ? [...facts, reason] : facts, 150);
    if (!reaction && !spoken && !reason) throw new Error("这条只剩字幕了。请挑一处写下自己的念头，或跳过它。");
    return {
      ...video,
      bvid,
      summary,
      reason,
      reaction: reaction || undefined,
      say: spoken || undefined,
      evidenceSource: evidence.source,
      citations,
    };
  });
  const report = {
    runId: run.id,
    day: run.day,
    created: Date.now(),
    items,
    diary: personalLine(input.diary, [input.summary, ...items.map(item => item.summary)], 3000),
    say: personalLine(input.say, [input.summary, ...items.map(item => item.summary)], 150),
    summary: text(input.summary, 1500),
  };
  store.transaction(() => {
    store.put("report", run.id, report);
    for (const item of items)
      store.put("video", item.bvid, {
        ...store.get("video", item.bvid),
        picked: true,
        summary: item.summary,
        reason: item.reason,
        reaction: item.reaction,
        say: item.say,
        evidenceSource: item.evidenceSource,
        citations: item.citations,
      });
    for (const memory of (Array.isArray(input.memories)
      ? input.memories
      : []
    ).slice(0, 3)) {
      const body = text(memory, 500);
      // A recommendation cannot establish the recipient's preferences.
      if (body && !/(?:用户|主人|对方|你)(?:也|很|最|特别|可能|应该|一定|会|更|不|一直|很可能)*(?:喜欢|热爱|讨厌|偏爱|想要|偏好|感兴趣|爱看)/u.test(body))
        store.put("memory", randomUUID(), {
          text: body,
          day: run.day,
          runId: run.id,
          created: Date.now(),
        });
    }
  });
  return report;
}
export function markdownReport(
  reports,
  { title = "昔涟的 B 站小花园", day = "" } = {},
) {
  const escape = (s) =>
    String(s ?? "")
      .replace(/[<>]/g, "")
      .replace(/\r/g, "");
  return (
    `# ${title}${day ? " · " + day : ""}\n\n` +
    reports
      .map((r) => {
        const body = (r.items ?? [])
          .map(
            (item) =>
              `### ${escape(item.title)}\n\n[${item.bvid}](https://www.bilibili.com/video/${item.bvid}) · ${escape(item.owner)}\n\n` +
              (item.say ? `**昔涟的话** ${escape(item.say)}\n\n` : "") +
              (item.reaction && item.say !== item.reaction ? `${escape(item.reaction)}\n\n` : "") +
              `**片段备查** ${escape(item.summary)}\n\n` +
              (item.reason && item.reason !== item.reaction ? `${escape(item.reason)}\n\n` : "") +
              (item.evidenceSource === "asr" ? "**内容依据** 本地语音转写，可能有识别误差\n\n" : item.evidenceSource === "subtitle" ? "**内容依据** 视频字幕\n\n" : "") +
              (item.citations ?? [])
                .map(
                  (c) =>
                    `> ${escape(c.text)} [${Math.floor(c.from / 60)}:${String(Math.floor(c.from % 60)).padStart(2, "0")}](${c.url})`,
                )
                .join("\n"),
          )
          .join("\n\n");
        const say = r.say && !(r.items ?? []).some(item => item.say === r.say) ? r.say : "";
        return `## ${r.day} · ${new Date(r.created).toISOString()}\n\n${r.diary ? "### 手记\n\n" + escape(r.diary) : ""}\n\n${body}\n\n${escape(r.summary)}\n\n${say ? "*" + escape(say) + "*" : ""}`;
      })
      .join("\n\n---\n\n")
  );
}
export function timePlaylist(videos, minutes) {
  if (![10, 30, 60].includes(Number(minutes)))
    throw new Error("请选择 10、30 或 60 分钟");
  let left = Number(minutes) * 60;
  const picked = [];
  for (const video of videos
    .filter(
      (v) =>
        v.picked && v.feedback !== "dislike" && v.queueStatus !== "watched",
    )
    .sort(
      (a, b) =>
        (b.feedback === "like") - (a.feedback === "like") ||
        (b.readAt || 0) - (a.readAt || 0),
    )) {
    if (video.duration > 0 && video.duration <= left) {
      picked.push(video);
      left -= video.duration;
    }
  }
  return {
    minutes: Number(minutes),
    seconds: Number(minutes) * 60 - left,
    items: picked,
  };
}
