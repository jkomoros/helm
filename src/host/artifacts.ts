/**
 * A session's artifacts: what its agent showed the user to look at, for the
 * list in the details rail (`docs/artifacts.md`). Derived, never stored: the
 * HTML pages, images and 3D models its messages name by absolute path (the
 * same paths the chat gives Open, Panel and View 3D), and its panels, open
 * and closed.
 *
 * Pure: the host hands in the messages and panels it read from the store.
 */

import type {
  ArtifactKind,
  ArtifactMention,
  ArtifactVersion,
  ArtifactVersionRow,
  SessionArtifact,
} from "./types.ts";

const PAGES = "html?";
const IMAGES = "png|jpe?g|gif|webp|svg";
const MODELS = "stl|obj|ply|pcd|glb|gltf|3mf|gcode|gco";

/**
 * Absolute paths to artifacts anywhere in a message's markdown source, code
 * spans, links and images included, as `htmlPathsInSource` finds pages.
 */
const IN_SOURCE = new RegExp(
  `(?<![\\w./~:-])/[^\\s<>"'\`()\\[\\]]*\\.(?:${PAGES}|${IMAGES}|${MODELS})(?![\\w-])`,
  "gi",
);

const KIND_OF: [RegExp, ArtifactKind][] = [
  [new RegExp(`\\.(?:${PAGES})$`, "i"), "page"],
  [new RegExp(`\\.(?:${IMAGES})$`, "i"), "image"],
  [new RegExp(`\\.(?:${MODELS})$`, "i"), "model"],
];

/** What kind of artifact a path names, by its extension. */
export function artifactKind(path: string): ArtifactKind | undefined {
  return KIND_OF.find(([pattern]) => pattern.test(path))?.[1];
}

/**
 * Every artifact path a message's source names, in order, once each. No
 * segment may start with a dot, and none may be `..`: helm would not serve
 * it, so it is not listed.
 */
export function artifactPathsIn(
  text: string,
): { kind: ArtifactKind; path: string }[] {
  const found: { kind: ArtifactKind; path: string }[] = [];
  for (const path of new Set(text.match(IN_SOURCE) ?? [])) {
    if (path.split("/").slice(1).some((part) => part.startsWith("."))) {
      continue;
    }
    if (path.includes("//")) continue;
    const kind = artifactKind(path);
    if (kind) found.push({ kind, path });
  }
  return found;
}

/** The mentions kept per artifact: the newest. */
export const MENTIONS_MAX = 20;

/** A message's first line, as plain as cheaply made, for "from …". */
export function excerpt(text: string, max = 100): string {
  // Outside code fences: the words, not the code.
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "\n");
  const line = prose.split("\n").map((each) => each.trim())
    .find((each) => each !== "") ?? "";
  const plain = line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*#>]/g, "")
    // A whole path says less than its file's name, in a narrow rail.
    .replace(/(?<![\w./~:-])\/(?:[^\s/]+\/)+([^\s/]+)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/** An agent message as the host read it. */
export interface ArtifactMessage {
  seq: number;
  ts: string;
  text: string;
}

/** A panel of the session, open or closed, as the host read it. */
export interface ArtifactPanel {
  id: string;
  title: string;
  status: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  home: boolean;
  /** The log's place of its newest `helm.panel.*` event; 0 if none. */
  seq?: number;
}

/** The versions told per artifact: the newest. */
export const VERSIONS_MAX = 50;

/**
 * The session's artifacts, the most lately shown first, by the log's order.
 * A path named in many messages is one artifact, with each message a
 * mention. An artifact the agent published (`publish_artifact`) takes in the
 * paths and panels its versions are of, with their mentions and versions:
 * the agent's word on what belongs together wins over the path.
 */
export function artifactsFrom(
  messages: readonly ArtifactMessage[],
  panels: readonly ArtifactPanel[],
  versions: readonly ArtifactVersionRow[] = [],
): SessionArtifact[] {
  const byKey = new Map<string, SessionArtifact>();
  const excerpts = new Map<number, string>();
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  for (const message of ordered) {
    const found = artifactPathsIn(message.text);
    if (found.length === 0) continue;
    const mention: ArtifactMention = {
      seq: message.seq,
      at: message.ts,
      excerpt: excerpt(message.text),
    };
    excerpts.set(message.seq, mention.excerpt);
    for (const { kind, path } of found) {
      const key = `path:${path}`;
      const known = byKey.get(key);
      if (known) {
        known.mentions.push(mention);
        known.at = message.ts;
        known.seq = message.seq;
      } else {
        byKey.set(key, {
          key,
          kind,
          title: path.split("/").at(-1)!,
          path,
          at: message.ts,
          seq: message.seq,
          mentions: [mention],
        });
      }
    }
  }
  const panelOf = new Map(panels.map((panel) => [panel.id, panel]));
  for (const panel of panels) {
    byKey.set(`panel:${panel.id}`, {
      key: `panel:${panel.id}`,
      kind: "panel",
      title: panel.title,
      panelId: panel.id,
      panelStatus: panel.status,
      ...(panel.home ? { home: true } : {}),
      at: panel.status === "closed" && panel.closedAt
        ? panel.closedAt
        : panel.updatedAt,
      seq: panel.seq ?? 0,
      mentions: [],
    });
  }

  // Each artifact's kept versions, by its key.
  const kept = new Map<string, ArtifactVersionRow[]>();
  for (const row of versions) {
    kept.set(row.artifact, [...(kept.get(row.artifact) ?? []), row]);
  }
  for (const [key, rows] of kept) {
    if (/^a\d+$/.test(key) || byKey.has(key)) continue;
    // Kept, though nothing lists it any longer (a message since cut off).
    const last = rows.at(-1)!;
    byKey.set(key, {
      key,
      kind: last.kind,
      title: last.title,
      ...(last.path ? { path: last.path } : {}),
      ...(last.panelId ? { panelId: last.panelId } : {}),
      at: last.createdAt,
      seq: last.seq,
      mentions: [],
    });
  }

  // The agent's artifacts, the earliest published first, so that a path
  // two of them were of goes to the later.
  const published = [...kept.entries()]
    .filter(([key]) => /^a\d+$/.test(key))
    .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)));
  const claimed = new Map<string, string>();
  for (const [key, rows] of published) {
    for (const row of rows) {
      if (row.path) claimed.set(`path:${row.path}`, key);
      if (row.panelId) claimed.set(`panel:${row.panelId}`, key);
    }
  }
  for (const [key, rows] of published) {
    const last = rows.at(-1)!;
    const panel = last.panelId ? panelOf.get(last.panelId) : undefined;
    const merged: SessionArtifact = {
      key,
      kind: last.kind,
      title: last.title,
      ...(last.path ? { path: last.path } : {}),
      ...(last.panelId ? { panelId: last.panelId } : {}),
      ...(panel ? { panelStatus: panel.status } : {}),
      ...(panel?.home ? { home: true } : {}),
      at: last.createdAt,
      seq: Math.max(...rows.map((row) => row.seq)),
      mentions: [],
      published: key,
    };
    const all = [...rows];
    for (const [from, to] of claimed) {
      if (to !== key) continue;
      const taken = byKey.get(from);
      if (!taken) continue;
      byKey.delete(from);
      merged.mentions.push(...taken.mentions);
      all.push(...(kept.get(from) ?? []));
      if (taken.seq > merged.seq) {
        merged.seq = taken.seq;
        merged.at = taken.at;
      }
    }
    merged.mentions.sort((a, b) => a.seq - b.seq);
    byKey.set(key, merged);
    kept.set(key, all.sort((a, b) => a.seq - b.seq || a.id - b.id));
  }

  for (const artifact of byKey.values()) {
    if (artifact.mentions.length > MENTIONS_MAX) {
      artifact.mentions = artifact.mentions.slice(-MENTIONS_MAX);
    }
    const all = kept.get(artifact.key);
    if (!all?.length) continue;
    // The same bytes twice in a row are one version: the later, which may
    // carry the agent's note (a file named, then published as it was).
    const rows = all.filter((row, at) => all[at + 1]?.sha256 !== row.sha256);
    const told = rows.map((row, at): ArtifactVersion => ({
      id: row.id,
      version: at + 1,
      at: row.createdAt,
      seq: row.seq,
      origin: row.origin,
      ...(row.path ? { path: row.path } : {}),
      ...(row.note ? { note: row.note } : {}),
      ...(row.origin === "named" && excerpts.has(row.seq)
        ? { excerpt: excerpts.get(row.seq) }
        : {}),
      size: row.size,
    }));
    artifact.versions = told.slice(-VERSIONS_MAX);
  }
  // Newest first, by the log; ties keep a stable order by key.
  return [...byKey.values()].sort((a, b) =>
    b.seq - a.seq || a.key.localeCompare(b.key)
  );
}

/**
 * Where helm's page views a closed panel again, read-only: its last page,
 * with no right to read media or files and nothing to send.
 */
export const PANEL_PAST = "/panel-past/";

/** The read-only view of a closed panel, or of a kept version of its page. */
export function pastPanelHref(panelId: string, version?: number): string {
  return `${PANEL_PAST}${encodeURIComponent(panelId)}${
    version === undefined ? "" : `?v=${version}`
  }`;
}

/** The panel a read-only view's address names, if it is such an address. */
export function parsePastPanelPath(pathname: string): string | undefined {
  if (!pathname.startsWith(PANEL_PAST)) return undefined;
  const rest = pathname.slice(PANEL_PAST.length);
  if (!rest || rest.includes("/")) return undefined;
  try {
    const id = decodeURIComponent(rest);
    return /^[\w-]+$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The segment that names a kept version inside a viewer's address:
 * `/dir/@helm-v12/page.html` is version 12 of `/dir/page.html`, and the
 * files the page loads beside it (`/dir/@helm-v12/style.css`) are read from
 * `/dir/` as they are now.
 */
const VERSION_SEGMENT = /^@helm-v(\d+)$/;

/** The address of a kept version of the file at `path`. */
export function versionPath(path: string, id: number): string {
  const at = path.lastIndexOf("/");
  return `${path.slice(0, at)}/@helm-v${id}${path.slice(at)}`;
}

/**
 * The version a viewer's path names, and the file on disk it stands for;
 * undefined if it names none. Only one such segment counts.
 */
export function parseVersionPath(
  path: string,
): { id: number; path: string } | undefined {
  const parts = path.split("/");
  const at = parts.findIndex((part) => VERSION_SEGMENT.test(part));
  if (at < 1) return undefined;
  const id = Number(VERSION_SEGMENT.exec(parts[at])![1]);
  const rest = [...parts.slice(0, at), ...parts.slice(at + 1)];
  if (rest.some((part) => VERSION_SEGMENT.test(part))) return undefined;
  return { id, path: rest.join("/") || "/" };
}
