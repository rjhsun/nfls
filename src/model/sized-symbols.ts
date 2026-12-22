/** Symbols of parts whose number of pins is a setting, and of gates in general. */
import { invertedPins, withBubbles } from "./levels.ts";
import { busProbeSymbol, busSymbol } from "./bus-symbol.ts";
import { splitRef } from "./file.ts";
import { REGISTERS, selectCount, sizeOf } from "./sizes.ts";
import type { Component, Instance, PinDir, Point, Shape, SymbolPin, SymbolView } from "./types.ts";

const round = (n: number) => Math.round(n * 1000) / 1000;
const line = (...points: Point[]): Shape => ({ type: "line", points: points.map(([x, y]) => [round(x), round(y)]) });
const circle = (x: number, y: number, r: number): Shape => ({ type: "circle", x, y, r });
const arc = (x: number, y: number, r: number, start: number, end: number): Shape => ({ type: "arc", x: round(x), y: round(y), r: round(r), start: round(start), end: round(end) });
const text = (x: number, y: number, t: string, align: "left" | "center" | "right" = "center", size = 1): Shape => ({ type: "text", x, y: round(y), text: t, size, align });
const pin = (name: string, dir: PinDir, x: number, y: number): SymbolPin => ({ name, dir, x, y });
const deg = (rad: number) => (rad * 180) / Math.PI;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Where the inputs of a gate are. They are the same distance above and below the output, so an even number leaves out the middle. */
export function gateRows(count: number): number[] {
  if (count === 2) return [-1, 1];
  const half = Math.floor(count / 2);
  return range(2 * half + 1).map((i) => i - half).filter((y) => count % 2 === 1 || y !== 0);
}

/** A gate of the usual size. With many inputs, its back gets longer so that all of them reach it. */
export function gateSymbol(base: "buffer" | "and" | "or" | "xor", inverted: boolean, names: readonly string[]): SymbolView {
  const rows = gateRows(names.length);
  const h = names.length > 3 ? 2.5 : 1.5;
  const reach = rows.at(-1)! + 0.5;
  const tip = inverted ? 1.5 : 2;
  const shapes: Shape[] = [];
  let inputEdge = (_y: number) => -2;
  if (base === "buffer") {
    shapes.push(line([-2, -h], [tip, 0], [-2, h], [-2, -h]));
  } else if (base === "and") {
    shapes.push(line([tip - h, -h], [-2, -h], [-2, h], [tip - h, h]), arc(tip - h, 0, h, 270, 90));
  } else {
    // The front is two arcs that start level and meet at the tip.
    const from = -1;
    const r = ((tip - from) ** 2 + h ** 2) / (2 * h);
    const lean = deg(Math.asin((tip - from) / r));
    shapes.push(line([-2, -h], [from, -h]), arc(from, r - h, r, 270, 270 + lean));
    shapes.push(line([-2, h], [from, h]), arc(from, h - r, r, 90 - lean, 90));
    // The back is one shallow arc, and XOR has a second one behind it.
    const bulge = 0.5;
    const rb = (h ** 2 + bulge ** 2) / (2 * bulge);
    const cx = -2 + bulge - rb;
    const half = deg(Math.asin(h / rb));
    const back = base === "xor" ? 0.5 : 0;
    shapes.push(arc(cx, 0, rb, -half, half));
    if (back) shapes.push(arc(cx - back, 0, rb, -half, half));
    inputEdge = (y) => (Math.abs(y) > h ? -2 : cx + Math.sqrt(rb ** 2 - y ** 2)) - back;
  }
  if (reach > h) {
    const x = base === "xor" ? -2.5 : -2;
    shapes.push(line([x, -reach], [x, -h]), line([x, h], [x, reach]));
  }
  if (inverted) shapes.push(circle(1.75, 0, 0.25));
  for (const y of rows) shapes.push(line([-3, y], [inputEdge(y), y]));
  shapes.push(line([2, 0], [3, 0]));
  return { shapes, pins: [...rows.map((y, i) => pin(names[i]!, "in", -3, y)), pin("Y", "out", 3, 0)] };
}

/** Data inputs are one unit apart on the left, with D0 at the top. The select inputs are at the bottom, with S0 on the right. */
function muxSymbol(count: number): SymbolView {
  const selects = selectCount(count);
  const first = -Math.floor((count - 1) / 2);
  const [top, bottom] = [first - 1, first + count + 1];
  const right = Math.max(4, selects + 1) - 2;
  // The right side is shorter, as on the other multiplexers. With few inputs there is less room for that.
  const drop = count > 4 ? 2 : 1;
  const slope = drop / (right + 2);
  const selectX = (i: number) => right - 1 - i;
  const edge = (x: number) => bottom - (x + 2) * slope;
  return {
    shapes: [
      line([-2, top], [right, top + drop], [right, bottom - drop], [-2, bottom], [-2, top]),
      ...range(count).flatMap((i) => [line([-3, first + i], [-2, first + i]), text(-1.7, first + i, String(i), "left", 0.8)]),
      ...range(selects).flatMap((i) => [line([selectX(i), bottom], [selectX(i), edge(selectX(i))]), text(selectX(i), edge(selectX(i)) - 0.6, `S${i}`, "center", 0.7)]),
      line([right, 0], [right + 1, 0]),
    ],
    pins: [...range(count).map((i) => pin(`D${i}`, "in", -3, first + i)), ...range(selects).map((i) => pin(`S${i}`, "in", selectX(i), bottom)), pin("Y", "out", right + 1, 0)],
  };
}

/** The clock and the controls come first, so that everything but the asynchronous CLR stays in place when the width changes. */
function registerSymbol(bits: number, extra: readonly string[]): SymbolView {
  const controls = ["CLK", ...extra.filter((p) => p !== "SET" && p !== "CLR")];
  const data = controls.length;
  const [top, bottom] = [-2, data + bits];
  const shapes: Shape[] = [{ type: "rect", x: -3, y: top, w: 6, h: bottom - top }];
  const pins: SymbolPin[] = [];
  controls.forEach((p, i) => {
    const y = i - 1;
    shapes.push(line([-4, y], [-3, y]));
    if (p === "CLK") shapes.push(line([-3, y - 0.5], [-2.4, y], [-3, y + 0.5]));
    else shapes.push(text(-2.7, y, p.replace(/^S_/, ""), "left", 0.8));
    pins.push(pin(p, "in", -4, y));
  });
  for (const i of range(bits)) {
    shapes.push(line([-4, data + i], [-3, data + i]), text(-2.7, data + i, `D${i}`, "left", 0.8), line([3, data + i], [4, data + i]), text(2.7, data + i, `Q${i}`, "right", 0.8));
    pins.push(pin(`D${i}`, "in", -4, data + i), pin(`Q${i}`, "out", 4, data + i));
  }
  if (extra.includes("SET")) {
    shapes.push(line([0, top - 1], [0, top]), text(0, top + 0.6, "SET", "center", 0.8));
    pins.push(pin("SET", "in", 0, top - 1));
  }
  if (extra.includes("CLR")) {
    shapes.push(line([0, bottom], [0, bottom + 1]), text(0, bottom - 0.6, "CLR", "center", 0.8));
    pins.push(pin("CLR", "in", 0, bottom + 1));
  }
  return { shapes, pins };
}

/** The names of the inputs of a gate whose number of inputs is a setting. */
export const gateInputs = (count: number): string[] => range(count).map((i) => `I${i}`);

function draw(kind: string, size: number): SymbolView {
  if (kind === "bus_decoder") return busSymbol(size);
  if (kind === "bus_probe") return busProbeSymbol(size);
  if (kind === "mux_n") return muxSymbol(size);
  if (kind.startsWith("register")) return registerSymbol(size, REGISTERS.find(([suffix]) => kind === `register${suffix}`)![1]);
  const gate = kind.slice(0, -"_n".length);
  const base = { and: "and", nand: "and", or: "or", nor: "or", xor: "xor", xnor: "xor" }[gate] as "and" | "or" | "xor";
  return gateSymbol(base, gate !== base, gateInputs(size));
}

const made = new Map<string, SymbolView>();

/** The symbol of a built-in kind whose number of pins is a setting. */
export function sizedSymbol(kind: string, params: Instance["params"] = {}): SymbolView | undefined {
  const size = sizeOf(kind, params);
  if (size === undefined) return undefined;
  const key = `${kind} ${size}`;
  if (!made.has(key)) made.set(key, draw(kind, size));
  return made.get(key);
}

/** Symbols with bubbles, by the symbol without them. */
const bubbled = new WeakMap<SymbolView, Map<string, SymbolView>>();

/** The symbol of a placed part. */
export function symbolOf(inst: Pick<Instance, "of" | "params">, find: (ref: string) => Component | undefined): SymbolView | undefined {
  const component = find(inst.of);
  const [library, name] = splitRef(inst.of) ?? [];
  if (!component || library !== "builtin") return component?.symbol;
  const symbol = sizedSymbol(name!, inst.params) ?? component.symbol;
  const inverted = invertedPins(symbol.pins.map((p) => p.name), inst.params);
  if (inverted.length === 0) return symbol;
  if (!bubbled.has(symbol)) bubbled.set(symbol, new Map());
  const versions = bubbled.get(symbol)!;
  const key = inverted.join();
  if (!versions.has(key)) versions.set(key, withBubbles(symbol, inverted));
  return versions.get(key);
}
