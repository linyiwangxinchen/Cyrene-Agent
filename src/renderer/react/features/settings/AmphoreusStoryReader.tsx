import { useCyreneAvatar } from "../../hooks/useCyreneAvatar";
import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Bookmark, ChevronLeft, ChevronRight, MessagesSquare, Search, X } from "lucide-react";
import type { AmphoreusStory, StoryTask } from "../../../../shared/amphoreus-story";
import { useTranslation } from "../../i18n";
import { StorySource } from "./StorySource";
import "./amphoreus-story.css";

const BOOKMARK = "cyrene:amphoreus:story-page";
const label = "settingsPage.amphoreus.story.";

function lastPage() {
  try { return Number(localStorage.getItem(BOOKMARK)); }
  catch { return undefined; }
}

function searchText(task: StoryTask) {
  return [
    task.title, task.summary, ...task.tags,
    ...task.episodes.flatMap(note => [note.perspective, note.title, note.fact]),
  ].join(" ").normalize("NFKC").toLowerCase();
}

export function AmphoreusStoryReader({ story }: { story: AmphoreusStory }) {
  const { t } = useTranslation();
  const avatar=useCyreneAvatar();
  const entries = useMemo(() => story.chapters.flatMap(chapter => chapter.tasks.map((task, order) => ({
    chapter, task, order, text: [chapter.version, chapter.title, searchText(task)].join(" ").toLowerCase(),
  }))), [story]);
  const [page, setPage] = useState(lastPage);
  const [query, setQuery] = useState("");
  const [focusPage, setFocusPage] = useState(story.focusPage);
  const [sharing, setSharing] = useState<"idle" | "pending" | "error">("idle");
  const [source, setSource] = useState<StoryTask["lines"]>();
  const index = Math.max(0, entries.findIndex(entry => entry.task.page === page));
  const current = entries[index];
  const focused = entries.find(entry => entry.task.page === focusPage);
  const terms = query.trim().normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const list = useRef<HTMLOListElement>(null);
  const article = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const menu = list.current;
    if (!menu) return;
    const active = menu.querySelector<HTMLElement>('[aria-current="page"]');
    menu.scrollTop = active ? active.offsetTop - (menu.clientHeight - active.offsetHeight) / 2 : 0;
  }, [index, query]);
  if (!current) return <section><h1>{t("settingsPage.amphoreus.title")}</h1><p role="status">{t(label + "empty")}</p></section>;

  const { chapter, task } = current;
  const results = entries.filter(entry => terms.length
    ? terms.every(term => entry.text.includes(term))
    : entry.chapter === chapter);
  const extraCount = entries.filter(entry => entry.chapter.version === "补录").length;
  const matchingNote = task.episodes.findIndex(note =>
    terms.some(term => [note.perspective, note.title, note.fact].some(text => text.includes(term))));
  const openNote = Math.max(0, matchingNote);
  const canShare = !!window.companion.setWorldStoryFocus;
  const canRead = !!window.companion.getWorldStoryPage;
  const shared = focused === current;
  const version = (value: string) => value === "补录" ? t(label + "supplement") : value;

  // Reading state belongs to this device. Only the explicit share action changes private-chat context.
  function navigate(next: number, keepQuery = false) {
    if (!keepQuery) setQuery("");
    setPage(next);
    setSource(undefined);
    try { localStorage.setItem(BOOKMARK, String(next)); } catch { /* Private storage can be unavailable. */ }
    if (!article.current?.contains(document.activeElement)) {
      article.current?.focus({ preventScroll: true });
      article.current?.querySelector("h2")?.scrollIntoView?.({ block: "nearest" });
    }
  }
  async function share(next: number | null) {
    if (sharing === "pending" || !window.companion.setWorldStoryFocus) return;
    setSharing("pending");
    try {
      await window.companion.setWorldStoryFocus(next);
      setFocusPage(next ?? undefined);
      setSharing("idle");
    } catch {
      setSharing("error");
    }
  }
  function references(ranges: StoryTask["lines"]) {
    return <span className="cy-story__lines">{ranges.map(([start, end]) => {
      const text = start === end ? String(start) : `${start}–${end}`;
      return canRead
        ? <button key={text} type="button" onClick={() => setSource([[start, end]])}
            aria-label={t(label + "jump", { lines: text })}>{text}</button>
        : <span key={text}>{text}</span>;
    })}</span>;
  }
  return <section className="cy-settings-section cy-story" aria-label={t("settingsPage.amphoreus.title")} data-settings-search-loading="false">
    <header className="cy-story__heading">
      <h1>{t("settingsPage.amphoreus.title")}</h1>
    </header>
    <div className="cy-story__spread">
      <nav className="cy-story__index" aria-label={t(label + "contents")}>
        <strong data-settings-search-id="settingsPage.amphoreus.story.contents">{t(label + "contents")}</strong>
      <div className="cy-story-progress">      <span title={t(label + "bookmark")}><Bookmark size={14} aria-hidden />
        {chapter.version === "补录"
          ? t(label + "supplementProgress", { current: current.order + 1, total: chapter.tasks.length })
          : t(label + "progress", { current: index + 1, total: entries.length - extraCount })}
        {extraCount > 0 && chapter.version !== "补录" && <span>{t(label + "extras", { total: extraCount })}</span>}
      </span>
        <progress aria-label={t(label+"contents")} max={chapter.version==="补录"?chapter.tasks.length:entries.length-extraCount} value={chapter.version==="补录"?current.order+1:index+1}/></div>
        <select value={chapter.version} aria-label={t(label + "chapter")} onChange={event => {
          const first = story.chapters.find(item => item.version === event.target.value)?.tasks[0];
          if (first) navigate(first.page);
        }}>
          {story.chapters.filter(item => item.tasks.length).map(item =>
            <option key={item.version} value={item.version}>{version(item.version)} · {item.title}</option>)}
        </select>
        <div className="cy-story__search">
          <Search size={15} aria-hidden />
          <input type="search" ref={search} value={query} data-settings-search-id="settingsPage.amphoreus.story.search"
            onChange={event => setQuery(event.target.value)}
            placeholder={t(label + "placeholder")} aria-label={t(label + "search")} />
          {query && <button type="button" aria-label={t(label + "clear")} onClick={() => {
            setQuery("");
            search.current?.focus();
          }}><X size={14} aria-hidden /></button>}
        </div>
        {terms.length > 0 && <span role="status">{t(label + (results.length ? "matches" : "noMatches"), { total: results.length })}</span>}
        <ol ref={list}>
          {results.map(entry => <li key={entry.task.page}>
            <button type="button" onClick={() => navigate(entry.task.page, true)}
              aria-current={entry === current ? "page" : undefined}>
              <small>{terms.length ? version(entry.chapter.version) : String(entry.order + 1).padStart(2, "0")}</small>
              <span lang="zh-CN">{entry.task.title}</span>
            </button>
          </li>)}
        </ol>
      </nav>
      <article ref={article} tabIndex={-1} className="cy-story__page" aria-labelledby="amphoreus-task-title">
        <div className="cy-story__chapter">
          <span>{version(chapter.version)} · <span lang="zh-CN">{chapter.title}</span></span>
          <div>
            <button type="button" disabled={!index} onClick={() => navigate(entries[index - 1].task.page)}>
              <ChevronLeft size={15} aria-hidden />{t(label + "previous")}
            </button>
            <button type="button" disabled={index === entries.length - 1} onClick={() => navigate(entries[index + 1].task.page)}>
              {t(label + "next")}<ChevronRight size={15} aria-hidden />
            </button>
          </div>
        </div>
        <h2 id="amphoreus-task-title" lang="zh-CN" aria-live="polite">{task.title}</h2>
        <div className="cy-story__actions">
          <button className="cy-story__primary" type="button" disabled={!canShare || sharing === "pending"} aria-pressed={shared}
            onClick={() => void share(shared ? null : task.page)} data-settings-search-id="settingsPage.amphoreus.story.share">
            <MessagesSquare size={16} aria-hidden />{t(label + (shared ? "unshare" : "share"))}
          </button>
          <button type="button" disabled={!canRead} onClick={() => setSource(task.lines)}
            data-settings-search-id="settingsPage.amphoreus.story.source"><BookOpen size={16} aria-hidden />{t(label + "source")}</button>
        </div>
        {!canRead && <p className="cy-story__note">{t(label + "missing")}</p>}
        <div className="cy-story__note" role="status">
          {sharing === "error" && <div role="alert">{t(label + "shareError")}</div>}
          {canShare && focused && !shared && <div className="cy-story__focus">
            <span>{t(label + "shared")}</span>
            <button type="button" lang="zh-CN" onClick={() => navigate(focused.task.page)}>{focused.task.title}</button>
            <button type="button" disabled={sharing === "pending"} onClick={() => void share(null)}>{t(label + "unshare")}</button>
          </div>}
          {canShare && t(label + (shared ? "shareHint" : "privateHint"))}
        </div>
        <section className="cy-story__summary" key={task.page}>
          <h3>{t(label + (chapter.version === "补录" ? "supplementSummary" : "summary"))}</h3>
          <p lang="zh-CN">{task.summary}</p>
          <div className="cy-story__tags">{task.tags.map(tag =>
            <button key={tag} type="button" lang="zh-CN" onClick={() => {
              setQuery(tag);
              search.current?.focus();
            }}>{tag}</button>)}</div>
          <div className="cy-story__note">{t(label + "lines", { page: task.page })} {references(task.lines)}</div>
        </section>
        <section className="cy-story__episodes" key={`notes-${task.page}`}>
          <h3><img width={30} height={30} loading="lazy" decoding="async" src={avatar} alt=""/>{t(label + "perspective")}</h3>
          <p className="cy-story__note">{t(label + (task.episodes.length ? "noteHint" : "noNotes"))}</p>
          {task.episodes.map((episode, i) => <details key={episode.id} open={i === openNote}>
            <summary lang="zh-CN"><span>{episode.perspective}</span>{episode.title}</summary>
            <p lang="zh-CN">{episode.fact}</p>
            {episode.limit && <p className="cy-story__limit"><strong>{t(label + "limit")}</strong> <span lang="zh-CN">{episode.limit}</span></p>}
            <div className="cy-story__note">{t(label + "lines", { page: task.page })} {references(episode.lines)}</div>
          </details>)}
        </section>
      </article>
    </div>
    {source && <StorySource task={task} ranges={source} onClose={() => setSource(undefined)} />}
  </section>;
}
