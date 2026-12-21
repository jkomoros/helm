/**
 * Keeps the versions of a session's artifacts (`docs/artifacts.md`, slice
 * 2): what the agent publishes with `publish_artifact`, what a message names
 * as it was when named, a panel's page as it is opened or replaced, and a
 * file the user views that changed since it was last kept. Bytes go to
 * `ArtifactBlobs` once per content; `artifact_versions` says whose they are.
 *
 * A version is added only when the bytes differ from the artifact's newest,
 * so a page named in ten messages unchanged is one version. Captures of one
 * session run one at a time, so two cannot number the same version.
 */

import { artifactPathsIn } from "./artifacts.ts";
import {
  ARTIFACT_BYTES_DEFAULT,
  type ArtifactBlobs,
  readArtifactFile,
} from "./artifact-store.ts";
import type { Published, PublishInput } from "./artifact-tools.ts";
import type { Store } from "./store.ts";
import type {
  ArtifactKind,
  ArtifactOrigin,
  ArtifactVersionRow,
} from "./types.ts";

/** Where a session's files may be read from, as its viewers read them. */
export interface ArtifactPlaces {
  cwd: string;
  roots: string[];
  tmp: string[];
}

export interface ArtifactKeeperOptions {
  store: Store;
  blobs: ArtifactBlobs;
  /** The session's places now: it can be moved. Undefined if it is gone. */
  places(sessionId: string): ArtifactPlaces | undefined;
  /** The bytes all versions may hold together. */
  maxBytes?: number;
}

/** What a capture keeps, before the store numbers it. */
interface Capture {
  artifact: string;
  kind: ArtifactKind;
  path?: string;
  panelId?: string;
  title: string;
  note?: string;
  seq: number;
  origin: ArtifactOrigin;
  type: string;
  data: Uint8Array<ArrayBuffer>;
}

/** A file's size and time, and the hash of what it held then. */
interface Seen {
  size: number;
  mtime: number;
  sha: string;
}

export class ArtifactKeeper {
  #options: ArtifactKeeperOptions;
  #queues = new Map<string, Promise<unknown>>();
  /** What each viewed file held, by size and time, so a view hashes rarely. */
  #seen = new Map<string, Seen>();

  constructor(options: ArtifactKeeperOptions) {
    this.#options = options;
  }

  get blobs(): ArtifactBlobs {
    return this.#options.blobs;
  }

  /** Runs `work` after the session's earlier captures. */
  #serial<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(sessionId) ?? Promise.resolve();
    const next = before.catch(() => {}).then(work);
    const settled = next.catch(() => {});
    this.#queues.set(sessionId, settled);
    settled.then(() => {
      if (this.#queues.get(sessionId) === settled) {
        this.#queues.delete(sessionId);
      }
    });
    return next;
  }

  /** Waits for a session's captures under way: for tests. */
  async settled(sessionId: string): Promise<void> {
    await this.#queues.get(sessionId);
  }

  /** Keeps a capture as a new version, unless its bytes are the newest's. */
  async #keep(
    sessionId: string,
    capture: Capture,
    force = false,
  ): Promise<ArtifactVersionRow | undefined> {
    const { store, blobs } = this.#options;
    const sha = await blobs.put(capture.data);
    const newest = store.latestArtifactVersion(sessionId, capture.artifact);
    if (!force && newest?.sha256 === sha) return undefined;
    const row = store.addArtifactVersion({
      sessionId,
      artifact: capture.artifact,
      kind: capture.kind,
      ...(capture.path ? { path: capture.path } : {}),
      ...(capture.panelId ? { panelId: capture.panelId } : {}),
      title: capture.title,
      ...(capture.note ? { note: capture.note } : {}),
      seq: capture.seq,
      origin: capture.origin,
      sha256: sha,
      size: capture.data.byteLength,
      type: capture.type,
    });
    await this.#prune();
    return row;
  }

  /** Drops the oldest versions while all of them hold more than allowed. */
  async #prune(): Promise<void> {
    const { store, blobs } = this.#options;
    const max = this.#options.maxBytes ?? ARTIFACT_BYTES_DEFAULT;
    while (store.artifactBytes() > max) {
      const batch = store.prunableArtifactVersions(20);
      if (batch.length === 0) return;
      for (const version of batch) {
        const gone = store.dropArtifactVersion(version.id);
        if (gone) await blobs.delete(gone);
        if (store.artifactBytes() <= max) return;
      }
    }
  }

  /** The artifact a path's versions go to: the agent's, else its own. */
  #artifactOfPath(sessionId: string, path: string): string {
    return this.#options.store.publishedArtifactOf(sessionId, { path }) ??
      `path:${path}`;
  }

  #artifactOfPanel(sessionId: string, panelId: string): string {
    return this.#options.store.publishedArtifactOf(sessionId, { panelId }) ??
      `panel:${panelId}`;
  }

  /**
   * Publishes what the agent asked: a new artifact, or with `of` a new
   * version of one it published. Rejects with why not. Always a version,
   * even of bytes kept already: the agent said this is one.
   */
  publish(
    sessionId: string,
    input: PublishInput,
    seq: number,
  ): Promise<Published & { row: ArtifactVersionRow }> {
    return this.#serial(sessionId, async () => {
      const { store } = this.#options;
      const count = store.publishedArtifactCount(sessionId);
      let artifact: string;
      if (input.of !== undefined) {
        if (
          !/^a\d+$/.test(input.of) ||
          !store.latestArtifactVersion(sessionId, input.of)
        ) {
          throw new Error(
            count === 0
              ? `There is no artifact ${input.of}: you have published none ` +
                "yet. Leave out `of` for a new one."
              : `There is no artifact ${input.of} in this session: yours are ` +
                `a1 to a${count}.`,
          );
        }
        artifact = input.of;
      } else {
        artifact = `a${count + 1}`;
      }
      let capture: Capture;
      if (input.panel !== undefined) {
        const panel = store.sessionPanels(sessionId)
          .find((each) => each.id === input.panel);
        const html = panel &&
          (store.openPanelHtml(panel.id) ?? store.closedPanelHtml(panel.id));
        if (!panel || html === undefined) {
          throw new Error(`There is no panel ${input.panel} of yours.`);
        }
        capture = {
          artifact,
          kind: "panel",
          panelId: panel.id,
          title: input.title ?? panel.title,
          seq,
          origin: "published",
          type: "text/html; charset=utf-8",
          data: new TextEncoder().encode(html),
        };
      } else {
        const places = this.#options.places(sessionId);
        if (!places) throw new Error("This session is gone.");
        const file = await readArtifactFile(
          input.path!,
          places.cwd,
          places.roots,
          places.tmp,
        );
        capture = {
          artifact,
          kind: file.kind,
          path: file.path,
          title: input.title ?? file.path.split("/").at(-1)!,
          seq,
          origin: "published",
          type: file.type,
          data: file.data,
        };
      }
      if (input.note) capture.note = input.note;
      const row = (await this.#keep(sessionId, capture, true))!;
      return { artifact, version: row.version, title: row.title, row };
    });
  }

  /**
   * Keeps what each file a message names holds now, as a version of its
   * artifact, if it changed. A file that cannot be read is passed over.
   */
  captureNamed(sessionId: string, seq: number, text: string): Promise<void> {
    const found = artifactPathsIn(text);
    if (found.length === 0) return Promise.resolve();
    return this.#serial(sessionId, async () => {
      const places = this.#options.places(sessionId);
      if (!places) return;
      for (const { path } of found) {
        // Unchanged since its newest version was kept: not read again.
        const artifact = this.#artifactOfPath(sessionId, path);
        const newest = this.#options.store.latestArtifactVersion(
          sessionId,
          artifact,
        );
        if (newest && this.#unchanged(sessionId, path, newest.sha256)) continue;
        const file = await readArtifactFile(
          path,
          places.cwd,
          places.roots,
          places.tmp,
        ).catch(() => undefined);
        if (!file) continue;
        const kept = await this.#keep(sessionId, {
          artifact,
          kind: file.kind,
          path: file.path,
          title: newest?.title ?? file.path.split("/").at(-1)!,
          seq,
          origin: "named",
          type: file.type,
          data: file.data,
        });
        this.#remember(sessionId, path, kept?.sha256 ?? newest?.sha256);
      }
    });
  }

  /** The file's size and time are as when it last held `sha`. */
  #unchanged(sessionId: string, path: string, sha: string): boolean {
    const seen = this.#seen.get(`${sessionId}\0${path}`);
    if (!seen || seen.sha !== sha) return false;
    try {
      const info = Deno.statSync(path);
      return info.size === seen.size &&
        (info.mtime?.getTime() ?? 0) === seen.mtime;
    } catch {
      return false;
    }
  }

  /** Remembers the file's size and time as holding `sha`. */
  #remember(sessionId: string, path: string, sha: string | undefined): void {
    if (!sha) return;
    try {
      const info = Deno.statSync(path);
      this.#seen.set(`${sessionId}\0${path}`, {
        size: info.size,
        mtime: info.mtime?.getTime() ?? 0,
        sha,
      });
    } catch {
      // Gone since: nothing to remember.
    }
  }

  /** Keeps a panel's page as it is opened or replaced, if it changed. */
  capturePanel(
    sessionId: string,
    panelId: string,
    title: string,
    html: string,
    seq: number,
  ): Promise<void> {
    return this.#serial(sessionId, async () => {
      const artifact = this.#artifactOfPanel(sessionId, panelId);
      const newest = this.#options.store.latestArtifactVersion(
        sessionId,
        artifact,
      );
      await this.#keep(sessionId, {
        artifact,
        kind: "panel",
        panelId,
        title: newest?.title ?? title,
        seq,
        origin: "panel",
        type: "text/html; charset=utf-8",
        data: new TextEncoder().encode(html),
      });
    });
  }

  /**
   * The user views a file an artifact names: kept again if it changed since
   * it was last kept, so what an agent overwrote later is not lost. Only a
   * file already kept as some artifact's version is looked at, and by its
   * size and time first, so a view rarely reads it whole.
   */
  captureSeen(sessionId: string, path: string, seq: number): Promise<void> {
    const { store } = this.#options;
    const artifact = this.#artifactOfPath(sessionId, path);
    const newest = store.latestArtifactVersion(sessionId, artifact);
    if (!newest) return Promise.resolve();
    if (this.#unchanged(sessionId, path, newest.sha256)) {
      return Promise.resolve();
    }
    return this.#serial(sessionId, async () => {
      const places = this.#options.places(sessionId);
      if (!places) return;
      const file = await readArtifactFile(
        path,
        places.cwd,
        places.roots,
        places.tmp,
      ).catch(() => undefined);
      if (!file) return;
      const kept = await this.#keep(sessionId, {
        artifact,
        kind: file.kind,
        path: file.path,
        title: newest.title,
        seq,
        origin: "seen",
        type: file.type,
        data: file.data,
      });
      this.#remember(sessionId, path, kept?.sha256 ?? newest.sha256);
    });
  }
}
