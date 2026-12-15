import { SKILL_DIRECTORY, type DirectoryEntry } from "./skill-directory";
import { readBodyWithLimit, type FetchLike } from "./skill-installer";
import type { SkillEntry } from "./types";

export type SkillDiscoveryPolicy = "manual" | "review" | "verified";
export type SearchCandidate = Pick<DirectoryEntry, "id" | "summary" | "keywords"> & {
  source: "installed" | "directory" | "community";
  repository?: string;
  path?: string;
  commit?: string;
  automatic?: boolean;
};

const sources = ["github/awesome-copilot", "microsoft/skills"] as const;
type Source = (typeof sources)[number];
const cache = new Map<Source, { items: SearchCandidate[]; expiresAt: number }>();
const MAX_AGE = 30 * 60_000;
const MAX_FAILED_AGE = 5 * 60_000;

function tokenize(s: string): Set<string> {
  const text = s.normalize("NFKC").toLowerCase();
  const tokens = new Set(text.match(/[a-z0-9][a-z0-9+#]*(?:\.[a-z0-9]+)*|[\p{Script=Han}]{2,}/gu) ?? []);
  for (const word of [...tokens]) {
    if (/^\p{Script=Han}{3,}$/u.test(word)) {
      for (let i = 0; i < word.length - 1; i++) tokens.add(word.slice(i, i + 2));
    }
  }
  return tokens;
}

const stop = new Set(
  "skill skills find search the for and with from this use need show make help work code a an to 帮我 怎么 一个 技能 查找 适用 使用 安装 帮忙 需要 可以 工作 代码".split(
    " "
  )
);
const translations = [
  ["测试", "test testing"],
  ["文档", "docs documentation"],
  ["调试", "debug debugging"],
  ["数据库", "database sql"],
  ["设计", "design"],
  ["迁移", "migration migrate"],
  ["无障碍", "accessibility a11y"],
  ["自动化", "automation"],
  ["云端", "azure cloud"],
  ["部署", "deploy deployment"],
  ["图表", "diagram charts"],
  ["性能", "performance"],
  ["编译", "build"],
  ["评审", "review"],
  ["分析", "analysis analytics"],
  ["搜索", "search"],
  ["容器", "docker containers"],
];

export function rankSkills(query: string, pool: SearchCandidate[], limit = 6): SearchCandidate[] {
  const raw = query.normalize("NFKC").trim().toLowerCase().slice(0, 180);
  const primary = new Set([...tokenize(raw)].filter((w) => !stop.has(w)));
  if (!primary.size) return [];
  const expanded = new Set<string>();
  for (const [phrase, words] of translations)
    if (raw.includes(phrase)) for (const s of words.split(" ")) expanded.add(s);
  const seen = new Set<string>();
  return pool
    .map((item) => {
      const id = item.id.toLowerCase();
      const name = tokenize(id);
      const summary = tokenize(item.summary);
      const tags = tokenize(item.keywords);
      let score = raw === id || raw === id.replace(/-/g, " ") ? 250 : 0;
      for (const word of primary) {
        if (name.has(word)) score += 13;
        if (tags.has(word)) score += 10;
        if (summary.has(word)) score += 6;
      }
      for (const word of expanded) if (name.has(word) && !primary.has(word)) score += 5;
      if (score > 0 && item.source === "installed") score += 5;
      if (score > 0 && item.source === "directory") score += 2;
      return { score, item };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
    .filter(({ item }) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    })
    .slice(0, limit)
    .map((x) => x.item);
}

/** Search is local, including when refreshing the optional public indexes. No
 * request path, body or header depends on the user's query or workspace. */
export function publicCandidates(repository: Source, payload: unknown): SearchCandidate[] {
  if (!payload || typeof payload !== "object") return [];
  const tree = (payload as { tree?: unknown }).tree;
  if (!Array.isArray(tree)) return [];
  const items: SearchCandidate[] = [];
  for (const value of tree) {
    if (
      !value ||
      typeof value !== "object" ||
      value.type !== "blob" ||
      value.mode !== "100644" ||
      typeof value.path !== "string"
    )
      continue;
    const match =
      /^((?:\.github\/|\.agents\/)?skills\/(?:[a-z0-9][a-z0-9-]{0,50}\/){0,2}([a-z0-9]+(?:-[a-z0-9]+)*))\/SKILL\.md$/u.exec(
        value.path
      );
    if (!match || match[2].length > 64 || value.path.length > 220) continue;
    items.push({
      id: match[2],
      repository,
      path: match[1],
      source: "community",
      summary: "在线索引，仅核对了目录名，须确认来源",
      keywords: match[1].replace(/skills\//u, ""),
    });
    if (items.length >= 2500) break;
  }
  return items;
}

async function readSource(repository: Source, fetchImpl: FetchLike, signal?: AbortSignal) {
  const now = Date.now();
  const hit = cache.get(repository);
  if (hit && hit.expiresAt > now) return hit.items;
  try {
    const timeout = AbortSignal.timeout(8500);
    const response = await fetchImpl("https://api.github.com/repos/" + repository + "/git/trees/HEAD?recursive=1", {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Cyrene-Skill-Discovery" },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("no catalog");
    }
    const body = await readBodyWithLimit(response, 8 * 1024 * 1024);
    const items = publicCandidates(repository, JSON.parse(body.toString("utf8")));
    cache.set(repository, { items, expiresAt: now + (items.length ? MAX_AGE : MAX_FAILED_AGE) });
    return items;
  } catch {
    signal?.throwIfAborted();
    // Negative cache avoids hammering GitHub while offline or rate-limited.
    cache.set(repository, { items: [], expiresAt: now + MAX_FAILED_AGE });
    return [];
  }
}

export async function searchSkills(input: {
  query: string;
  installed: SkillEntry[];
  blocked: ReadonlySet<string>;
  online?: boolean;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}) {
  input.signal?.throwIfAborted();
  const pool: SearchCandidate[] = input.installed
    .filter((s) => s.enabled && !s.hiddenFromUi)
    .map((s) => ({
      id: s.id,
      summary: s.description.replace(/\s+/gu, " ").slice(0, 176),
      keywords: s.name,
      source: "installed",
    }));
  for (const s of SKILL_DIRECTORY) pool.push({ ...s, source: "directory", automatic: !!s.digest });
  let unavailable = 0;
  if (input.online) {
    const remote = await Promise.all(
      sources.map((source) => readSource(source, input.fetchImpl ?? fetch, input.signal))
    );
    unavailable = remote.filter((items) => !items.length).length;
    pool.push(...remote.flat());
  }
  const existing = new Set(input.installed.map((s) => s.id));
  const candidates = rankSkills(
    input.query,
    pool.filter((item) => !input.blocked.has(item.id) && (item.source === "installed" || !existing.has(item.id)))
  );
  return { candidates, unavailable };
}
