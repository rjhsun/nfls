/** Checks which parts of a symbol hide the grid behind it. */
import { expect, test } from "vitest";
import { enclosed } from "../app/draw.ts";
import { loadLibrary, sizedSymbol, type Shape } from "../src/index.ts";
import { BUILTIN_FOLDER, libraries, readFolder } from "./helpers.ts";

const areas = (kind: string) => enclosed(libraries().find(`builtin/${kind}`)!.symbol.shapes).length;

test("every built-in part with a body hides the grid, and nothing else does", () => {
  const names = [...loadLibrary("builtin", readFolder(BUILTIN_FOLDER)).library.entries.keys()];
  // These draw their body as a rectangle or a circle, or have none.
  const none = /^(lamp|toggle|pulse|bus_decoder|vdd|gnd|[np]mos|.*latch.*|(d|t|jk)ff.*|register.*)$/;
  for (const name of names) expect(areas(name), name).toBe(none.test(name) ? 0 : 1);
});

test("gates with many inputs too", () => {
  for (const kind of ["and_n", "nor_n", "xor_n", "mux_n"]) for (const inputs of [2, 9, 64]) expect(enclosed(sizedSymbol(kind, { inputs })!.shapes), kind).toHaveLength(1);
});

test("follows pieces in any order and direction", () => {
  const line = (...points: [number, number][]): Shape => ({ type: "line", points });
  const half: Shape = { type: "arc", x: 0, y: 0, r: 1, start: 270, end: 90 };
  expect(enclosed([line([0, -1], [-1, -1], [-1, 1]), half, line([0, 1], [-1, 1]), line([-3, 0], [-1, 0])])).toEqual(["M0 -10L0 -10L-10 -10L-10 10L-10 10L0 10A10 10 0 0 0 0 -10"]);
  expect(enclosed([half, line([0, -1], [-1, -1])])).toEqual([]);
});
