// What <helm-model> knows of formats without drawing: which format a name
// says, and a G-code file's toolpath and layers (docs/rich-views.md).
import { assertEquals } from "@std/assert";
import {
  formatOf,
  layerRange,
  parseGcode,
} from "../vendor/helm-model@1/formats.js";

Deno.test("a model's format is its name's, or its kind", () => {
  assertEquals(formatOf("out/part.STL"), "stl");
  assertEquals(formatOf("a.3mf"), "3mf");
  assertEquals(formatOf("print.gcode"), "gcode");
  assertEquals(formatOf("print.gco"), "gcode");
  assertEquals(formatOf("scan.bin", "ply"), "ply");
  assertEquals(formatOf("page.html"), undefined);
  assertEquals(formatOf("noext"), undefined);
});

Deno.test("a G-code file's toolpath is its extruding moves, by layer", () => {
  const path = parseGcode(`
; a comment
G90
M82
G28
G1 Z0.2 F3000        ; travel up: no layer yet
G1 X10 Y0 E1         ; layer 0
G1 X10 Y10 E2
G0 X0 Y0             ; travel, left out
G1 Z0.4
G1 X5 Y5 E3 ; layer 1
G92 E0
G1 X6 Y5 E0.5        ; still layer 1, after an E reset
G1 X6 Y5 E1          ; no move in XY: a retract or prime, left out
M83
G1 Z0.6
G1 X7 Y5 E0.2        ; layer 2, relative E
G1 X8 Y5 E-0.1       ; retracting: left out
G91
G1 X1 E0.2           ; relative move: to X9
`);
  assertEquals(path.layerStarts, [0, 4, 8]);
  assertEquals(path.layerZ.map((z: number) => Math.round(z * 10) / 10), [
    0.2,
    0.4,
    0.6,
  ]);
  assertEquals(path.vertices, 12);
  // The first segment, and the last, made relatively.
  assertEquals([...path.positions.slice(0, 6)].map(Math.round), [
    0,
    0,
    0,
    10,
    0,
    0,
  ]);
  assertEquals(
    [...path.positions.slice(-6)].map((n: number) => Math.round(n * 10) / 10),
    [8, 5, 0.6, 9, 5, 0.6],
  );
  assertEquals(parseGcode("G28\nM104 S200\n").vertices, 0);
});

Deno.test("a range of layers is clamped and ordered, ends included", () => {
  assertEquals(layerRange("", 10), [0, 9]);
  assertEquals(layerRange(null, 10), [0, 9]);
  assertEquals(layerRange("3", 10), [3, 3]);
  assertEquals(layerRange("0-42", 10), [0, 9]);
  assertEquals(layerRange("7-2", 10), [2, 7]);
  assertEquals(layerRange("nonsense", 10), [0, 9]);
  assertEquals(layerRange("0-", 10), [0, 9]);
  assertEquals(layerRange("", 0), [0, 0]);
});
