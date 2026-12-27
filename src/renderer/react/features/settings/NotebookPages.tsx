import { createContext, useContext, useEffect, useState } from "react";
import { Button, Input, Select } from "antd";
import type {
  LifeDeskView,
  LifeEdition,
  OriginRef,
  VolumeItem,
  VolumePage,
} from "../../../../shared/personal-life";
import { bindingNames, pressParagraphs, type PressIssue } from "../../../../shared/little-press";
import { flowerMap } from "../../../../shared/tide-garden";
import { LifeCreationView, SketchChanges } from "./LifeCreationView";

export const OwnerDesk = createContext<LifeDeskView | undefined>(undefined);
function ArchivedPage({ item }: { item: VolumeItem }) {
  switch (item.kind) {
    case "garden":
      return (
        <article className="cy-life__work">
          <strong>{item.visit.aim}</strong>
          <p>{item.visit.intention}</p>
          <p>{item.visit.result}</p>
          <small>{flowerMap(item.visit.pond)}</small>
          {item.visit.response && <p>{item.visit.response.line}</p>}
        </article>
      );
    case "work":
      return (
        <article className="cy-life__work">
          <strong>{item.work.title}</strong>
          {item.work.editions.map((e) => (
            <section key={e.id}>
              <small>{new Date(e.at).toLocaleString()}</small>
              <p>{e.note}</p>
              {e.creation && <LifeCreationView creation={e.creation} />}
            </section>
          ))}
        </article>
      );
    case "press":
      return (
        <>
          <IssuePage issue={item.issue} />
          <details>
            <summary>原稿与回看</summary>
            {item.issue.visits.map((v) => (
              <p key={v.at}>{v.text ?? "留白"}</p>
            ))}
            <p>{item.issue.review?.thought}</p>
          </details>
        </>
      );
    case "reflection":
      return (
        <div>
          {Object.values(item.record as Record<string, unknown>).map((v, i) =>
            typeof v === "string" ? <p key={i}>{v}</p> : null
          )}
        </div>
      );
  }
}
export function Volumes({ revision }: { revision: number }) {
  const [volume, choose] = useState(""),
    [query, search] = useState(""),
    [offset, move] = useState(0);
  const [id, select] = useState<string>(),
    [page, set] = useState<VolumePage | null>(),
    [open, toggle] = useState(false);
  useEffect(() => {
    let live = true;
    set(undefined);
    if (!open) return;
    const timer = setTimeout(
      () => {
        window.companion
          ?.readLifeVolume?.({ revision, volume, query, offset, id })
          .then((data) => {
            if (live) set(data);
          })
          .catch(() => {
            if (live) set(null);
          });
      },
      query ? 200 : 0
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [revision, volume, query, offset, id, open]);
  return (
    <details className="cy-life__volume" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>翻阅旧卷</summary>
      {open && (
        <div className="cy-life__group">
          <div className="cy-life__bar">
            <Select
              aria-label="选择旧卷"
              value={volume}
              onChange={(v) => {
                choose(v);
                select(undefined);
                move(0);
              }}
              options={[
                { label: "全部季度", value: "" },
                ...(page?.volumes ?? []).map((v) => ({
                  value: v.volume,
                  label: v.volume + " · " + v.count + " 件",
                })),
              ]}
            />
            <Input
              allowClear
              placeholder="搜索旧稿"
              maxLength={100}
              value={query}
              onChange={(e) => {
                search(e.target.value);
                select(undefined);
                move(0);
              }}
            />
          </div>
          {page === null ? (
            "旧卷已变化，请刷新"
          ) : !page ? (
            "正在读取…"
          ) : (
            <>
              {page.items.map((v) => (
                <button
                  className="cy-volume-row"
                  key={v.id}
                  type="button"
                  aria-pressed={id === v.id}
                  onClick={() => select(v.id === id ? undefined : v.id)}
                >
                  {v.title}
                  <small>{new Date(v.at).toLocaleDateString()}</small>
                </button>
              ))}
              {!page.items.length && <small>没有符合的旧稿</small>}
              {(offset > 0 || page.more) && (
                <div className="cy-life__bar">
                  <Button
                    disabled={!offset}
                    onClick={() => {
                      move(offset - 20);
                      select(undefined);
                    }}
                  >
                    上一页
                  </Button>
                  <Button
                    disabled={!page.more}
                    onClick={() => {
                      move(offset + 20);
                      select(undefined);
                    }}
                  >
                    下一页
                  </Button>
                </div>
              )}
              {page.item && <ArchivedPage item={page.item} />}
            </>
          )}
        </div>
      )}
    </details>
  );
}
export function Origin({ source }: { source: OriginRef }) {
  const view = useContext(OwnerDesk);
  const [open, toggle] = useState(false);
  const [old, save] = useState<VolumeItem>();
  const visit = source.kind === "garden" ? view?.garden?.visits.find((v) => v.id === source.id) : undefined;
  const issue =
    source.kind === "press"
      ? view?.press?.issues.find((i) => i.issueId === source.id && i.editionId === source.editionId)
      : undefined;
  const work =
    source.kind === "work"
      ? view?.works?.find(
          (w) => w.id === source.id && !w.withdrawn && w.editions.some((e) => e.id === source.editionId)
        )
      : undefined;
  useEffect(() => {
    save(undefined);
    if (!view || !open || visit || issue || work) return;
    let alive = true;
    window.companion
      ?.readLifeVolume?.({ revision: view.revision, id: source.id })
      .then((v) => {
        if (!alive || !v?.item || v.item.kind !== source.kind) return;
        if (v.item.kind === "press" && (source.kind !== "press" || v.item.issue.editionId !== source.editionId))
          return;
        save(v.item);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [view?.revision, source.id, open, !!visit, !!issue, !!work]);
  const item: VolumeItem | undefined = visit
    ? { kind: "garden", visit }
    : issue
      ? { kind: "press", issue }
      : work
        ? { kind: "work", work }
        : old;
  if (!view) return null;
  return (
    <div>
      <Button type="link" size="small" aria-expanded={open} onClick={() => toggle(!open)}>
        起于 ·{" "}
        {source.kind === "garden"
          ? "潮汐花圃" + (visit?.number ? " · 第 " + visit.number + " 次" : "")
          : source.kind === "press"
            ? "三日小刊" + (issue ? " · 第 " + issue.number + " 期" : "") + " · 第 " + (source.slot + 1) + " 回"
            : "手记"}
      </Button>
      {open && (item ? <ArchivedPage item={item} /> : <small>暂无可查看的原记录</small>)}
    </div>
  );
}
function Attachment({ pages }: { pages: LifeEdition[] }) {
  const [compare, set] = useState(false);
  const previous = pages.at(-2)?.creation,
    current = pages.at(-1)?.creation;
  if (!current) return null;
  return (
    <div className="cy-press-attachment" data-type={current.type} data-compare={compare}>
      {previous && (
        <Button size="small" onClick={() => set(!compare)}>
          {compare ? "收起对照" : "和上次并排看"}
        </Button>
      )}
      <div className="cy-life__compare">
        {compare && previous && <LifeCreationView creation={previous} />}
        <LifeCreationView creation={current} />
      </div>
      {compare && previous?.type === "sketch" && current.type === "sketch" && (
        <SketchChanges before={previous} after={current} />
      )}
    </div>
  );
}
export function IssuePage({ issue }: { issue: PressIssue }) {
  const view = useContext(OwnerDesk);
  const edition = issue.edition;
  if (!edition || !edition.printed.length) return null;
  const text = pressParagraphs(issue);
  const attachedWorks = (view?.works ?? [])
    .filter((w) => !w.withdrawn)
    .flatMap((w) =>
      w.editions.filter((e) => {
        const ref = e.originRef;
        return (
          ref?.kind === "press" &&
          ref.id === issue.issueId &&
          ref.editionId === issue.editionId &&
          edition.printed.includes(ref.slot)
        );
      })
    )
    .sort((a, b) => a.at - b.at);
  return (
    <article className="cy-press-sheet" key={issue.issueId ?? issue.number}>
      <header>
        <time>{new Date(issue.visits[0].at).toLocaleDateString()}</time>
        <b>
          第 {issue.number} 期 · {bindingNames[edition.binding]}
        </b>
      </header>
      <div className="cy-press-copy">
        {edition.printed.map((i) => (
          <p key={i}>{text[i]}</p>
        ))}
      </div>
      {(["sketch", "score"] as const).map((type) => (
        <Attachment key={type} pages={attachedWorks.filter((e) => e.creation?.type === type)} />
      ))}
      {edition.printed.map(
        (i) => issue.visits[i]?.originRef && <Origin key={i} source={issue.visits[i].originRef!} />
      )}
    </article>
  );
}
