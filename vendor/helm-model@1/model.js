// The drawing half of <helm-model> (docs/rich-views.md, layer 3). The kit
// (src/web/panel-kit.ts) defines the element, keeps its value across a
// reload and offers it to helm; it imports this module, through the panel's
// import map, the first time a model is on the page, and calls mount().
//
// One WebGL context per model, drawn on demand only: on load, resize, a
// camera move or a change of attribute, never in a loop. In a page that
// scrolls, or with several models, a model takes no drag until it is
// tapped, so the page still scrolls under a finger; Done gives it back.

import {
  Box3,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Sphere,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

const css = (name, fallback) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
  fallback;

const round = (n) => Math.round(n * 1000) / 1000;
const triple = (v) => [round(v.x), round(v.y), round(v.z)];

/** Whether the page scrolls, or has more than one model, so a model waits. */
function waits() {
  const root = document.scrollingElement || document.documentElement;
  return root.scrollHeight > innerHeight + 4 ||
    document.querySelectorAll("helm-model").length > 1;
}

/**
 * Draws a model into `element`. `save(value)` is called when the user moves
 * the camera or picks a point; `initial` is the value kept from before.
 * Returns what the element calls on a change: update(), restore(), reload().
 */
export function mount(element, { save, initial }) {
  element.textContent = "";
  const canvas = document.createElement("canvas");
  canvas.className = "hk-model-canvas";
  const note = document.createElement("div");
  note.className = "hk-model-note";
  const done = document.createElement("button");
  done.type = "button";
  done.className = "hk-small hk-model-done";
  done.textContent = "Done";
  done.hidden = true;
  element.append(canvas, note, done);

  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    note.textContent = "This browser cannot draw 3D here.";
    return { update() {}, restore() {}, reload() {} };
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 4 / 3, 0.01, 1e6);
  scene.add(new HemisphereLight(0xffffff, 0x444444, 1.6));
  // A light that follows the camera, so the side looked at is lit.
  const headlight = new DirectionalLight(0xffffff, 1.4);
  headlight.position.set(1, 2, 3);
  camera.add(headlight);
  scene.add(camera);
  // up="z" (printers, CAD) turns the model so its Z is the view's up.
  const turn = new Group();
  scene.add(turn);
  const material = new MeshStandardMaterial({
    color: new Color(element.getAttribute("color") || css("--accent", "#4a8")),
    metalness: 0.1,
    roughness: 0.6,
  });
  let mesh = null;
  let marker = null;
  let state = initial && typeof initial === "object" ? initial : null;
  let fitted = false;

  let drawing = false;
  const draw = () => {
    if (drawing) return;
    drawing = true;
    requestAnimationFrame(() => {
      drawing = false;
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
    if (on === active) return;
    active = on;
    if (on) controls.connect(canvas);
    else {
      controls.disconnect();
      canvas.style.touchAction = "";
    }
    done.hidden = !on || !waits();
    element.classList.toggle("hk-model-live", on && waits());
    hint();
  };
  const hint = () => {
    if (!mesh) return;
    note.textContent = active ? "" : "Tap to turn and zoom";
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
    const distance = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.15;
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
    if (!mesh || !pick || !Array.isArray(pick.point)) return;
    const radius = new Box3().setFromObject(mesh).getSize(new Vector3())
      .length() / 80;
    marker = new Mesh(
      new SphereGeometry(radius, 16, 12),
      new MeshStandardMaterial({ color: css("--text", "#e33") }),
    );
    marker.position.set(...pick.point.map(Number));
    mesh.add(marker);
  };

  // A tap, not a drag: picks a point on a live model, or makes it live.
  let down = null;
  canvas.addEventListener("pointerdown", (event) => {
    down = { x: event.clientX, y: event.clientY, t: performance.now() };
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!down) return;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    const quick = performance.now() - down.t < 500;
    down = null;
    if (moved > 6 || !quick || !mesh) return;
    if (!active) {
      activate(true);
      return;
    }
    const box = canvas.getBoundingClientRect();
    const at = new Vector2(
      ((event.clientX - box.left) / box.width) * 2 - 1,
      -((event.clientY - box.top) / box.height) * 2 + 1,
    );
    const ray = new Raycaster();
    ray.setFromCamera(at, camera);
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit) return;
    // In the file's own coordinates, as the agent knows them.
    const point = mesh.worldToLocal(hit.point.clone());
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

  const size = () => {
    const width = element.clientWidth || 300;
    const height = canvas.clientHeight || Math.round(width * 0.75);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  };
  new ResizeObserver(size).observe(element);

  canvas.addEventListener(
    "webglcontextlost",
    (event) => event.preventDefault(),
  );
  canvas.addEventListener("webglcontextrestored", draw);

  const orient = () => {
    turn.rotation.set(
      (element.getAttribute("up") || "y").toLowerCase() === "z"
        ? -Math.PI / 2
        : 0,
      0,
      0,
    );
  };

  let loading = 0;
  const load = async () => {
    const src = element.getAttribute("src") || "";
    const mine = ++loading;
    if (!src) {
      note.textContent = "No model: give src a path.";
      return;
    }
    if (!/\.stl$/i.test(src)) {
      note.textContent = `${src}: only STL is drawn yet.`;
      return;
    }
    note.textContent = "Loading…";
    let buffer;
    try {
      const response = await fetch(helm.file(src));
      if (!response.ok) throw new Error("not shared");
      buffer = await response.arrayBuffer();
    } catch {
      if (mine !== loading) return;
      note.textContent = `${src} is not shared with this page: name it, or ` +
        "its directory, in files.";
      return;
    }
    if (mine !== loading) return;
    let geometry;
    try {
      geometry = new STLLoader().parse(buffer);
    } catch {
      note.textContent = `${src} is not an STL file helm can read.`;
      return;
    }
    // Many STL files store zero normals: work them out from the faces.
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    if (mesh) {
      mesh.geometry.dispose();
      mesh.removeFromParent();
    }
    mesh = new Mesh(geometry, material);
    // Centred on the origin, still in the file's own coordinates.
    const center = geometry.boundingBox.getCenter(new Vector3());
    mesh.position.copy(center).negate();
    turn.add(mesh);
    orient();
    turn.updateMatrixWorld(true);
    // A new revision keeps the view; the first load is fitted, unless a
    // view was kept from before a reload.
    if (!fitted) {
      fitted = true;
      if (!applyCamera(state && state.camera)) fit();
    }
    placeMarker(state && state.pick);
    activate(!waits());
    hint();
    size();
  };

  load();
  return {
    update(name) {
      if (name === "src") load();
      else if (name === "up") {
        orient();
        draw();
      } else if (name === "color") {
        material.color = new Color(
          element.getAttribute("color") ||
            css("--accent", "#4a8"),
        );
        draw();
      }
    },
    restore(value) {
      state = value && typeof value === "object" ? value : null;
      if (state && applyCamera(state.camera)) fitted = true;
      placeMarker(state && state.pick);
      draw();
    },
    reload: load,
  };
}
