/** Changes to a component's symbol. Nothing here changes its input: every function returns a new symbol. */
import { generateSymbol, schematicPins } from "../model/symbol.ts";
import type { Component, Point, Shape, SymbolPin, SymbolView } from "../model/types.ts";
import type { Box } from "./wires.ts";

/** Shapes by their number in the list, and pins by name. */
export interface SymbolSelection {
  shapes: ReadonlySet<number>;
  pins: ReadonlySet<string>;
}
export const nothingSelected = (): SymbolSelection => ({ shapes: new Set(), pins: new Set() });

type Pin = Pick<SymbolPin, "name" | "dir">;
export const pinList = (pins: readonly Pin[]): Pin[] => pins.map(({ name, dir }) => ({ name, dir }));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isAt = (p: Point, q: { x: number; y: number }) => p[0] === q.x && p[1] === q.y;
/** Keeps files readable. Nobody can see a thousandth of a grid unit. */
const round = (v: number) => Math.round(v * 1000) / 1000 + 0;

/** True for a symbol that nobody has edited since it was generated. */
export function isGenerated(name: string, symbol: SymbolView): boolean {
  return symbol.pins.length + symbol.shapes.length === 0 || same(symbol, generateSymbol(name, pinList(symbol.pins)));
}

// ---- Shapes

const onCircle = (s: { x: number; y: number; r: number }, degrees: number): Point => {
  const a = (degrees * Math.PI) / 180;
  return [s.x + s.r * Math.cos(a), s.y + s.r * Math.sin(a)];
};
const turn = (from: number, to: number) => (((to - from) % 360) + 360) % 360;

/** The area a text covers, which is an estimate because it depends on the font. */
function textBox(s: Extract<Shape, { type: "text" }>): Box {
  const size = s.size ?? 1;
  const width = Math.max(0.6, s.text.length * 0.6) * size;
  const left = s.x - { left: 0, center: width / 2, right: width }[s.align ?? "left"];
  return [left, s.y - size / 2, left + width, s.y + size / 2];
}

/** The outline of a shape as straight pieces. */
export function outline(s: Shape): Point[] {
  const box = ([x1, y1, x2, y2]: Box): Point[] => [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
  const curve = (start: number, sweep: number) => Array.from({ length: 25 }, (_, i) => onCircle(s as { x: number; y: number; r: number }, start + (sweep * i) / 24));
  switch (s.type) {
    case "line":
      return s.points;
    case "rect":
      return box([s.x, s.y, s.x + s.w, s.y + s.h]);
    case "circle":
      return curve(0, 360);
    case "arc":
      return curve(s.start, turn(s.start, s.end));
    case "text":
      return box(textBox(s));
  }
}

function distance([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** How far a point is from a shape's outline. Inside a text counts as on it. */
export function distanceTo(s: Shape, p: Point): number {
  if (s.type === "text" && isInside(s, p)) return 0;
  const points = outline(s);
  return Math.min(...points.slice(1).map((q, i) => distance(p, points[i]!, q)));
}

/** True for a point inside a box, a circle or a text. */
export function isInside(s: Shape, [x, y]: Point): boolean {
  if (s.type === "circle") return Math.hypot(x - s.x, y - s.y) <= s.r;
  if (s.type !== "rect" && s.type !== "text") return false;
  const [x1, y1, x2, y2]: Box = s.type === "text" ? textBox(s) : [s.x, s.y, s.x + s.w, s.y + s.h];
  return x >= x1 && x <= x2 && y >= y1 && y <= y2;
}

/** The arc from a to b that passes through a third point, or a straight line if there is none. */
export function arcThrough(a: Point, b: Point, through: Point): Shape {
  const [[ax, ay], [bx, by], [cx, cy]] = [a, b, through];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return { type: "line", points: [a, b] };
  const [a2, b2, c2] = [ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy];
  const x = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const y = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const angle = ([px, py]: Point) => round(turn(0, (Math.atan2(py - y, px - x) * 180) / Math.PI));
  const [start, end, middle] = [angle(a), angle(b), angle(through)];
  const clockwise = turn(start, middle) <= turn(start, end);
  return { type: "arc", x: round(x), y: round(y), r: round(Math.hypot(ax - x, ay - y)), start: clockwise ? start : end, end: clockwise ? end : start };
}

/** The box with two opposite corners. */
export const rectBetween = ([ax, ay]: Point, [bx, by]: Point): Shape => ({
  type: "rect", x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by),
});

/** False for a shape too small to see. */
export function isVisible(s: Shape): boolean {
  if (s.type === "rect") return s.w > 0 && s.h > 0;
  if (s.type === "circle" || s.type === "arc") return s.r > 0;
  return s.type !== "line" || s.points.some((p) => !same(p, s.points[0]));
}

/** The points of a shape that can be dragged to reshape it. */
export function handles(s: Shape): Point[] {
  switch (s.type) {
    case "line":
      return s.points;
    case "rect":
      return outline(s).slice(0, 4);
    case "circle":
      return [[s.x + s.r, s.y]];
    case "arc":
      return [onCircle(s, s.start), onCircle(s, s.start + turn(s.start, s.end) / 2), onCircle(s, s.end)];
    case "text":
      return [];
  }
}

export function moveHandle(s: Shape, index: number, to: Point): Shape {
  const points = handles(s);
  switch (s.type) {
    case "line":
      return { ...s, points: points.map((p, i) => (i === index ? to : p)) };
    case "rect":
      return { ...s, ...rectBetween(points[(index + 2) % 4]!, to) } as Shape;
    case "circle":
      return { ...s, r: Math.round(2 * Math.hypot(to[0] - s.x, to[1] - s.y)) / 2 };
    case "arc": {
      const [start, middle, end] = points.map((p, i) => (i === index ? to : p)) as [Point, Point, Point];
      const next = arcThrough(start, end, middle);
      // Dragging the middle of an arc into line with its ends would lose the arc.
      return next.type === "arc" ? next : s;
    }
    case "text":
      return s;
  }
}

function moveShape(s: Shape, dx: number, dy: number): Shape {
  if (s.type === "line") return { ...s, points: s.points.map(([x, y]): Point => [round(x + dx), round(y + dy)]) };
  return { ...s, x: round(s.x + dx), y: round(s.y + dy) };
}

// ---- The whole symbol

/** The line that joins a pin to the body, as its end at the pin (0 or 1), or -1 if a shape isn't one. */
function leadEnd(s: Shape, pin: SymbolPin): number {
  if (s.type !== "line" || s.points.length !== 2) return -1;
  return s.points.findIndex((p) => isAt(p, pin));
}

/**
 * Moves what is selected. A pin takes its line and its name along: the line gets longer or shorter
 * when the pin moves in the direction of the line, and otherwise moves with it.
 */
export function moveInSymbol(symbol: SymbolView, sel: SymbolSelection, dx: number, dy: number): SymbolView {
  let shapes = symbol.shapes.map((s, i) => (sel.shapes.has(i) ? moveShape(s, dx, dy) : s));
  for (const pin of symbol.pins) {
    if (!sel.pins.has(pin.name)) continue;
    let along: Point = [dx, dy];
    shapes = shapes.map((s, i) => {
      const end = sel.shapes.has(i) ? -1 : leadEnd(symbol.shapes[i]!, pin);
      if (end < 0 || s.type !== "line") return s;
      const [a, b] = s.points as [Point, Point];
      along = a[1] === b[1] ? [0, dy] : a[0] === b[0] ? [dx, 0] : [0, 0];
      return { ...s, points: s.points.map(([x, y], k): Point => (k === end ? [round(x + dx), round(y + dy)] : [round(x + along[0]), round(y + along[1])])) };
    });
    shapes = shapes.map((s, i) => (!sel.shapes.has(i) && s.type === "text" && s.text === pin.name ? moveShape(s, ...along) : s));
  }
  return { shapes, pins: symbol.pins.map((p) => (sel.pins.has(p.name) ? { ...p, x: p.x + dx, y: p.y + dy } : p)) };
}

/** True if two pins are in the same place, which would connect them wherever the symbol is used. */
export const pinsOverlap = (symbol: SymbolView): boolean => new Set(symbol.pins.map((p) => `${p.x},${p.y}`)).size < symbol.pins.length;

export const deleteShapes = (symbol: SymbolView, shapes: ReadonlySet<number>): SymbolView => ({ ...symbol, shapes: symbol.shapes.filter((_, i) => !shapes.has(i)) });

/** Adds a shape and returns its number. A box goes behind everything else, because it is filled. */
export function addShape(symbol: SymbolView, shape: Shape): { symbol: SymbolView; index: number } {
  if (shape.type === "rect") return { symbol: { ...symbol, shapes: [shape, ...symbol.shapes] }, index: 0 };
  return { symbol: { ...symbol, shapes: [...symbol.shapes, shape] }, index: symbol.shapes.length };
}

// ---- Keeping up with the schematic

/** Changes texts that show an old name, such as the name of a pin. */
export const renameTexts = (shapes: readonly Shape[], from: string, to: string): Shape[] =>
  shapes.map((s) => (s.type === "text" && s.text === from ? { ...s, text: to } : s));

function removePin(symbol: SymbolView, pin: SymbolPin): SymbolView {
  return {
    pins: symbol.pins.filter((p) => p !== pin),
    shapes: symbol.shapes.filter((s) => leadEnd(s, pin) < 0 && !(s.type === "text" && s.text === pin.name)),
  };
}

/** Adds a pin below the others on its side, with a short line and its name. */
function addPin(symbol: SymbolView, { name, dir }: Pin): SymbolView {
  const right = dir === "out";
  const points = symbol.shapes.filter((s) => s.type !== "text").flatMap(outline);
  const xs = [...symbol.pins.map((p) => p.x), ...points.map((p) => p[0])];
  const ys = points.map((p) => p[1]);
  const edge = xs.length === 0 ? (right ? 4 : 0) : right ? Math.ceil(Math.max(...xs)) : Math.floor(Math.min(...xs));
  // The edge is either where the other pins are, or the body, which the new line has to stick out of.
  const x = symbol.pins.some((p) => p.x === edge) ? edge : right ? edge + 1 : edge - 1;
  const column = symbol.pins.filter((p) => p.x === x).map((p) => p.y);
  const y = column.length ? Math.max(...column) + 2 : ys.length ? Math.ceil(Math.min(...ys)) + 1 : 1;
  const inner = right ? x - 1 : x + 1;
  return {
    pins: [...symbol.pins, { name, dir, x, y }],
    shapes: [
      ...symbol.shapes,
      { type: "line", points: [[x, y], [inner, y]] },
      { type: "text", x: inner + (right ? -0.3 : 0.3), y, text: name, align: right ? "right" : "left" },
    ],
  };
}

/**
 * Makes the symbol's pins match the ones in the schematic. Pins that are already there stay in
 * place, because designs that use this component have wires at those places.
 */
export function matchPins(component: Component): Component {
  const now = schematicPins(component);
  let { symbol } = component;
  const generated = isGenerated(component.name, symbol);
  const nameIn = (list: readonly Pin[]) => (p: Pin) => list.some((q) => q.name === p.name);
  const gone = symbol.pins.filter((p) => !nameIn(now)(p));
  const added = now.filter((p) => !nameIn(symbol.pins)(p));
  // Even without pins it needs a box, or it couldn't be seen where it is used.
  const empty = symbol.pins.length + symbol.shapes.length === 0;
  if (!empty && gone.length + added.length === 0 && symbol.pins.every((p) => now.some((q) => same(q, { name: p.name, dir: p.dir })))) return component;

  if (gone.length === 1 && added.length === 1 && gone[0]!.dir === added[0]!.dir) {
    // One pin was renamed.
    const [from, to] = [gone[0]!.name, added[0]!.name];
    symbol = { shapes: renameTexts(symbol.shapes, from, to), pins: symbol.pins.map((p) => (p.name === from ? { ...p, name: to } : p)) };
  } else {
    for (const pin of gone) symbol = removePin(symbol, pin);
    for (const pin of added) symbol = addPin(symbol, pin);
  }
  symbol = { ...symbol, pins: symbol.pins.map((p) => ({ ...p, dir: now.find((q) => q.name === p.name)!.dir })) };
  return { ...component, symbol: generated ? generateSymbol(component.name, pinList(symbol.pins)) : symbol };
}
