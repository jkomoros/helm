# Rich views: interactive 3D and other heavy viewers in a panel

Status: design, not built.

## The problem

An agent working on something physical or spatial wants to show it, not describe
it: a part it has just modelled, three variants of a screw to choose between, a
G-code toolpath with the layer the printer is on, a point cloud, a chart of ten
thousand points, a map. Each of these needs a real library (a WebGL renderer and
file loaders, a charting engine), and that library needs to read a file the
agent made, which may be tens of megabytes.

Panels (`docs/agent-panels.md`) can show none of this today, by design:

- **No library.** A panel's page is at most 256 KB, and its policy is
  `script-src 'unsafe-inline'`: it loads no script by address. three.js alone is
  about 700 KB minified.
- **No file the script can read.** Step 6 serves media by path, but only for a
  `<video>` or `<img>` to show: the answer carries no
  `Access-Control-Allow-Origin`, there is no `connect-src`, and the type is
  sniffed from a list of media formats. A 3D model must be parsed by the page's
  script, so it must be read.
- **No network,** so a library cannot come from a CDN either.

The other way an agent shows a page, an `.html` path in a message (#171,
`src/host/local-files.ts`), may load from the network, so a CDN works there. But
it cannot read the model next to it: the page has an opaque origin and the route
sends no CORS header (`LOCAL_FILE_CSP` in `src/web/server.ts` says why it never
will), and ES modules need CORS too.

What an agent can do today is a workaround: a `.html` page in `/tmp` that
imports three.js from a CDN and loads the model as base64 inside a classic
`<script src="model.js">`. It works on a desktop with network, is unpinned,
breaks offline, never in a panel, and needs to be invented again by each agent.

## The design in one paragraph

Three layers, each on the one below, none of them about printing. **A panel's
page may load files from where its session works**, scripts and data alike, read
by its script, through the same per-panel capability and roots media already
uses (the general mechanism). **helm serves a small set of pinned, vendored
libraries** at `/vendor/`, starting with three.js and its loaders, so the common
case copies nothing and works offline (the library layer). **A ready-made part,
`<helm-model src="part.stl">`**, beside `<helm-media>`, draws an interactive
model in one line, many to a page, with touch orbit and a value that can be sent
("this view", "this point"); and a model path in a message draws a card that
opens it (the declarative layer). helm learns no project nouns: a 3D model
becomes a kind of media, like video did in step 6.

## Layer 1: a page reads files where its session works

A new route beside `/panel-media/`:

```
/panel-files/<panel>/<capability>/<path from the panel's root>
```

- **Same capability, same scope.** The capability minted when the page is served
  (step 6) is reused, unchanged: a MAC over the panel's id and its end, good
  only while the panel is on show. A file is served if, with links resolved, it
  is inside the panel session's working directory or repository (`placeInRoots`
  in `src/host/panel-media.ts`, the one checker media and `html_path` already
  share). Every refusal is the same `404`.
- **The page asks by `helm.file(path)`,** as it asks for media by
  `helm.media(path)`: it returns this route's address for a path taken from the
  panel's root (the directory of its `html_path` when it has one, step 11, else
  the working directory). The page's own address is `/panel/…`, and its policy
  has `base-uri 'none'`, so a bare relative URL in the page does not reach
  files; `helm.file` does.
- **The path is in the address,** not a `?path=`, so references _inside_ served
  files resolve on their own: a `.gltf` naming its `.bin`, a module importing
  `./util.js`.
- **Readable.** The answer carries `Access-Control-Allow-Origin: null` (the
  frame's origin is opaque, so it asks as `null`) and `nosniff`. The policy
  gains this route's prefix, and only it, on `connect-src`, `script-src` and
  `style-src`. So `fetch`, `import` and `<link rel=stylesheet>` reach this
  route, and nothing else.
- **What is served: web and data types by name.** `js`, `mjs`, `css`, `json`,
  `csv`, `txt`, and the model formats `stl`, `obj`, `mtl`, `ply`, `glb`, `gltf`,
  `bin`, `3mf`, `gcode`, `pcd`. Where a format has a mark (`glTF` for GLB, a ZIP
  header for 3MF) it is checked. **No path segment may start with a dot**, as
  `local-files.ts` already rules: no `.env`, `.git`, `.ssh`, `~/.claude`,
  `~/.codex`. That keeps credential and token files out even for a session whose
  working directory is the home directory.
- **Large files.** Streamed, no size limit, as media; `Range` is honoured.
  `cache-control: private, no-cache`, so a file rewritten under the same name is
  read again.

**Why this widens nothing that matters.** The page's script is already the
agent's, and step 11 already lets anything that can write the session's files
change what a panel shows. A script read from a file is the same authority as an
inline one. What is new is that the page can read bytes, not only show them. It
can still send them nowhere: `connect-src` names only this route, which writes
nothing and passes nothing on, and the one effect a page has is an offer the
user sees in helm's own drawing and chooses to send, to the agent, which can
read those files anyway. The type list and the dot rule bound what a hostile
page could even put in front of the user.

**What the general layer buys on its own:** any viewer an agent brings. An agent
that copies a charting library or a map renderer into its project and writes a
page that imports it now just works in a panel, offline, with its data read by
path. helm need not know the library exists.

## Layer 2: vendored libraries at `/vendor/`

Copying three.js into every project is the wrong common case: a megabyte per
project, a download (and a network) per agent, an unpinned version, and nothing
a ready-made part can rely on. So helm carries a short list itself.

- **In the repository,** under `vendor/<name>@<version>/`, with the library's
  licence and a `vendor/manifest.json` of each file's SHA-256. Added or bumped
  only by a pull request, by a script a developer runs
  (`scripts/vendor.ts <name> <version>`), never by helm at run time and never by
  an agent. First entry: three.js (`three.core.min.js`, `three.module.min.js`)
  with the addons a viewer needs: `OrbitControls`, `STLLoader`, `OBJLoader`,
  `MTLLoader`, `PLYLoader`, `GLTFLoader`, `3MFLoader` (with `fflate`, which it
  imports), `GCodeLoader`, `PCDLoader`. About 1.2 MB in all.
- **Served** at `/vendor/<name>@<version>/<file>`, behind `authorize()` like
  every route, `cache-control: public, max-age=31536000, immutable` (the path
  names the version), and `Access-Control-Allow-Origin: *`, which ES modules
  from an opaque origin need. That header is safe here and only here: these
  files are public open-source code, the same bytes for everyone, holding
  nothing of the user's. (`LOCAL_FILE_CSP`'s warning against the header is about
  the user's files, and stands.)
- **An import map, given by helm.** The bridge, which comes first in every
  panel's page, writes `<script type="importmap">` mapping `three` and
  `three/addons/` to the pinned files. A page writes
  `import * as THREE from "three"` and never names a version. The policy gains
  `script-src <host>/vendor/`.
  - One import map per document is what Safari allows, so a page cannot add its
    own; it imports its own modules by relative path (layer 1), which needs no
    map.
  - A page that must not move when helm bumps three imports the versioned path
    itself. Versioned directories stay when a newer one is added, so such a page
    keeps working; the bare alias moves rarely, in a PR that says so.
- **Also for message pages.** A `.html` page in a message (#171) can import
  `http(s)://<helm>/vendor/three@…/…` by absolute address, which is better than
  a CDN: pinned, and offline.
- **On the page lane.** `vendor/` is static and loaded by no server module, so
  it joins `pageOnly()` in `src/web/assets.ts`, and the route serves it from the
  page lane's copy, as it serves `app.js`. A new library, a bump, or (below) a
  change to the model part reaches the user with no restart.

What earns a place on the list: a library that several kinds of work would use,
that runs in a sandbox with no network, and that a ready-made part may build on.
three.js is the first. Later candidates, each its own PR when a use appears: a
charting library for large series, a map renderer that draws local vector tiles.
Anything else, an agent brings by layer 1.

## Layer 3: `<helm-model>`, and models in messages

### The part

```html
<helm-model name="view" src="out/screw_v3.stl" up="z"></helm-model>
<textarea name="note" placeholder="What is wrong here?"></textarea>
<helm-send label="Send comment"></helm-send>
```

offers
`{"view": {"camera": {...}, "pick": {"point": [3.1, 0, 12.4]}},
"note": "thread too shallow here"}`:
a comment at a point on the model, as `<helm-media>`'s `{t}` is a comment at a
timecode, with nothing new on helm's side of the frame.

- **Formats** by the name's ending, or `kind`: `stl`, `obj` (with its `mtl`),
  `ply`, `glb`/`gltf`, `3mf`, `gcode`, `pcd`. Loaded through layer 1, drawn with
  the vendored three.js.
- **Attributes:** `src`; `up` (`y` or `z`: printers and CAD are Z-up); `color`;
  `wireframe`; `grid` (a bed or floor, with a size); `units` (shown on a
  measure); for G-code, `layers="0-42"` and a slider to scrub them. Colours
  default to helm's theme variables, which every page is already sent.
- **Value:** `{camera: {position, target}, pick?: {point, normal}}`, kept across
  a reload as every named part's is, so a reloaded model keeps its view. A tap
  (or click) on the surface sets `pick` and drops a marker.
- **Live.** The agent pushes with `update_panel` data and the page sets
  `el.src = data.model` or `el.setAttribute("layers", ...)`. The camera is kept
  when the source changes, so revisions compare in place. `el.reload()` reads
  the same path again. Nothing watches the file: helm watches no file (step 11),
  and a printer's progress is the agent pushing the layer it is on.
- **In choices.** An option of `<helm-choices>` takes `model`, as it takes
  `media`: "which of these three variants?" in one element.
- **Lazy.** The kit carries only a small stub. The first `<helm-model>` on a
  page `import()`s the part from `/vendor/helm/model.js`, which imports three. A
  page without one loads nothing new.

### Many models on one page

A browser keeps a few live WebGL contexts per page (Chrome sixteen, iOS fewer)
and silently drops the oldest beyond that. So `<helm-model>` never makes a
context of its own: all the models on a page share one renderer, which draws
each view in turn and copies it into that element's own 2D canvas. A grid of
twenty parts is twenty canvases and one context. Combined with:

- **Drawing on demand,** never in a loop: on load, resize, a camera move, or a
  change of attribute. A page of still models costs nothing while it sits.
- **Only what is seen:** an `IntersectionObserver` skips models scrolled out of
  view, and a frame hidden by helm draws nothing.

A gallery needs no element of its own: CSS grid and several `<helm-model>`.

### The phone

The user often steers from a phone about 382 px wide, by touch.

- **Orbit, pinch to zoom, two fingers to pan,** from three's `OrbitControls`.
- **A page must still scroll.** In a page that scrolls, a model takes no drag
  until it is tapped once (an outline shows it is live); a tap elsewhere lets
  go. A page that is one model, or helm's Full screen or the phone's sheet
  (steps 3 and 7), takes touch at once.
- **Cheap to draw:** pixel ratio at most 2, no shadows by default, a model
  centred and fitted to the view as it loads.
- **Large files** are parsed on the main thread at first. If a phone stalls on a
  big STL, parsing moves to a worker, which needs `worker-src blob:` on the
  policy (a later step).

### A model in a message

A message naming a model, as `![screw v3](/abs/out/screw_v3.stl)`, draws a card
in the transcript: the name, the size, and **View in 3D**, which opens a viewer
beside the session, in the side panel or the phone's sheet, as an `.html` path
does. No WebGL runs in the transcript itself: a long chat with twenty models
would hit the context limit and drain a phone. The viewer is a page of helm's
own, one `<helm-model>` in the same sandbox and policy as a panel, the file read
under the same roots as a message's images. The card is page code
(`src/client`); the viewer needs the route that gives it a capability.

## What it looks like for the AnkerMake session

- After slicing: `open_panel` with three `<helm-model>`s in a grid, or one
  `<helm-choices>` with `model` options, "which screw?", answered by helm's
  Send.
- During a print: a panel of the G-code with `layers="0-N"`, the agent pushing
  the current layer as data each time it checks; the camera frame beside it by
  `helm.media`, as today.
- After a failure: "tap where it went wrong", which comes back as a point on the
  model.

None of that is printer code in helm.

## Security, in one place

| Concern                       | Answer                                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Reach into helm's origin      | Unchanged: `sandbox allow-scripts`, opaque origin, no `allow-same-origin`, no top navigation.                                                 |
| Send data out                 | `connect-src` names only `/panel-files/<this panel>/`; `script-src` adds only that and `/vendor/`. Neither route writes or forwards anything. |
| Read the user's secrets       | Only the panel session's own roots, only listed types, no dot-segments (`.env`, `.ssh`, `~/.claude`). The agent could read all of it already. |
| Probe the disk                | One `404` for every refusal; a path outside the roots as written is refused before the disk is touched (as step 6).                           |
| Hostile library               | Vendored files are pinned and hashed in the repo, changed only by a reviewed PR. Agents cannot add to `/vendor/`.                             |
| `Access-Control-Allow-Origin` | `*` only on `/vendor/` (public code). `null` on `/panel-files/`, behind the capability. Never on `/local-files/` or `/panel-media/`.          |
| Credential rule (CLAUDE.md)   | No profile or credential file is reachable: dot-segments are refused everywhere on this route.                                                |

## Alternatives rejected

- **Agents bring their own library only** (layer 1 without layer 2). It works,
  and stays supported, but makes every agent download, pin and copy a megabyte,
  and leaves nothing for a ready-made part to stand on.
- **Let panels reach a CDN.** Breaks the panel's no-network rule, tells a third
  party what the user opens, and fails offline.
- **Raise the page limit and inline the library.** 700 KB on every page and
  every `update_panel`, stored in the `panels` table and the log each time.
- **A native viewer in helm's own page** (a Lit element, outside the sandbox).
  It would parse untrusted files in helm's origin, compete with the app for
  WebGL contexts, and be a one-off: it does nothing for charts or maps.
- **Google's `<model-viewer>`.** glTF only: no STL, 3MF or G-code, which are the
  first use; and a second copy of three inside it.
- **Server-side rendering** to images or a turntable video. Not interactive,
  needs a GPU path on the Mac; maybe later, as a poster for the message card.
- **CORS on `/local-files/`** so message pages could read their models. Every
  site the user visits could then read those files. Message pages get models
  through the viewer instead.

## Why this will not be regretted

- **It extends what exists, three times, and invents one route.** The
  capability, the roots checker, the sandbox, the bridge, the kit's value and
  save envelope, helm's one Send: all reused. The new route is the media route
  made readable for typed data.
- **The general layer is general.** Layer 1 is what makes a chart or a map
  possible, with no change to helm. Layers 2 and 3 are conveniences that can be
  wrong without costing layer 1 anything.
- **No project nouns.** A model is media; a layer number is data the agent
  pushes. helm does not learn printers.
- **Upgrades are cheap and safe:** versioned vendor paths, a manifest of hashes,
  the page lane for everything under `vendor/`.

## Build plan

The first slice cannot be page-only: today's policy forbids any script by
address and any read of a file, so one server change is the floor. After it,
almost everything rides the page lane.

1. **`/vendor/` and three.js** (server, small). The route, on the page lane;
   `vendor/three@<pinned>/` with addons, licence and manifest;
   `scripts/vendor.ts`; the bridge's import map; `script-src` gains `/vendor/`.
   Checked by a headless-Chrome script, as `scripts/panel-media-check.ts`: a
   panel imports `three` and draws a cube, at 390 and 1200 wide.
2. **`/panel-files/`** (server). The readable route under the existing
   capability, the type list, the dot rule, `connect-src`/`script-src`/
   `style-src`. Tests as `test/panel_media_test.ts` (scope, types, dot-segments,
   capability, closed panel, CORS header) and a check that a page fetches an STL
   and cannot fetch outside. From here an agent can hand-write any viewer.
3. **`<helm-model>`** (page lane: `vendor/helm/model.js`, plus the kit's stub).
   STL, OBJ, PLY, GLB, 3MF; the shared renderer; on-demand drawing; touch and
   tap-to-activate; the value; `model` on `<helm-choices>`; the tool
   descriptions' one line (`src/host/bus.ts`, server, folded into this step's
   PR).
4. **G-code:** `kind="gcode"`, the layer range and slider, live layer by data.
5. **Models in messages:** the transcript card and the viewer beside the
   session.

Later, when a use appears: parsing in a worker (`worker-src blob:`), WebAssembly
(`'wasm-unsafe-eval'`), a poster for the card, a second vendored library.
