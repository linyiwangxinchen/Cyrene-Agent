import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Input, Select, Spin } from "antd";
import { LayoutGrid, List, Network, RefreshCw, Search, X } from "lucide-react";
import type { MemoryGraph, MemoryGraphNode } from "../../../../shared/memory-graph";
import { indexGraph, initialNode, type Link } from "./memory-graph-layout";
import { MemoryConstellation } from "./MemoryConstellation";
import "./memory-graph.css";

const empty: MemoryGraph = { nodes: [], edges: [] };
const kinds = ["全部", "记忆", "实体", "主题", "出处", "表达", "会话"];
const categories = ["全部", "人物", "偏好", "事件", "项目"];

function Inspector({
  node,
  links,
  select,
  close,
  onWiki,
  fail,
}: {
  node: MemoryGraphNode;
  links: Link[];
  select: (id: string) => void;
  close: () => void;
  onWiki: (id: string) => void;
  fail: (reason: unknown) => void;
}) {
  const tags = new Set([
    ...(node.keywords ?? []),
    ...links.filter((x) => x.node.kind === "主题").map((x) => x.node.label),
  ]);
  const sources = new Set(
    links
      .filter((x) => x.node.kind === "出处" || x.node.kind === "会话")
      .map((x) => (x.node.conversationId ? "聊天记录" : x.node.label)),
  );
  if (node.conversationId) sources.add("聊天记录");
  if (node.wikiId) sources.add("Wiki");
  const conversationId = node.conversationId;
  return (
    <aside className="cy-graph-detail" aria-label="记忆详情">
      <div className="cy-graph-detail__top">
        <span>记忆详情</span>
        <button type="button" aria-label="收起详情" onClick={close}>
          <X size={15} />
        </button>
      </div>
      <h4>{node.label}</h4>
      {node.at != null && <time>{new Date(node.at).toLocaleDateString()}</time>}
      {node.detail && node.detail !== node.label && node.detail !== conversationId && <p>{node.detail}</p>}
      <dl>
        {sources.size > 0 && (
          <>
            <dt>来源</dt>
            <dd>{[...sources].slice(0, 2).join("、")}</dd>
          </>
        )}
        {node.certainty && (
          <>
            <dt>依据</dt>
            <dd>{{ explicit: "明确提到", inferred: "推断", uncertain: "待确认" }[node.certainty]}</dd>
          </>
        )}
        <dt>关联节点</dt>
        <dd>{new Set(links.map((x) => x.node.id)).size}</dd>
        {(tags.size > 0 || node.category) && (
          <>
            <dt>标签</dt>
            <dd>
              {[...new Set([node.category, ...tags])]
                .filter(Boolean)
                .slice(0, 4)
                .map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
            </dd>
          </>
        )}
      </dl>
      {node.url && (
        <a
          href={node.url}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (!window.system?.openExternal) return;
            e.preventDefault();
            void window.system.openExternal(node.url!).catch(fail);
          }}
        >
          打开原始出处
        </a>
      )}
      {node.wikiId && (
        <button type="button" onClick={() => onWiki(node.wikiId!)}>
          查看或更正 Wiki 记录
        </button>
      )}
      {conversationId && (
        <button
          type="button"
          onClick={() => {
            const store = (
              window as typeof window & {
                chatStore?: { openInReactChatWindow: (id: string) => Promise<unknown> };
              }
            ).chatStore;
            void store?.openInReactChatWindow(conversationId).catch(fail);
          }}
        >
          打开原对话
        </button>
      )}
      {!!links.length && (
        <details>
          <summary>查看关联</summary>
          {links.map(({ edge, node: other }, i) => (
            <button type="button" key={i} onClick={() => select(other.id)}>
              {edge.label} · {other.label}
            </button>
          ))}
        </details>
      )}
    </aside>
  );
}

export default function MemoryGraphPanel({
  onWiki,
  scope,
}: {
  scope?: ReadonlySet<string>;
  onWiki: (id: string) => void;
}) {
  const [graph, setGraph] = useState(empty);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("全部");
  const [category, setCategory] = useState("全部");
  const [selected, setSelected] = useState("");
  const [showDetail, setShowDetail] = useState(true);
  const [timeline, setTimeline] = useState(false);
  const [limit, setLimit] = useState(40);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    if (!window.memoryPanel?.getGraph) {
      setError("当前宿主未提供图谱接口");
      setLoading(false);
      return;
    }
    void window.memoryPanel
      .getGraph()
      .then(
        (result) => {
          if (alive) setGraph(result);
        },
        (err) => {
          if (alive) setError(String(err?.message ?? err));
        },
      )
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [revision]);
  useEffect(() => {
    if (!loading && !revision) panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [loading, revision]);
  const index = useMemo(() => indexGraph(graph, scope), [graph, scope]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return index.byDate.filter(
      (n) =>
        (!scope || scope.has(n.id)) &&
        (kind === "全部" || n.kind === kind) &&
        (category === "全部" || n.category === category) &&
        (!q || [n.label, n.detail, ...(n.keywords ?? [])].join(" ").toLowerCase().includes(q)),
    );
  }, [category, kind, query, index, scope]);
  const first = useMemo(() => initialNode(rows, index), [rows, index]);
  const current = index.nodes.get(selected) ?? first;
  const reset = () => {
    setSelected("");
    setShowDetail(true);
    setLimit(40);
  };
  const choose = (id: string) => {
    setSelected(id);
    setShowDetail(true);
    setError("");
  };
  return (
    <section ref={panel} className="cy-memory-graph" aria-label="记忆图谱">
      <header className="cy-graph-head">
        <h3>
          <Network size={17} />
          记忆图谱
        </h3>
        <small>
          记忆 {rows.filter((n) => n.kind === "记忆").length} · 节点 {rows.length}
        </small>
        <button
          type="button"
          aria-label="搜索与筛选"
          title="搜索与筛选"
          aria-pressed={searching}
          onClick={() => {
            if (searching) {
              setQuery("");
              setKind("全部");
              reset();
            }
            setSearching(!searching);
          }}
        >
          <Search size={16} />
        </button>
        <button
          type="button"
          aria-label="刷新"
          title="刷新"
          disabled={loading}
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw size={15} />
        </button>
        <div className="cy-graph-segment" role="group" aria-label="图谱视图">
          <button
            type="button"
            aria-label="关系图"
            title="关系图"
            aria-pressed={!timeline}
            onClick={() => setTimeline(false)}
          >
            <LayoutGrid size={15} />
          </button>
          <button
            type="button"
            aria-label="时间轴"
            title="时间轴"
            aria-pressed={timeline}
            onClick={() => setTimeline(true)}
          >
            <List size={16} />
          </button>
        </div>
      </header>
      {searching && (
        <div className="cy-graph-search">
          <Input
            autoFocus
            allowClear
            aria-label="搜索记忆"
            placeholder="搜索名字、原话或出处"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              reset();
            }}
          />
          <Select
            aria-label="节点类型"
            value={kind}
            options={kinds.map((value) => ({ value, label: value }))}
            onChange={(v) => {
              setKind(v);
              reset();
            }}
          />
        </div>
      )}
      {error && <Alert type="error" title={error} />}
      <div className="cy-graph-canvas">
        <div className="cy-graph-segment cy-graph-tabs" role="group" aria-label="记忆分类">
          {categories.map((v) => (
            <button
              type="button"
              key={v}
              aria-pressed={v === category}
              onClick={() => {
                setCategory(v);
                reset();
              }}
            >
              {v}
            </button>
          ))}
        </div>
        {loading ? (
          <div className="cy-graph-empty">
            <Spin />
          </div>
        ) : !rows.length || !current ? (
          <div className="cy-graph-empty">
            <Network size={32} />
            {index.nodes.size ? "没有匹配的记忆" : "还没有可展示的记忆"}
          </div>
        ) : (
          <div className="cy-graph-layout">
            {timeline ? (
              <div className="cy-graph-list">
                {rows.slice(0, limit).map((n) => (
                  <button type="button" key={n.id} aria-pressed={current === n} onClick={() => choose(n.id)}>
                    <time>{n.at ? new Date(n.at).toLocaleDateString() : "日期未知"}</time>
                    <span>
                      {n.kind} · {n.label}
                    </span>
                  </button>
                ))}
                {rows.length > limit && (
                  <button type="button" onClick={() => setLimit((n) => n + 60)}>
                    显示更多
                  </button>
                )}
              </div>
            ) : (
              <MemoryConstellation
                current={current}
                rows={rows}
                index={index}
                select={choose}
                reset={reset}
              />
            )}
            {showDetail && (
              <Inspector
                key={current.id}
                node={current}
                links={index.links.get(current.id)!}
                onWiki={onWiki}
                fail={(err) => setError(String(err))}
                select={choose}
                close={() => setShowDetail(false)}
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}
