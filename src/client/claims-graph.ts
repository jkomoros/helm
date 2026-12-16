/**
 * Where the hotspot view puts things: the claims most worth attention as
 * dots, grouped by what they are about, with the links between them. Plain
 * arithmetic over the snapshot, the same every time for the same claims, so
 * the picture does not jump about between renders.
 */

import type { Claim, ClaimLink, Score } from "../host/claims/types.ts";

export interface GraphNode {
  id: string;
  x: number;
  y: number;
  r: number;
  cluster: string;
  /** 0 to 1: how much of the dot is filled in. */
  doubt: number;
}

export interface GraphCluster {
  name: string;
  x: number;
  y: number;
  r: number;
  /** The sum of its claims' priorities. */
  weight: number;
}

export interface GraphEdge {
  link: ClaimLink;
  from: GraphNode;
  to: GraphNode;
}

export interface Graph {
  width: number;
  height: number;
  nodes: GraphNode[];
  clusters: GraphCluster[];
  edges: GraphEdge[];
  /** Claims in play that were left out, being the least pressing. */
  hidden: number;
}

export const UNGROUPED = "other";
const GOLDEN_ANGLE = 2.399963;
const SPREAD = 13;
const GAP = 22;

/** What a claim is filed under: its `kind`, or one catch-all. */
export function clusterOf(claim: Pick<Claim, "kind">): string {
  return claim.kind.trim().toLowerCase() || UNGROUPED;
}

/** The claims that have a score, the most pressing first. */
export function byPriority(
  claims: Claim[],
  scores: Record<string, Score>,
): Claim[] {
  return claims.filter((claim) => scores[claim.id] !== undefined)
    .sort((a, b) =>
      scores[b.id].priority - scores[a.id].priority || a.id.localeCompare(b.id)
    );
}

export function layoutGraph(
  claims: Claim[],
  scores: Record<string, Score>,
  links: ClaimLink[],
  options: { limit?: number; width?: number } = {},
): Graph {
  const width = options.width ?? 820;
  const ranked = byPriority(claims, scores);
  const shown = ranked.slice(0, options.limit ?? 80);
  const groups = new Map<string, Claim[]>();
  for (const claim of shown) {
    const name = clusterOf(claim);
    const group = groups.get(name);
    if (group) group.push(claim);
    else groups.set(name, [claim]);
  }
  const ordered = [...groups].map(([name, members]) => ({
    name,
    members,
    weight: members.reduce((sum, claim) => sum + scores[claim.id].priority, 0),
    r: 18 + SPREAD * Math.sqrt(members.length),
  })).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));

  // Rows of circles, left to right, heaviest first.
  const clusters: GraphCluster[] = [];
  const nodes: GraphNode[] = [];
  let x = GAP;
  let y = GAP;
  let rowHeight = 0;
  for (const group of ordered) {
    const size = 2 * group.r;
    if (x > GAP && x + size + GAP > width) {
      x = GAP;
      y += rowHeight + GAP + 14;
      rowHeight = 0;
    }
    const cx = x + group.r;
    const cy = y + group.r + 14;
    clusters.push({
      name: group.name,
      x: cx,
      y: cy,
      r: group.r,
      weight: Math.round(group.weight * 100) / 100,
    });
    group.members.forEach((claim, index) => {
      // A sunflower: the most pressing in the middle.
      const distance = SPREAD * Math.sqrt(index + 0.35) * 0.82;
      const angle = index * GOLDEN_ANGLE;
      const score = scores[claim.id];
      nodes.push({
        id: claim.id,
        x: Math.round((cx + distance * Math.cos(angle)) * 10) / 10,
        y: Math.round((cy + distance * Math.sin(angle)) * 10) / 10,
        r: Math.min(9, 3 + score.load * 0.9),
        cluster: group.name,
        doubt: score.uncertainty,
      });
    });
    x += size + GAP;
    rowHeight = Math.max(rowHeight, size);
  }
  const at = new Map(nodes.map((node) => [node.id, node]));
  const edges = links.flatMap((link): GraphEdge[] => {
    const from = at.get(link.from);
    const to = at.get(link.target);
    return from && to && link.state !== "rejected" ? [{ link, from, to }] : [];
  });
  return {
    width,
    height: Math.max(120, y + rowHeight + GAP + 14),
    nodes,
    clusters,
    edges,
    hidden: ranked.length - shown.length,
  };
}
