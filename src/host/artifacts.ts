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
    .replace(/[`*_#>]/g, "")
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

/**
 * The session's artifacts, the most lately shown first, by the log's order. A path named in
 * many messages is one artifact, with each message a mention.
 */
export function artifactsFrom(
  messages: readonly ArtifactMessage[],
  panels: readonly ArtifactPanel[],
): SessionArtifact[] {
  const byPath = new Map<string, SessionArtifact>();
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  for (const message of ordered) {
    const found = artifactPathsIn(message.text);
    if (found.length === 0) continue;
    const mention: ArtifactMention = {
      seq: message.seq,
      at: message.ts,
      excerpt: excerpt(message.text),
    };
    for (const { kind, path } of found) {
      const key = `path:${path}`;
      const known = byPath.get(key);
      if (known) {
        known.mentions.push(mention);
        if (known.mentions.length > MENTIONS_MAX) known.mentions.shift();
        known.at = message.ts;
        known.seq = message.seq;
      } else {
        byPath.set(key, {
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
  const all: SessionArtifact[] = [...byPath.values()];
  for (const panel of panels) {
    all.push({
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
  // Newest first, by the log; ties keep a stable order by key.
  return all.sort((a, b) => b.seq - a.seq || a.key.localeCompare(b.key));
}

/**
 * Where helm's page views a closed panel again, read-only: its last page,
 * with no right to read media or files and nothing to send.
 */
export const PANEL_PAST = "/panel-past/";

/** The read-only view of a closed panel. */
export function pastPanelHref(panelId: string): string {
  return `${PANEL_PAST}${encodeURIComponent(panelId)}`;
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
