# Rich views: interactive 3D and other heavy viewers in a panel

Status: all five slices built (see [Slice 1, as built](#slice-1-as-built),
[Slices 2 and 3, as built](#slices-2-and-3-as-built),
[Slice 4, as built](#slice-4-as-built) and
[Slice 5, as built](#slice-5-as-built)). What follows them is the design they
were built from.

## Slice 5, as built

A model an agent's message names opens in 3D beside the session, with no panel.

- **Where.** An absolute path to a model (`stl`, `obj`, `ply`, `pcd`, `glb`,
  `gltf`, `3mf`, `gcode`, `gco`) in a message gets a small cube button, View 3D:
  in a code span, a link's address (the link then opens the viewer in a tab),
  running text, or a markdown image (`![screw v3](/abs/out/screw_v3.stl)`),
  which becomes a link. `src/host/model-paths.ts` finds them;
  `src/client/markdown.ts` adds the button beside an HTML path's Open and Panel,
  and it opens the side panel as Panel does. No WebGL runs in the transcript. A
  plain button stands in for the design's card, which would have needed the
  file's size from the server.
- **The viewer.** `/model-view/<session>?path=` is a page of helm's own: the
  panel's bridge, kit and import map, one `<helm-model fill>` that takes the
  frame's height (Z up for STL, 3MF and G-code), under a panel's policy, and
  served only to helm's own page (`sec-fetch-site`), as a panel is.
- **What it reads.** `/model-files/<session>/<cap>/a/<path>`. The capability is
  a MAC over the session and the model's directory, made with the key panels'
  media use, for a day (`src/web/model-view.ts`). It reads that directory and
  below it, models and textures only, inside the session's directories, so a
  glTF's `.bin`, an OBJ's materials and textures load too. One answer, `404`,
  for every refusal.
- **Also.** A model fitted to a tall, narrow frame is fitted by its narrower
  angle of view, so it is not cropped.
- **Checked.** `test/model_view_test.ts` (the paths found, the capability, the
  routes: only helm's page, the directory, models only, inside the session's
  directories, not another session's); `scripts/panel-model-check.ts` gained a
  message naming two models: each gets View 3D, which opens the viewer, and the
  model draws filling its frame.

## Slice 4, as built

A page brings its own viewer: a charting library, a map renderer, code of the
agent's own, with its data, offline, and helm need not know the library.

- **What is read.** Beside models and textures, `/panel-files/` serves `js`,
  `mjs`, `css`, `json`, `geojson`, `csv`, `tsv`, `txt`, and `woff`/`woff2` (by
  their marks): from declared files and directories only, as every kind. Never
  `html` or `svg`, which could run as a page of their own.
- **How a page loads them.** The page's own address is `/panel/…`, so it asks by
  `helm.file`: `await import(helm.file("viewer/chart.mjs"))` (whose own relative
  imports then resolve under the same route), a `<link
  rel="stylesheet">` to
  `helm.file("viewer/chart.css")`, `fetch(helm.file("viewer/data.csv"))`. A
  static `import` of the agent's own module cannot be written: its address holds
  the capability, known only when the page runs, and a page may not add an
  import map of its own.
- **The policy** of a page given files gains its own route on `style-src` and
  `font-src` too. `script-src` and `connect-src` had it since slice 1.
- **Not here:** `html_path`'s directory is not declared by itself, so a live
  site (step 11) declares what its pages load; WebAssembly
  (`'wasm-unsafe-eval'`) and workers (`worker-src`) are still left out.
- **Checked.** `test/panel_files_test.ts` (the kinds, the policy);
  `scripts/panel-model-check.ts` gained a page that imports its agent's module,
  which imports a sibling, loads its stylesheet and draws bars from its CSV, and
  cannot import a module that was not declared.

## Slices 2 and 3, as built

Every model format, choosing between models, galleries, and G-code.

- **Formats.** `<helm-model>` draws STL, OBJ (with the MTL its `mtllib` names,
  and that MTL's textures), PLY and PCD (as points when there are no faces,
  coloured if the file is), GLB and glTF (its `.bin` and textures read beside
  it), 3MF, and G-code. Each loader is imported only when a model of its format
  is on the page. `kind` names the format when the name does not. Vendored,
  pinned and hashed as in slice 1: `OBJLoader`, `MTLLoader`, `PLYLoader`,
  `PCDLoader`, `GLTFLoader`, `3MFLoader`, with `BufferGeometryUtils`,
  `SkeletonUtils` and `fflate`, which they import.
- **Textures** are readable beside a declared model: `png`, `jpg`, `jpeg` and
  `webp` by their marks join the kinds of `/panel-files/`, and a page given
  files may show images from its own route (`img-src`).
- **G-code** (`vendor/helm-model@1/formats.js`, plain functions tested in
  `test/helm_model_formats_test.ts`): the extruding moves as line segments in
  file order, a layer at each new height extruded at; absolute and relative
  moves and extrusion (`G90`/`G91`, `M82`/`M83`), `G92`, arcs as chords, travel
  left out; up is Z unless `up` says otherwise. Layers below the top are drawn
  muted, the top one in helm's colour, both as draw ranges over one buffer, so
  moving through a large file copies nothing. `layers="0-42"` (or `"7"`) sets
  what is drawn; a slider under the model moves the top layer and says "Layer N
  of M · Z"; the value carries `layers`. The agent pushes the layer a print is
  on with `update_panel` data and the page sets the attribute. three's own
  `GCodeLoader` is not used: it has no layers to scrub.
- **`model` on `<helm-choices>`**, as `media`: the option's model, unnamed (its
  view is not part of the answer), above its card; `up` on the option or on the
  choices.
- **Many on a page.** A model makes its WebGL context only once it is in view,
  and the models on a page keep at most eight (`LIVE_MAX`). Past that, the one
  out of view longest, else the oldest, gives its up, leaving a still of its
  last view in its place, and takes one back when it is next drawn or tapped.
  The shared renderer of the design was not needed: ten models in view stay
  within eight contexts, and the stills cover the rest. In a narrow tile the
  hint is "Tap".
- **Checked.** `scripts/panel-model-check.ts` gained a page of ten models in one
  panel: OBJ and 3MF as choices, a coloured PLY cloud, GLB, G-code and STL, all
  loading; at most eight canvases; a model without one takes one back when
  tapped; G-code layers set by attribute and by the slider, into the value; a
  model option picked.

## Slice 1, as built

One STL model, declared by the agent, drawn in a panel, on a phone and a
desktop. Where this differs from the design below, this is what is true.

- **`files` on `show_panel`, `open_panel` and `update_panel`** (a list of paths;
  a new `strings` tool parameter type, given to Claude, Codex and ACP agents
  alike). `declarePanelFiles` (`src/host/panel-files.ts`) checks each entry as
  written and resolved, refuses dot-segments, and keeps them whole: on the
  `panels` row (`files`), in the held act's input for `show_panel`, and in
  `helm.panel.opened`/`updated`. `update_panel` with `files` replaces the list
  and loads the page again, since what it may read is in its policy.
- **`/panel-files/<panel>/<capability>/r/<path>`** (or `/a/<whole path>`), under
  step 6's capability, read by `openPanelFile`: only under a declared entry,
  only model formats (`stl`, `obj`, `mtl`, `ply`, `glb`, `gltf`, `bin`, `3mf`,
  `gcode`, `pcd`; GLB, PLY and 3MF by their marks too), streamed with `Range`,
  `Access-Control-Allow-Origin: null`, `no-store`. A refusal is a `404` without
  the CORS header, so the page cannot even tell it was refused rather than
  unreachable. Scripts, styles and data from declared directories (slice 4) are
  not served yet.
- **A page's policy** gains `script-src` for `/vendor/` (when helm carries
  libraries) and, only for a page given files, `script-src` and `connect-src`
  for its own `/panel-files/<panel>/`. A page with nothing declared still has no
  `connect-src` at all.
- **`/vendor/`** (`src/web/vendor.ts`): `vendor/three@0.187.0/` holds the
  published files byte for byte (`three.module.js`, `three.core.js`,
  `OrbitControls`, `STLLoader`, the licence; the npm tarball's integrity was
  checked), `vendor/manifest.json` their SHA-256 and the import map. A file
  whose bytes differ, or one not listed, is not served; a test checks every file
  in `vendor/` is listed and pinned. `vendor/` is read with the page's files
  (`PageAssets`, compared by a digest) and is in `pageOnly()`, so a change under
  it reaches the pages without a restart. Unminified: about 2.2 MB, compressed
  in transit and cached as immutable under its versioned path.
- **The import map** maps `three`, `three/addons/` and `helm/model`, written by
  the bridge ahead of everything else in the page. No `scopes` yet: there is one
  version.
- **`<helm-model name src up color>`** (`src/web/panel-kit.ts` for the element,
  its value and its saved state; `vendor/helm-model@1/model.js` for the drawing,
  imported on first use). STL only; one WebGL context per model, drawn on
  demand; normals worked out from the faces, since many STL files store zeros.
  Value `{camera: {position, target}, pick?: {point, normal}}`, the point in the
  file's own coordinates. In a page that scrolls, or with more than one model, a
  model waits for a tap, shows **Done**, and gives the scroll back. Setting
  `src` loads a new revision in the same view. A file the page cannot read says
  "not shared with this page: name it, or its directory, in files".
- **Checked.** `test/panel_files_test.ts` (kinds, dot-segments, declaring,
  opening under entries and links, the address, the policy, the import map, the
  pinned bytes, a tampered manifest, a page's reads in ranges, widening, a bare
  panel, a closed one, a waiting one). `scripts/panel-model-check.ts` in a
  headless Chrome: a 5 MB STL draws in the sandboxed frame, the page imports
  `three` by name, a tap picks a point that a send carries, the page reads its
  declared file and not an undeclared one, media's bytes or helm; at 390 wide,
  two models in a scrolling page wait for a tap, a tap makes one live with Done,
  and Done gives the scroll back.
- **Not built yet:** a real iPhone over Tailscale (the headless check emulates
  touch).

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
page may read the files its agent declares for it**, data and scripts alike,
through the per-panel capability media already uses (the general mechanism).
**helm serves a small set of pinned, vendored libraries** at `/vendor/`,
starting with three.js and its loaders, so the common case copies nothing and
works offline (the library layer). **A ready-made part,
`<helm-model src="part.stl">`**, beside `<helm-media>`, draws an interactive
model in one line, many to a page, with touch orbit and a value that can be sent
("this view", "this point"); and a model path in a message draws a card that
opens it (the declarative layer). helm learns no project nouns: a 3D model
becomes a kind of media, like video did in step 6.

## Layer 1: a page reads the files declared for it

**The agent declares what the page may read.** `show_panel`, `open_panel` and
`update_panel` take `files`: paths, each a file or a directory, whole or taken
from the session's working directory. Each must be inside the session's roots,
checked as written and with links resolved (`placeInRoots` in
`src/host/panel-media.ts`, the checker media and `html_path` already share), and
no segment of either may start with a dot. The list is kept with the panel (the
`panels` row, and `helm.panel.opened`/`updated` in the log), so the user can see
exactly what a page was given. A panel opened by `html_path` has its root
(step 11) declared as well, so a directory of pages can carry its own scripts
and styles. A refused entry refuses the call, saying why, as step 9 does.

A grant to the whole working tree was the first draft and is the wrong one: it
would let any hostile page script read every eligible file in the session's
checkout and enumerate what exists. A declaration makes the page's reach the
agent's choice, visible in the log, and as narrow as the work.

A new route beside `/panel-media/`:

```
/panel-files/<panel>/<capability>/<path>
```

- **The capability is step 6's,** minted when helm's page is given the panel's
  page, good for a day and only while the panel is on show. It reads only files
  under that panel's declared entries. Every refusal is one `404`, and a path
  not under an entry as written is refused before the disk is touched.
- **The page asks by `helm.file(path)`,** as it asks for media by
  `helm.media(path)`. The page's own address is `/panel/…` and its policy has
  `base-uri 'none'`, so a bare relative URL in the page does not reach files.
  The path is in the route's address, not a `?path=`, so references _inside_
  served files resolve on their own: a `.gltf` naming its `.bin`, a module
  importing `./util.js`.
- **Readable.** `Access-Control-Allow-Origin: null` (the frame's origin is
  opaque, and asks as `null`; any opaque document can, so the capability is the
  boundary, not the header), `nosniff`, `cache-control: no-store`, and no
  redirects ever (a CSP path rule is not checked after one). The policy gains
  this panel's prefix on `connect-src`, `script-src` and `style-src`.
- **Types, by name, with a mark where one exists:** the model formats `stl`,
  `obj`, `mtl`, `ply`, `glb` (`glTF` mark), `gltf`, `bin`, `3mf` (ZIP mark),
  `gcode`, `pcd`; data `json`, `csv`; and, from a declared directory, `js`,
  `mjs`, `css`.
- **Large files.** Streamed, no size limit, as media; `Range` answered `206`
  with the same headers.

**What it widens, honestly.** A declared file is disclosed to the page's code:
the page can read its bytes, not only show them. That is the point, and it is
bounded three ways. _What_: only what the agent declared, which the agent could
read already. _Where to_: the frame cannot send it out. Its own policy has no
`connect-src` beyond helm's routes, which write nothing and pass nothing on; and
if the frame navigates itself away, helm's own page's `frame-src 'self'`
(`src/web/server.ts`) refuses to load anything but helm in it, while the sandbox
refuses popups, forms and top navigation. _To whom_: the one effect a page has
is an offer the user sees in helm's drawing and chooses to send, to the agent. A
script read from a declared file has the same authority as an inline one, which
is already the agent's; step 11 already accepted that whoever writes the
session's files can change what a panel shows.

**What the general layer buys on its own:** any viewer an agent brings. An agent
that copies a charting library or a map renderer into its project, declares its
directory and writes a page that imports it now has it in a panel, offline, with
its data read by path. helm need not know the library exists.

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
  every route, `cache-control: private, max-age=31536000, immutable` (the path
  names the version), a JavaScript type, and
  `Access-Control-Allow-Origin: null`, which ES modules from an opaque origin
  need (panels and #171's message pages are both opaque). The header is safe
  here: the files are public open-source code, the same bytes for everyone,
  holding nothing of the user's; at worst a page that can reach helm learns
  which three.js it carries, as it can already tell helm is there by loading its
  icon. (`LOCAL_FILE_CSP`'s warning against the header is about the user's
  files, and stands.) Only files in the manifest are served.
- **An import map, given by helm.** The bridge, which comes first in every
  panel's page, writes `<script type="importmap">` mapping `three` and
  `three/addons/` to the pinned files. A page writes
  `import * as THREE from "three"` and never names a version. The policy gains
  `script-src <host>/vendor/`.
  - The map is markup before any module, so it is in force when the page's
    modules resolve. Safari before 18.4 takes one map per document, so a page
    cannot add its own; it reaches its own modules by `helm.file`, which needs
    no map.
  - Pinning is by the map's `scopes`, not by a page naming a versioned file: an
    addon imports bare `three`, so each version's directory is scoped to its own
    `three`. The map also names `three@<version>`, so a page that must not move
    when helm bumps three imports that, and its addons follow. Versioned
    directories stay when a newer one is added; the bare alias moves rarely, in
    a PR that says so.
- **Also for message pages.** A `.html` page in a message (#171) can import
  `http(s)://<helm>/vendor/three@…/…` by absolute address, which is better than
  a CDN: pinned, and offline.
- **On the page lane, once plumbed.** Today `pageOnly()` (`src/web/assets.ts`)
  only classifies changes, and `PageAssets` carries the page's script, styles
  and icons. Slice 1 makes `vendor/` part of `PageAssets`, swapped whole with
  them and compared with them, and has the import map and the kit's stub read
  the manifest from there rather than being written in server code. Then a new
  library, a bump, or a change to the model part (`vendor/helm@<n>/model.js`,
  versioned too) reaches the user with no restart. The route, the policy and the
  bridge's place for the map are server code, in slice 1 once.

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
- **Its file is declared.** `src` is read through layer 1, so the agent names it
  (or its directory) in the call's `files`. A path not declared draws "not
  shared with this page" in the element, never a silent blank.
- **Lazy.** The kit carries only a small stub. The first `<helm-model>` on a
  page `import()`s the part from `/vendor/helm@<n>/model.js`, which imports
  three. A page without one loads nothing new.

### Many models on one page

A browser keeps a few live WebGL contexts per page (Chrome sixteen, iOS fewer)
and drops the oldest beyond that. The part is built to stay well under it, in
two steps, the second only when measured to be needed:

- **First, one context per model, drawn on demand,** never in a loop: on load,
  resize, a camera move, a change of attribute. A page of still models costs
  nothing while it sits. An `IntersectionObserver` releases the context of a
  model scrolled well out of view and makes it again when it returns, and the
  part handles `webglcontextlost` by drawing again, so a page of a dozen works.
- **Then, if galleries need it, one shared renderer** that draws each view in
  turn and copies it into that element's 2D canvas: twenty parts, one context.
  The copy has a cost per frame that is measured on a phone before this is
  chosen.

A gallery needs no element of its own: CSS grid and several `<helm-model>`.

### The phone

The user often steers from a phone about 382 px wide, by touch.

- **Orbit, pinch to zoom, two fingers to pan,** from three's `OrbitControls`.
- **A page must still scroll.** `OrbitControls` sets `touch-action: none` on its
  element, which stops a page scrolling under a finger whether or not the camera
  moves. So in a page that scrolls, the controls are not attached until the
  model is tapped: an outline and a small **Done** button show it is live, and
  **Done** (or a tap outside) detaches them and gives the page its scroll back.
  A page that is one model, or helm's Full screen or the phone's sheet (steps 3
  and 7), attaches them at once.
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
own, one `<helm-model>` in the same sandbox and policy as a panel, its one
declared file the path the message named, under the same roots as a message's
images. The card is page code (`src/client`); the viewer needs the route that
gives it a capability.

## What it looks like for the AnkerMake session

- After slicing: `open_panel` with `files: ["out/"]` and three `<helm-model>`s
  in a grid, or one `<helm-choices>` with `model` options, "which screw?",
  answered by helm's Send.
- During a print: a panel of the G-code with `layers="0-N"`, the agent pushing
  the current layer as data each time it checks; the camera frame beside it by
  `helm.media`, as today.
- After a failure: "tap where it went wrong", which comes back as a point on the
  model.

None of that is printer code in helm.

## Security, in one place

| Concern                       | Answer                                                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reach into helm's origin      | Unchanged: `sandbox allow-scripts`, opaque origin, no `allow-same-origin`, popups, forms or top navigation.                                                                               |
| Send data out                 | The frame's `connect-src` names only its own `/panel-files/` prefix; a frame that navigates itself is held to helm by helm's page's `frame-src 'self'`. No helm route writes or forwards. |
| What a page can read          | Only files the agent declared for that panel, inside the session's roots, written and resolved paths both checked, no dot-segment (`.env`, `.ssh`, `~/.claude`). Kept in the log.         |
| Probe the disk                | One `404` for every refusal; a path not under a declared entry as written is refused before the disk is touched.                                                                          |
| Redirects                     | None on either route: a CSP path rule is not checked after a redirect.                                                                                                                    |
| Hostile library               | Vendored files are pinned and hashed in the repo, changed only by a reviewed PR; only manifest files are served. Agents cannot add to `/vendor/`.                                         |
| `Access-Control-Allow-Origin` | `null`, on `/vendor/` (public code) and `/panel-files/` (behind the capability) only. Never on `/local-files/` or `/panel-media/`.                                                        |
| Credential rule (CLAUDE.md)   | No profile or credential file is reachable: declarations and reads refuse dot-segments, as written and resolved.                                                                          |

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

- **It extends what exists and invents one route and one parameter.** The
  capability, the roots checker, the sandbox, the bridge, the kit's value and
  save envelope, helm's one Send: all reused. The new route is the media route
  made readable, for files the agent names; `files` is the one new thing an
  agent learns, and it is the one that keeps the grant narrow.
- **The general layer is general.** Layer 1 is what makes a chart or a map
  possible, with no change to helm. Layers 2 and 3 are conveniences that can be
  wrong without costing layer 1 anything.
- **No project nouns.** A model is media; a layer number is data the agent
  pushes. helm does not learn printers.
- **Upgrades are cheap and safe:** versioned vendor paths, a manifest of hashes,
  the page lane for everything under `vendor/`.

## Build plan

The first slice cannot be page-only: today's policy forbids any script by
address and any read of a file, so one server change is the floor. It is cut to
the first real use, one model on a real phone, not a smoke test; after it,
almost everything rides the page lane.

1. **One declared STL in a panel, on a phone** (server, then page). `files` on
   the panel tools; `/panel-files/` for model types only;
   `/vendor/three@<pinned>/` with `OrbitControls` and `STLLoader`, licence and
   manifest; the import map with scopes; `vendor/` in `PageAssets`; a first
   `<helm-model>` for STL, one context, on demand, tap to attach. Tests as
   `test/panel_media_test.ts` (declared scope, written and resolved paths,
   dot-segments, capability, closed panel, headers, `206`); a headless-Chrome
   check as `scripts/panel-media-check.ts` at 390 and 1200 wide (a model draws,
   the page cannot read an undeclared file); then a real iPhone over Tailscale.
2. **More formats and choosing:** OBJ, PLY, GLB, 3MF (with `fflate`); `model` on
   `<helm-choices>`; the value's `pick`; a gallery, with the shared renderer
   only if slice 1's measurements ask for it. Page lane.
3. **G-code:** `kind="gcode"`, the layer range and slider, live layer by data.
   Page lane.
4. **Pages bring their own code:** `js`, `mjs`, `css`, `json`, `csv` from
   declared directories, and `scripts/vendor.ts` for the next library. Built
   when a viewer that is not 3D asks for it (a chart, a map), not before.
5. **Models in messages:** the transcript card and the viewer beside the
   session.

Later, when a use appears: parsing in a worker (`worker-src blob:`), WebAssembly
(`'wasm-unsafe-eval'`), a poster for the card, a second vendored library.
