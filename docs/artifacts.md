# Artifacts

Status: slice 1 built (see [Slice 1, as built](#slice-1-as-built)). Slice 2
(versions, and agents saying what they mean) is next; slice 3 is design.

## The problem

An agent shows the user something to look at: an HTML page it wrote, a render, a
3D model, a panel. The user opens it in the side viewer, closes it, and the only
way back is to scroll the chat for the path. Agents also overwrite such files in
place, so even the path found again shows only the newest bytes.

## The design

An **artifact** is something a session's agent showed the user to look at: an
HTML page, image or 3D model its messages name by absolute path, or a panel it
opened. Three layers:

1. **The list is derived, not stored.** `src/host/artifacts.ts` reads the
   session's agent messages (with the same kind of path finder the chat uses for
   Open, Panel and View 3D) and its rows in `panels`, open and closed. A path
   named in many messages is one artifact, each message a mention. Older
   sessions have artifacts for free, and the append-only log is untouched.
2. **Each opens where it first opened,** through the routes that already serve
   it, under their rules (#171 pages, images by path, #236 models): the
   session's own directories or a temporary directory, no dot-segments, and for
   a page only one its messages named.
3. **Versions need storage of their own** (slice 2): the log never held the
   bytes.

## Slice 1, as built

- **Host.** `artifactsFrom(messages, panels)` is pure. `AgentHost.artifacts`
  reads `messagesWithPaths` (agent messages holding a `/` and a `.`, the newest
  2000) and `sessionPanels` (each panel with the log's place of its newest
  `helm.panel.*` event), and keeps the answer until the session's log moves. The
  list is ordered by the log, newest first; each artifact keeps its newest 20
  mentions, each with the message's first line (plain, whole paths cut to their
  file's name) for "from".
- **Wire.** The page asks with `{type: "artifacts", sessionId}` while the rail
  is shown, again 1.5 s after the session's log moves; the answer is
  `{type: "artifacts", artifacts}`.
- **Page** (`src/client/artifacts-view.ts`, the page's alone). An Artifacts
  section under Status in the details rail: each row its kind's icon, name and
  folder (or a panel's open/closed), when, how often it was named, and the first
  line of the message it came from. The newest 8, then **Show all**. A tap opens
  it in the side viewer, which takes the rail's place, so closing the viewer
  brings the list back: a page in `/local-files/`, an image in `/local-images/`,
  a model in `/model-view/`. An open panel's row scrolls to its card and flashes
  it. "from" scrolls the chat to the message and flashes it, if the chat has
  loaded that far; otherwise it says to scroll up.
- **A closed panel, read-only.** `/panel-past/<id>` serves a closed panel's last
  page to helm's own page only (`sec-fetch-site`), under a panel's policy, with
  helm's bridge and kit but no capability (no media, no declared files, no
  `connect-src`), and nothing it offers can be sent: sends go only to open
  panels. A page of helm's kit in the side viewer (a closed panel, a model) is
  given helm's colours when it says it is ready.
- **Phone.** The details rail already takes a phone's width from the session's
  header; the viewer does too.
- **Checked.** `test/artifacts_test.ts` (the paths found and refused, excerpts,
  grouping, order, mentions kept, where each opens, the host from the fake
  driver's messages and panels, the read-only route: only helm's page, closed
  panels only, no capability). `scripts/artifacts-check.ts` in a headless
  Chrome, desktop and 390-wide: four artifacts listed newest first, each opens
  again, closing brings the list back, a closed panel opens read-only, an open
  panel's row goes to its card, "from" to its message.
- **Not yet:** a waiting `show_panel` (it is in Needs you), and a closed panel's
  media and declared files.

## Slice 2: what the agent means, and versions

Grouping by path guesses wrong both ways: `screw_v3.stl` may be a new version of
"the screw", and one path rewritten for another purpose may be a new artifact.
Only the agent knows, so it says:

```
publish_artifact { path | panel, title, of?: <artifact id>, note? }
  → { artifact: "a7", version: 3 }
```

- Without `of`, a new artifact; with it, a new version of that one, whatever its
  path or format. `note` is the agent's line on what changed.
- The bytes are snapshotted at the call: the moment the agent says it is a
  version is the cleanest answer to files overwritten in place.
- Each call is a `helm.artifact.published` event in the log, the one record of
  intent. Bytes go to `<dataDir>/artifacts/<sha256>`, content-addressed; a small
  table indexes versions. Caps: 20 MB a file, a budget (`artifacts.maxBytes`, 2
  GB) that drops the oldest versions of archived sessions first and never an
  artifact's newest.
- `open_panel` takes `of`; an `update_panel` that replaces the page is a new
  version of its panel's artifact by itself. Inline panel versions come from the
  log (each call's html is there verbatim).
- Paths messages name without a call still list, grouped by path, so older
  sessions and agents that never call it lose nothing. A published file changed
  on disk since its call shows as "changed on disk since"; viewing it snapshots
  it.

## Slice 3 (design)

A page's sibling assets: an old version of a page loads its images and scripts
as they are on disk now, and says so. Serving an old version under a
version-scoped address would let its asset requests be told apart and
snapshotted on first load. And a repository-wide Artifacts view on the project
home, the union of its sessions' lists.
