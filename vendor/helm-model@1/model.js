// The drawing half of <helm-model> (docs/rich-views.md, layer 3). The kit
// (src/web/panel-kit.ts) defines the element, keeps its value across a
// reload and offers it to helm; it imports this module, through the panel's
// import map, the first time a model is on the page, and calls mount().
//
// Formats: STL, OBJ (with its MTL), PLY and PCD (a point cloud when it has
// no faces), GLB and glTF, 3MF, and G-code, drawn as its toolpath with a
// slider over its layers. A format's loader is imported only when a model
// of that format is on the page.
//
// Drawn on demand only: on load, resize, a camera move or a change of
// attribute, never in a loop. A browser keeps a few WebGL contexts per page
// and drops the oldest beyond that, so a model makes its context only while
// it is in view, and at most LIVE_MAX are kept: past that, the one out of
// view longest gives its up, and makes it again when it is seen.
//
// In a page that scrolls, or with several models, a model takes no drag
// until it is tapped, so the page still scrolls under a finger; Done gives
// it back.

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  Sphere,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { formatOf, layerRange, parseGcode } from "./formats.js";

const css = (name, fallback) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
  fallback;

const round = (n) => Math.round(n * 1000) / 1000;
const triple = (v) => [round(v.x), round(v.y), round(v.z)];

/** The most WebGL contexts the models on one page keep at once. */
export const LIVE_MAX = 8;
/** Models holding a context, the one seen longest ago first. */
const live = [];

/** Whether the page scrolls, or has more than one model, so a model waits. */
function waits() {
  const root = document.scrollingElement || document.documentElement;
  return root.scrollHeight > innerHeight + 4 ||
    document.querySelectorAll("helm-model").length > 1;
}

/** The directory of a path, with its "/", for the files a model names. */
const directory = (src) => src.includes("/") ? src.replace(/[^/]*$/, "") : "";

/** Reads a declared file of the session's, or throws "not shared". */
async function read(path, as) {
  const response = await fetch(helm.file(path)).catch(() => null);
  if (!response || !response.ok) throw new Error("not shared");
  return as === "text" ? await response.text() : await response.arrayBuffer();
}

/**
 * The file as something to draw, in its own coordinates: `{object, kind}`,
 * kind "mesh" (picked on), "points", "scene" (its own materials) or
 * "gcode" (with its layers).
 */
async function loadFormat(format, src, material) {
  if (format === "stl") {
    const { STLLoader } = await import("three/addons/loaders/STLLoader.js");
    const geometry = new STLLoader().parse(await read(src));
    // Many STL files store zero normals: work them out from the faces.
    geometry.computeVertexNormals();
    return { object: new Mesh(geometry, material), kind: "mesh" };
  }
  if (format === "ply") {
    const { PLYLoader } = await import("three/addons/loaders/PLYLoader.js");
    const geometry = new PLYLoader().parse(await read(src));
    const colored = !!geometry.getAttribute("color");
    if (!geometry.index) return points(geometry, colored);
    geometry.computeVertexNormals();
    return {
      object: new Mesh(
        geometry,
        colored
          ? new MeshStandardMaterial({ vertexColors: true, roughness: 0.7 })
          : material,
      ),
      kind: "mesh",
    };
  }
  if (format === "pcd") {
    const { PCDLoader } = await import("three/addons/loaders/PCDLoader.js");
    const cloud = new PCDLoader().parse(await read(src));
    return points(cloud.geometry, !!cloud.geometry.getAttribute("color"));
  }
  if (format === "obj") {
    const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
    const text = await read(src, "text");
    const loader = new OBJLoader();
    const library = /^\s*mtllib\s+(.+?)\s*$/m.exec(text);
    let ownMaterials = false;
    if (library) {
      try {
        const { MTLLoader } = await import(
          "three/addons/loaders/MTLLoader.js"
        );
        const mtl = new MTLLoader();
        mtl.setResourcePath(helm.file(directory(src) || ".") + "/");
        const materials = mtl.parse(
          await read(directory(src) + library[1], "text"),
          "",
        );
        materials.preload();
        loader.setMaterials(materials);
        ownMaterials = true;
      } catch {
        // Drawn in helm's colour instead.
      }
    }
    const object = loader.parse(text);
    if (!ownMaterials) {
      object.traverse((child) => {
        if (child.isMesh) child.material = material;
      });
    }
    return { object, kind: "scene" };
  }
  if (format === "glb" || format === "gltf") {
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const data = format === "glb" ? await read(src) : await read(src, "text");
    const gltf = await new GLTFLoader().parseAsync(
      data,
      helm.file(directory(src) || ".") + "/",
    );
    return { object: gltf.scene, kind: "scene" };
  }
  if (format === "3mf") {
    const { ThreeMFLoader } = await import(
      "three/addons/loaders/3MFLoader.js"
    );
    const object = new ThreeMFLoader().parse(await read(src));
    // A 3MF without colours of its own is drawn in helm's.
    object.traverse((child) => {
      if (child.isMesh && !child.material?.vertexColors) {
        const own = child.material && child.material.color &&
          child.material.color.getHex() !== 0xffffff;
        if (!own) child.material = material;
      }
    });
    return { object, kind: "scene" };
  }
  if (format === "gcode") {
    const path = parseGcode(await read(src, "text"));
    if (path.vertices === 0) throw new Error("no toolpath");
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(path.positions, 3));
    const below = new LineSegments(
      geometry,
      new LineBasicMaterial({
        color: css("--muted", "#888"),
        transparent: true,
        opacity: 0.55,
      }),
    );
    // Its own draw range over the same points: nothing is copied.
    const topGeometry = new BufferGeometry();
    topGeometry.setAttribute("position", geometry.getAttribute("position"));
    const top = new LineSegments(
      topGeometry,
      new LineBasicMaterial({ color: material.color }),
    );
    const object = new Group();
    object.add(below, top);
    return { object, kind: "gcode", gcode: { path, below, top } };
  }
  throw new Error("unknown format");
}

function points(geometry, colored) {
  geometry.computeBoundingSphere();
  return {
    object: new Points(
      geometry,
      // A few pixels each, however far the camera is.
      new PointsMaterial({
        size: 2.5,
        sizeAttenuation: false,
        vertexColors: colored,
        color: colored ? 0xffffff : css("--accent", "#4a8"),
      }),
    ),
    kind: "points",
  };
}

/** Turns `turn` so `up` ("y" or "z"; G-code is Z-up) is the view's up. */
function orientTurn(turn, up, kind) {
  const axis = (up || (kind === "gcode" ? "z" : "y")).toLowerCase();
  turn.rotation.set(axis === "z" ? -Math.PI / 2 : 0, 0, 0);
}

/** The camera distance at which a sphere of `radius` fills the frame. */
function fitDistance(camera, radius) {
  // The narrower of the two angles of view: a tall frame is narrow.
  const half = Math.atan(
    Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect || 1),
  );
  return radius / Math.sin(half) * 1.15;
}

// Stills, for thumbnails (<helm-rank>): drawn one at a time on one context
// of their own, counted among the LIVE_MAX, and given up once none is
// asked for a moment, so a list of twenty models costs one context, briefly.
const stills = new Map();
let stillQueue = Promise.resolve();
let still = null;
let stillIdle = 0;
const stillSelf = {
  release() {
    if (!still) return;
    still.renderer.dispose();
    still.renderer.forceContextLoss();
    still = null;
    const at = live.indexOf(stillSelf);
    if (at >= 0) live.splice(at, 1);
  },
  seen: () => false,
};

/**
 * A still of a model, as an image's address (a data: URL), `width` by
 * `height` CSS pixels, from the usual angle. The same model asked again is
 * the same promise. Rejects with "not shared" for a file the page cannot
 * read, or a reason.
 */
export function snapshot(src, options = {}) {
  const width = Math.max(16, Math.min(1024, Math.round(options.width || 112)));
  const height = Math.max(
    16,
    Math.min(1024, Math.round(options.height || width)),
  );
  const key = JSON.stringify([
    src,
    options.kind || "",
    options.up || "",
    options.color || "",
    width,
    height,
  ]);
  if (!stills.has(key)) {
    const made = stillQueue.then(() =>
      drawStill(String(src || ""), options, width, height)
    );
    stillQueue = made.catch(() => {});
    stills.set(key, made);
  }
  return stills.get(key);
}

async function drawStill(src, options, width, height) {
  clearTimeout(stillIdle);
  try {
    return await drawStillNow(src, options, width, height);
  } finally {
    clearTimeout(stillIdle);
    stillIdle = setTimeout(() => stillSelf.release(), 1500);
  }
}

async function drawStillNow(src, options, width, height) {
  const format = formatOf(src, options.kind);
  if (!format) throw new Error("not a format helm draws");
  const material = new MeshStandardMaterial({
    color: new Color(options.color || css("--accent", "#4a8")),
    metalness: 0.1,
    roughness: 0.6,
  });
  const loaded = await loadFormat(format, src, material);
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, width / height, 0.01, 1e6);
  scene.add(new HemisphereLight(0xffffff, 0x444444, 1.6));
  const headlight = new DirectionalLight(0xffffff, 1.4);
  headlight.position.set(1, 2, 3);
  camera.add(headlight);
  scene.add(camera);
  const turn = new Group();
  scene.add(turn);
  const box = new Box3().setFromObject(loaded.object);
  loaded.object.position.copy(box.getCenter(new Vector3())).negate();
  turn.add(loaded.object);
  orientTurn(turn, options.up, loaded.kind);
  turn.updateMatrixWorld(true);
  const sphere = new Box3().setFromObject(turn).getBoundingSphere(new Sphere());
  const radius = sphere.radius || 1;
  camera.near = radius / 100;
  camera.far = radius * 100;
  camera.position.copy(sphere.center).add(
    new Vector3(1, 0.8, 1.2).normalize().multiplyScalar(
      fitDistance(camera, radius),
    ),
  );
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  if (!still) {
    while (live.length >= LIVE_MAX) {
      const victim = live.find((other) => !other.seen()) ?? live[0];
      victim.release();
    }
    const canvas = document.createElement("canvas");
    let renderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      throw new Error("this browser cannot draw 3D here");
    }
    still = { canvas, renderer };
    live.push(stillSelf);
  }
  still.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  still.renderer.setSize(width, height, false);
  still.renderer.render(scene, camera);
  const url = still.canvas.toDataURL("image/png");
  scene.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    const materials = Array.isArray(child.material)
      ? child.material
      : child.material
      ? [child.material]
      : [];
    for (const each of materials) each.dispose();
  });
  return url;
}

/**
 * Draws a model into `element`. `save(value)` is called when the user moves
 * the camera, picks a point or moves the layers; `initial` is the value kept
 * from before. Returns what the element calls on a change.
 */
export function mount(element, { save, initial }) {
  element.textContent = "";
  const stage = document.createElement("div");
  stage.className = "hk-model-stage";
  const note = document.createElement("div");
  note.className = "hk-model-note";
  const done = document.createElement("button");
  done.type = "button";
  done.className = "hk-small hk-model-done";
  done.textContent = "Done";
  done.hidden = true;
  const layers = document.createElement("div");
  layers.className = "hk-model-layers";
  layers.hidden = true;
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.step = "1";
  slider.setAttribute("aria-label", "Layers shown");
  const layerText = document.createElement("span");
  layers.append(slider, layerText);
  stage.append(note, done);
  element.append(stage, layers);

  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 4 / 3, 0.01, 1e6);
  scene.add(new HemisphereLight(0xffffff, 0x444444, 1.6));
  // A light that follows the camera, so the side looked at is lit.
  const headlight = new DirectionalLight(0xffffff, 1.4);
  headlight.position.set(1, 2, 3);
  camera.add(headlight);
  scene.add(camera);
  // up="z" (printers, CAD, G-code) turns the model so its Z is the view's up.
  const turn = new Group();
  scene.add(turn);
  const material = new MeshStandardMaterial({
    color: new Color(element.getAttribute("color") || css("--accent", "#4a8")),
    metalness: 0.1,
    roughness: 0.6,
  });
  let loaded = null;
  let marker = null;
  let state = initial && typeof initial === "object" ? initial : null;
  let fitted = false;

  // The context: made while in view, given up when another needs it.
  let canvas = null;
  let renderer = null;
  let seen = false;
  const self = {};
  const release = () => {
    if (!renderer) return;
    if (active) activate(false);
    // A still of the last view stands in for it until it is drawn again.
    try {
      renderer.render(scene, camera);
      stage.style.backgroundImage = `url(${canvas.toDataURL()})`;
    } catch {
      // Left blank.
    }
    renderer.dispose();
    renderer.forceContextLoss();
    renderer = null;
    canvas.remove();
    canvas = null;
    const at = live.indexOf(self);
    if (at >= 0) live.splice(at, 1);
  };
  self.release = release;
  self.seen = () => seen;
  const ensure = () => {
    if (renderer) {
      live.splice(live.indexOf(self), 1);
      live.push(self);
      return true;
    }
    while (live.length >= LIVE_MAX) {
      const victim = live.find((other) => !other.seen()) ?? live[0];
      victim.release();
    }
    canvas = document.createElement("canvas");
    canvas.className = "hk-model-canvas";
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      note.textContent = "This browser cannot draw 3D here.";
      canvas = null;
      return false;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    stage.prepend(canvas);
    stage.style.backgroundImage = "";
    canvas.addEventListener(
      "webglcontextlost",
      (event) => event.preventDefault(),
    );
    canvas.addEventListener("webglcontextrestored", draw);
    live.push(self);
    sizeTo();
    if (loaded && !waits()) activate(true);
    return true;
  };

  let drawing = false;
  const draw = () => {
    if (drawing || !seen) return;
    drawing = true;
    requestAnimationFrame(() => {
      drawing = false;
      if (!seen || !ensure()) return;
      renderer.render(scene, camera);
    });
  };

  const controls = new OrbitControls(camera, null);
  controls.addEventListener("change", draw);
  controls.addEventListener("end", () => {
    state = { ...(state || {}), camera: cameraValue() };
    save(state);
  });
  let active = false;
  const activate = (on) => {
    if (on === active || (on && !canvas)) return;
    active = on;
    if (on) controls.connect(canvas);
    else {
      controls.disconnect();
      if (canvas) canvas.style.touchAction = "";
    }
    done.hidden = !on || !waits();
    element.classList.toggle("hk-model-live", on && waits());
    hint();
  };
  const hint = () => {
    if (!loaded) return;
    note.textContent = active
      ? ""
      : element.clientWidth < 240
      ? "Tap"
      : "Tap to turn and zoom";
  };
  done.addEventListener("click", () => activate(false));
  // A tap outside a waiting model lets it go.
  document.addEventListener("pointerdown", (event) => {
    if (active && waits() && !element.contains(event.target)) activate(false);
  });

  const cameraValue = () => ({
    position: triple(camera.position),
    target: triple(controls.target),
  });

  const applyCamera = (value) => {
    const p = value && value.position;
    const t = value && value.target;
    if (!Array.isArray(p) || !Array.isArray(t)) return false;
    camera.position.set(+p[0] || 0, +p[1] || 0, +p[2] || 0);
    controls.target.set(+t[0] || 0, +t[1] || 0, +t[2] || 0);
    controls.update();
    return true;
  };

  const fit = () => {
    const sphere = new Box3().setFromObject(turn).getBoundingSphere(
      new Sphere(),
    );
    const radius = sphere.radius || 1;
    // The narrower of the two angles of view: a tall frame is narrow.
    const half = Math.atan(
      Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect || 1),
    );
    const distance = radius / Math.sin(half) * 1.15;
    camera.near = radius / 100;
    camera.far = radius * 100;
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).add(
      new Vector3(1, 0.8, 1.2).normalize().multiplyScalar(distance),
    );
    controls.update();
  };

  const placeMarker = (pick) => {
    if (marker) {
      marker.removeFromParent();
      marker = null;
    }
    if (!loaded || loaded.kind === "gcode" || !pick) return;
    if (!Array.isArray(pick.point)) return;
    const radius = new Box3().setFromObject(loaded.object)
      .getSize(new Vector3()).length() / 80;
    marker = new Mesh(
      new SphereGeometry(radius, 16, 12),
      new MeshStandardMaterial({ color: css("--text", "#e33") }),
    );
    marker.position.set(...pick.point.map(Number));
    loaded.object.add(marker);
  };

  // A tap, not a drag: picks a point on a live model, or makes it live.
  const listen = (surface) => {
    let down = null;
    surface.addEventListener("pointerdown", (event) => {
      // Done is its own button.
      if (event.target === done) return;
      down = { x: event.clientX, y: event.clientY, t: performance.now() };
    });
    surface.addEventListener("pointerup", (event) => {
      if (!down) return;
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      const quick = performance.now() - down.t < 500;
      down = null;
      if (moved > 6 || !quick || !loaded) return;
      if (!active) {
        // A model that gave its context up takes one back to be live.
        if (!canvas && seen && ensure()) {
          renderer.render(scene, camera);
        }
        activate(true);
        return;
      }
      if (loaded.kind === "gcode") return;
      const box = surface.getBoundingClientRect();
      const at = new Vector2(
        ((event.clientX - box.left) / box.width) * 2 - 1,
        -((event.clientY - box.top) / box.height) * 2 + 1,
      );
      const ray = new Raycaster();
      ray.params.Points.threshold =
        new Box3().setFromObject(loaded.object).getSize(new Vector3())
          .length() / 200;
      ray.setFromCamera(at, camera);
      const hit = ray.intersectObject(loaded.object, true)
        .find((each) => each.object !== marker);
      if (!hit) return;
      // In the file's own coordinates, as the agent knows them.
      const point = loaded.object.worldToLocal(hit.point.clone());
      const normal = hit.face ? hit.face.normal : null;
      state = {
        ...(state || {}),
        camera: cameraValue(),
        pick: {
          point: triple(point),
          ...(normal ? { normal: triple(normal) } : {}),
        },
      };
      placeMarker(state.pick);
      draw();
      save(state);
    });
  };
  // On the stage, so a tap reaches it while its canvas is given up.
  listen(stage);

  const sizeTo = () => {
    const width = element.clientWidth || 300;
    // fill: the rest of the frame's height (helm's viewer of a model).
    const height = element.hasAttribute("fill")
      ? Math.max(
        200,
        Math.round(
          innerHeight - stage.getBoundingClientRect().top -
            (layers.hidden ? 0 : layers.offsetHeight) - 4,
        ),
      )
      : Math.round(Math.min(width * 0.75, innerHeight * 0.7));
    stage.style.height = `${height}px`;
    if (renderer) renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(() => {
    sizeTo();
    draw();
  }).observe(element);
  if (element.hasAttribute("fill")) {
    addEventListener("resize", () => {
      sizeTo();
      draw();
    });
  }
  new IntersectionObserver((entries) => {
    seen = entries.some((entry) => entry.isIntersecting);
    if (seen) draw();
  }).observe(element);

  const orient = () => {
    const up = element.getAttribute("up") ||
      (loaded?.kind === "gcode" ? "z" : "y");
    turn.rotation.set(up.toLowerCase() === "z" ? -Math.PI / 2 : 0, 0, 0);
  };

  // G-code: which layers are drawn, the top one in helm's colour.
  const showLayers = () => {
    if (!loaded || loaded.kind !== "gcode") {
      layers.hidden = true;
      return;
    }
    const { path, below, top } = loaded.gcode;
    const count = path.layerStarts.length;
    const kept = state && Array.isArray(state.layers) ? state.layers : null;
    const [first, last] = element.hasAttribute("layers") || !kept
      ? layerRange(element.getAttribute("layers"), count)
      : layerRange(`${kept[0]}-${kept[1]}`, count);
    const start = (layer) => path.layerStarts[layer] ?? path.vertices;
    below.geometry.setDrawRange(start(first), start(last) - start(first));
    top.geometry.setDrawRange(start(last), start(last + 1) - start(last));
    layers.hidden = false;
    slider.max = String(Math.max(0, count - 1));
    slider.value = String(last);
    layerText.textContent = `Layer ${last + 1} of ${count}` +
      (path.layerZ[last] !== undefined
        ? ` · Z ${round(path.layerZ[last])}`
        : "");
    draw();
  };
  // The slider moves the top layer; the first stays where it was.
  slider.addEventListener("input", () => {
    const count = loaded?.gcode?.path.layerStarts.length ?? 0;
    const kept = state && Array.isArray(state.layers) ? state.layers : null;
    const [first] = element.hasAttribute("layers") || !kept
      ? layerRange(element.getAttribute("layers") || "0-", count)
      : kept;
    element.setAttribute(
      "layers",
      `${first}-${Math.max(first, +slider.value)}`,
    );
  });
  slider.addEventListener("change", () => {
    const range = layerRange(
      element.getAttribute("layers"),
      loaded?.gcode?.path.layerStarts.length ?? 0,
    );
    state = { ...(state || {}), camera: cameraValue(), layers: range };
    save(state);
  });

  let loading = 0;
  const load = async () => {
    const src = element.getAttribute("src") || "";
    const mine = ++loading;
    if (!src) {
      note.textContent = "No model: give src a path.";
      return;
    }
    const format = formatOf(src, element.getAttribute("kind"));
    if (!format) {
      note.textContent = `${src}: not a format helm draws (STL, OBJ, PLY, ` +
        "PCD, GLB, glTF, 3MF, G-code).";
      return;
    }
    note.textContent = "Loading…";
    let next;
    try {
      next = await loadFormat(format, src, material);
    } catch (error) {
      if (mine !== loading) return;
      note.textContent = error && error.message === "not shared"
        ? `${src} is not shared with this page: name it, or its directory, ` +
          "in files."
        : `${src} could not be read as ${format.toUpperCase()}.`;
      return;
    }
    if (mine !== loading) return;
    if (loaded) loaded.object.removeFromParent();
    loaded = next;
    // Centred on the origin, still in the file's own coordinates.
    const box = new Box3().setFromObject(loaded.object);
    loaded.object.position.copy(box.getCenter(new Vector3())).negate();
    turn.add(loaded.object);
    orient();
    turn.updateMatrixWorld(true);
    // A new revision keeps the view; the first load is fitted, unless a
    // view was kept from before a reload.
    if (!fitted) {
      fitted = true;
      sizeTo(); // fitted to the frame's shape

      if (!applyCamera(state && state.camera)) fit();
    }
    placeMarker(state && state.pick);
    showLayers();
    if (canvas) activate(!waits());
    hint();
    sizeTo();
    draw();
  };

  load();
  return {
    update(name) {
      if (name === "src" || name === "kind") load();
      else if (name === "up") {
        orient();
        draw();
      } else if (name === "layers") showLayers();
      else if (name === "color") {
        material.color = new Color(
          element.getAttribute("color") || css("--accent", "#4a8"),
        );
        draw();
      }
    },
    restore(value) {
      state = value && typeof value === "object" ? value : null;
      if (state && applyCamera(state.camera)) fitted = true;
      placeMarker(state && state.pick);
      showLayers();
      draw();
    },
    reload: load,
  };
}
