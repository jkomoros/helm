// What <helm-model> knows of formats without drawing anything: which format
// a name says, and a G-code file's toolpath and layers. Imported by
// model.js; plain functions, so they are tested on their own
// (test/helm_model_formats_test.ts).

/** The format a model's name, or its kind attribute, says. */
export function formatOf(src, kind) {
  const named = (kind || src.split(/[?#]/)[0].split(".").at(-1) || "")
    .toLowerCase();
  if (named === "gco" || named === "g") return "gcode";
  return ["stl", "obj", "ply", "pcd", "glb", "gltf", "3mf", "gcode"]
      .includes(named)
    ? named
    : undefined;
}

/**
 * A G-code file's toolpath: the extruding moves as line segments, in file
 * order, and where each layer's segments start, a layer being each new
 * height an extruding move is made at. Arcs are drawn as chords. Travel is
 * left out. Coordinates are the file's own (Z up).
 */
export function parseGcode(text) {
  let positions = new Float32Array(1 << 16);
  let used = 0;
  const layerStarts = [];
  const layerZ = [];
  let x = 0, y = 0, z = 0, e = 0;
  let absolute = true, absoluteE = true;
  let lastLayerZ = -Infinity;
  const push = (x0, y0, z0, x1, y1, z1) => {
    if (used + 6 > positions.length) {
      const grown = new Float32Array(positions.length * 2);
      grown.set(positions);
      positions = grown;
    }
    positions[used++] = x0;
    positions[used++] = y0;
    positions[used++] = z0;
    positions[used++] = x1;
    positions[used++] = y1;
    positions[used++] = z1;
  };
  for (const raw of text.split("\n")) {
    const semicolon = raw.indexOf(";");
    const line = (semicolon < 0 ? raw : raw.slice(0, semicolon)).trim()
      .toUpperCase();
    if (!line) continue;
    const words = line.split(/\s+/);
    const command = words[0];
    const value = (letter) => {
      for (let i = 1; i < words.length; i++) {
        if (words[i][0] === letter) return parseFloat(words[i].slice(1));
      }
      return undefined;
    };
    if (command === "G90") absolute = absoluteE = true;
    else if (command === "G91") absolute = absoluteE = false;
    else if (command === "M82") absoluteE = true;
    else if (command === "M83") absoluteE = false;
    else if (command === "G92") {
      const ex = value("E"), xx = value("X"), yy = value("Y"), zz = value("Z");
      if (ex !== undefined) e = ex;
      if (xx !== undefined) x = xx;
      if (yy !== undefined) y = yy;
      if (zz !== undefined) z = zz;
    } else if (
      command === "G0" || command === "G1" || command === "G00" ||
      command === "G01" || command === "G2" || command === "G3" ||
      command === "G02" || command === "G03"
    ) {
      const next = (v, now) =>
        v === undefined || Number.isNaN(v) ? now : absolute ? v : now + v;
      const nx = next(value("X"), x), ny = next(value("Y"), y);
      const nz = next(value("Z"), z);
      const ev = value("E");
      let extruded = 0;
      if (ev !== undefined && !Number.isNaN(ev)) {
        extruded = absoluteE ? ev - e : ev;
        e = absoluteE ? ev : e + ev;
      }
      if (extruded > 0 && (nx !== x || ny !== y)) {
        if (nz > lastLayerZ + 1e-6) {
          lastLayerZ = nz;
          layerStarts.push(used / 3);
          layerZ.push(nz);
        }
        push(x, y, z, nx, ny, nz);
      }
      x = nx;
      y = ny;
      z = nz;
    }
  }
  return {
    positions: positions.slice(0, used),
    layerStarts,
    layerZ,
    vertices: used / 3,
  };
}

/** "3", "2-9" or "" as a range of layers within 0..count-1, ends included. */
export function layerRange(text, count) {
  const last = Math.max(0, count - 1);
  const clamp = (n) => Math.min(last, Math.max(0, n));
  const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(text || "");
  if (!match) return [0, last];
  const a = clamp(+match[1]);
  const b = match[2] === undefined ? a : clamp(+match[2]);
  return a <= b ? [a, b] : [b, a];
}
