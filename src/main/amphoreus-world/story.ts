import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AmphoreusStory, StoryChapter, StoryTask } from "../../shared/amphoreus-story";
import { EARLY_STORY } from "../../shared/amphoreus-story-early";
import { LATE_STORY } from "../../shared/amphoreus-story-late";
import type { AmphoreusView } from "../../shared/amphoreus-world";
import type { XilianWorldData } from "../../shared/xilian-world";
import { CYRENE_EPISODES } from "../canon-experience/episodes";
import { CYRENE_SOURCES } from "../canon-experience/sources";
import { worldClock } from "./clock";

const chapters = [
  ["3.0", "落木逐火英雄纪"], ["3.1", "门扉之启，王座之终"],
  ["3.2", "走过安眠地的花丛"], ["3.3", "在黎明升起时坠落"],
  ["3.4", "因为太阳将要毁伤"], ["3.5", "英雄未死之前"],
  ["3.6", "于长夜重返大地"], ["3.7", "成为昨日的明天"],
  ["补录", "《如我所书》"],
] as const;

// Keep archive identifiers intact. Pages 39–41 are a Penacony crossover.
const notes = new Map([...EARLY_STORY, ...LATE_STORY].map(note => [note.page, note]));
export const STORY_CHAPTERS: readonly StoryChapter[] = chapters.map(([version, title]) => ({
  version, title,
  tasks: CYRENE_SOURCES.filter(source => version === "补录" ? source.page === 81
    : source.chapter === version && (source.page < 39 || source.page > 41)).map(source => {
    const note = notes.get(source.page);
    if (!note) throw new Error(`Missing story note for page ${source.page}`);
    return {
      ...note, title: source.title, sha256: source.sha256,
      episodes: CYRENE_EPISODES.filter(item => item.page === source.page)
        .map(({ id, title, perspective, fact, limit, lines }) => ({ id, title, perspective, fact, limit, lines })),
    };
  }),
}));
export const STORY_TASKS = new Map<number, StoryTask>(STORY_CHAPTERS.flatMap(chapter =>
  chapter.tasks.map(task => [task.page, task] as const)));
const revision = createHash("sha256").update(JSON.stringify(STORY_CHAPTERS)).digest("hex");
const sources = [...STORY_TASKS.values()].map(task => ({
  id: `task-${task.page}`, title: task.title, kind: "transcript" as const,
  url: `https://wiki.biligame.com/sr/${encodeURIComponent(task.title)}`,
}));
const history = [...STORY_TASKS.values()].map(({ page, title, summary }) => ({
  id: `task-${page}`, title, summary, sources: [`task-${page}`],
}));

/** No story event is assigned a wall-clock timestamp. Old simulation saves stay untouched. */
export class StoryReader {
  private readonly file: string;

  constructor(directory: string) {
    this.file = path.join(directory, "amphoreus-reading.json");
  }

  private readFocus() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (saved?.version !== 1) return { unsupported: true };
      const task = STORY_TASKS.get(saved.page);
      if (task && task.sha256 === saved.sha256) return { focusPage: task.page };
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return {};
  }

  setFocus(page: number | null) {
    const task = page === null ? undefined : STORY_TASKS.get(page);
    if (page !== null && !task) throw new Error("无效的翁法罗斯篇目");
    if (this.readFocus().unsupported) throw new Error("无法更新此版本的共读记录");
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, page, sha256: task?.sha256 }), { flag: "wx" });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  data(now: number, timezone: string): XilianWorldData {
    return {
      version: 3, revision: 1, timeline: [], diary: [], artifacts: [],
      state: {
        version: 1, worldDate: worldClock(now, timezone).date, seasonId: "翁法罗斯", dayIndex: 0,
        currentLocationId: "", activeArcId: "story", goals: [], recentEventIds: [], revision: 1,
      },
    };
  }

  view(now: number, timezone: string): AmphoreusView {
    const focusPage = this.readFocus().focusPage;
    const story: AmphoreusStory = { revision, chapters: STORY_CHAPTERS, ...(focusPage ? { focusPage } : {}) };
    return {
      name: "翁法罗斯", premise: "按开拓任务回望逐火之旅，分清各段经历的讲述者与见闻。",
      canonRevision: revision, clock: worldClock(now, timezone), story, sources, history,
      narrativeEnabled: false, narrative: null, narrativeRecovery: { canRetry: false, blockedBy: "disabled" },
      lastSuccessfulDate: null, events: [], threads: [], residents: [], activities: [], facts: [],
      residentStates: [], places: [], routes: [], gaps: [], revision: 1, budget: { limit: 0, used: 0 },
    };
  }
}
