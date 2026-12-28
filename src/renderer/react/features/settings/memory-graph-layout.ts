import type { MemoryGraph, MemoryGraphEdge, MemoryGraphNode } from "../../../../shared/memory-graph";

export type Link = { node: MemoryGraphNode; edge: MemoryGraphEdge };
export function indexGraph(graph: MemoryGraph, scope?: ReadonlySet<string>) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  if (scope) {
    // A shelf may include its evidence and provenance, never another shelf's memories.
    const visible = new Set(scope);
    for (const { from, to } of graph.edges) {
      if (scope.has(from) && nodes.get(to)?.kind !== "记忆") visible.add(to);
      if (scope.has(to) && nodes.get(from)?.kind !== "记忆") visible.add(from);
    }
    for (const id of nodes.keys()) if (!visible.has(id)) nodes.delete(id);
  }
  const links = new Map<string, Link[]>();
  for (const id of nodes.keys()) links.set(id, []);
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from),
      to = nodes.get(edge.to);
    if (!from || !to || from === to) continue;
    links.get(from.id)!.push({ node: to, edge });
    links.get(to.id)!.push({ node: from, edge });
  }
  const byDate = [...nodes.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || a.id.localeCompare(b.id));
  return { nodes, links, byDate };
}
export type GraphIndex = ReturnType<typeof indexGraph>;

// Prefer a well connected memory. A conversation referenced by hundreds of records
// is useful to navigate to, but a poor first item to read.
export function initialNode(rows: MemoryGraphNode[], index: GraphIndex) {
  let best: MemoryGraphNode | undefined;
  let score = -1;
  for (const row of rows) {
    const rank =
      Math.min(10, index.links.get(row.id)!.length) + (row.kind === "记忆" ? 10 : row.kind === "实体" ? 2 : 0);
    if (rank > score) {
      score = rank;
      best = row;
    }
  }
  return best;
}

function offset(i: number, count: number) {
  if (count === 7)
    return [
      [-92, -114],
      [145, -114],
      [216, -20],
      [152, 86],
      [27, 134],
      [-166, 78],
      [-205, -68],
    ][i];
  const angle = (count < 4 ? -0.19 : -0.64) * Math.PI + (i * 2 * Math.PI) / count;
  return [Math.cos(angle) * (i % 3 === 1 ? 199 : 224), Math.sin(angle) * (i % 3 === 0 ? 117 : 135)];
}

export function constellation(current: MemoryGraphNode, rows: MemoryGraphNode[], index: GraphIndex) {
  // Keep a readable neighbourhood. The complete graph remains reachable in the timeline.
  const cluster = new Map([[current.id, current]]);
  const cap = 12;
  for (const node of cluster.values()) {
    if (cluster.size >= cap) break;
    for (const { node: next } of index.links.get(node.id)!) {
      cluster.set(next.id, next);
      if (cluster.size >= cap) break;
    }
  }
  for (const row of rows) {
    if (cluster.size >= cap) break;
    cluster.set(row.id, row);
  }
  const points = [...cluster.values()].map((node, i) => {
    const [dx, dy] = i ? offset(i - 1, cluster.size - 1) : [0, 0];
    return { node, x: 280 + dx, y: 168 + dy, r: !i ? 24 : 12 + (i % 4) };
  });
  const positions = new Map(points.map((p) => [p.node.id, p]));
  const curves = [];
  for (const a of points) {
    const seen = new Set<string>();
    for (const { node, edge } of index.links.get(a.node.id)!) {
      const b = positions.get(node.id);
      if (!b || a.node.id >= node.id || seen.has(node.id)) continue;
      seen.add(node.id);
      const source = b.node === current ? b : a;
      const dest = source === a ? b : a;
      const dx = dest.x - source.x,
        dy = dest.y - source.y;
      const bend = source.node === current ? 0.23 : 0.12;
      const qx = source.x + dx * 0.5 + dy * bend,
        qy = source.y + dy * 0.5 - dx * bend;
      curves.push({
        source,
        dest,
        edge,
        d: `M${source.x},${source.y} Q${qx},${qy} ${dest.x},${dest.y}`,
        starX: (source.x + 2 * qx + dest.x) / 4,
        starY: (source.y + 2 * qy + dest.y) / 4,
      });
    }
  }
  return { points, curves };
}
