/** Page numbers and inclusive, one-based Markdown lines refer to the verified archive. */
export interface StoryNote {
  page: number;
  summary: string;
  tags: readonly string[];
  lines: readonly (readonly [number, number])[];
}

export interface StoryEpisode {
  id: string;
  title: string;
  perspective: string;
  fact: string;
  limit: string;
  lines: readonly (readonly [number, number])[];
}

export interface StoryTask extends StoryNote {
  title: string;
  sha256: string;
  episodes: readonly StoryEpisode[];
}

export interface StoryChapter {
  version: string;
  title: string;
  tasks: readonly StoryTask[];
}

export interface AmphoreusStory {
  revision: string;
  chapters: readonly StoryChapter[];
  focusPage?: number;
}
