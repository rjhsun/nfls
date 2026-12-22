/**
 * Changes to a schematic. Each function takes a schematic and returns a new one, and leaves the
 * wires tidy. None of them breaks a connection by accident: wires stretch when parts move.
 */
import { symbolOf } from "../model/sized-symbols.ts";
import { isColor } from "../model/file.ts";
import { BUILTIN_LIBRARY } from "../model/library.ts";
import { nearestOnPath, onPath, pointKey, samePoint } from "../model/geometry.ts";
import { place } from "../model/symbol.ts";
import type { Component, Instance, NetLabel, Point, Rotation, SchematicView, SymbolView, Wire } from "../model/types.ts";
import { connect } from "../netlist/connect.ts";
import { routeWire, stretchWire, tidyWires, type Box, type Direction, type Surroundings } from "./wires.ts";

export type Find = (ref: string) => Component | undefined;

export const EMPTY: SchematicView = { instances: [], wires: [], labels: [] };

/** What is selected. Wires and labels are given by their position in the schematic's lists. */
export interface Selection {
  parts: Set<string>;
  wires: Set<number>;
  labels: Set<number>;
}
export const noSelection = (): Selection => ({ parts: new Set(), wires: new Set(), labels: new Set() });
export const selectionSize = (s: Selection): number => s.parts.size + s.wires.size + s.labels.size;

// ---- Where things are

/** The area a symbol covers, including its pins but not its text. */
export function symbolBounds(symbol: SymbolView): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (x: number, y: number) => (xs.push(x), ys.push(y));
  for (const p of symbol.pins) add(p.x, p.y);
  for (const s of symbol.shapes) {
    if (s.type === "line") s.points.forEach(([x, y]) => add(x, y));
    else if (s.type === "rect") (add(s.x, s.y), add(s.x + s.w, s.y + s.h));
    else if (s.type === "circle") (add(s.x - s.r, s.y - s.r), add(s.x + s.r, s.y + s.r));
    else if (s.type === "arc") {
      const sweep = (((s.end - s.start) % 360) + 360) % 360 || 360;
      for (let i = 0; i <= 8; i++) {
        const a = ((s.start + (sweep * i) / 8) * Math.PI) / 180;
        add(s.x + s.r * Math.cos(a), s.y + s.r * Math.sin(a));
      }
    }
  }
  if (xs.length === 0) return [-1, -1, 1, 1];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Stands in for a component that can't be found. */
export const MISSING_BOX: Box = [-2, -2, 2, 2];

export function instanceBounds(inst: Instance, find: Find): Box {
  const symbol = symbolOf(inst, find);
  const [x1, y1, x2, y2] = symbol ? symbolBounds(symbol) : MISSING_BOX;
  const [a, b] = [place(inst, [x1, y1]), place(inst, [x2, y2])];
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

export interface PlacedPin {
  part: string;
  pin: string;
  at: Point;
  /** Which way a wire should leave this pin. */
  direction: Direction;
}

export function placedPins(instances: readonly Instance[], find: Find): PlacedPin[] {
  return instances.flatMap((inst) => {
    const symbol = symbolOf(inst, find);
    if (!symbol) return [];
    const [x1, y1, x2, y2] = instanceBounds(inst, find);
    return symbol.pins.map((p): PlacedPin => {
      const at = place(inst, [p.x, p.y]);
      const sideways = Math.min(at[0] - x1, x2 - at[0]);
      const upright = Math.min(at[1] - y1, y2 - at[1]);
      return { part: inst.id, pin: p.name, at, direction: sideways <= upright ? "horizontal" : "vertical" };
    });
  });
}

export function surroundings(s: SchematicView, find: Find): Surroundings {
  const pins = placedPins(s.instances, find);
  return {
    wires: s.wires,
    pins: pins.map((p) => p.at),
    boxes: s.instances.map((i): Box => {
      const box = instanceBounds(i, find);
      const own = pins.filter((p) => p.part === i.id);
      // Pins stick out of the body by about one unit, and wires may run past them.
      return box.map((edge, side) => {
        const axis = side % 2;
        const sticksOut = box[axis + 2]! - box[axis]! > 3 && own.some((p) => p.at[axis] === edge);
        return sticksOut ? edge + (side < 2 ? 1 : -1) : edge;
      }) as Box;
    }),
  };
}

function tidy(s: SchematicView, find: Find): SchematicView {
  return { ...s, wires: tidyWires(s.wires, placedPins(s.instances, find).map((p) => p.at)) };
}

/** A schematic from a file, in the form the editing functions need. */
export const prepare = tidy;

// ---- Names

const PREFIXES: Record<string, string> = {
  nmos: "Q", pmos: "Q", toggle: "IN", pulse: "CLK", lamp: "L", wave_probe: "W", bus_probe: "BUS", pin_in: "P", pin_out: "P", pin_inout: "P", vdd: "VDD", gnd: "GND",
};

function firstFree(prefix: string, taken: Set<string>, from = 1): string {
  let n = from;
  while (taken.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export const isPort = (of: string): boolean => of.startsWith(`${BUILTIN_LIBRARY}/pin_`);
/** True for the parts that have a row in the waveform viewer. */
export const isProbe = (of: string): boolean => of === `${BUILTIN_LIBRARY}/wave_probe` || of === `${BUILTIN_LIBRARY}/bus_probe`;

/**
 * The colors to pick from. Files hold `color`, which shows on white. `bright` is the same one on a
 * dark sheet, and the light of a lamp. They also differ in lightness, for people who are color-blind.
 */
export const PALETTE: readonly { name: string; color: string; bright: string }[] = [
  { name: "Blue", color: "#1b66c9", bright: "#76acfa" },
  { name: "Red", color: "#cc4246", bright: "#f84236" },
  { name: "Green", color: "#00500c", bright: "#7cf58f" },
  { name: "Amber", color: "#be8900", bright: "#ffbf00" },
  { name: "Purple", color: "#541694", bright: "#9b66ff" },
  { name: "Teal", color: "#009aae", bright: "#72dced" },
  { name: "Pink", color: "#922462", bright: "#d366a0" },
];
const AMBER = PALETTE[3]!;

/** The bright form of a color. One that isn't in the palette stays as it is. */
export const brightColor = (color: string): string => PALETTE.find((c) => c.color === color)?.bright ?? color;

/** The light of a lamp. */
export const lampColor = (color: unknown): string => (isColor(color) ? brightColor(color) : AMBER.bright);

/** Gives a new part its name and first settings, so that it doesn't clash with what is there. */
export function newInstance(of: string, s: SchematicView): Instance {
  const kind = of.split("/")[1]!;
  const builtin = of.startsWith(`${BUILTIN_LIBRARY}/`);
  const inst: Instance = {
    id: firstFree((builtin && PREFIXES[kind]) || "U", new Set(s.instances.map((i) => i.id))),
    of, x: 0, y: 0, rot: 0, mirror: false, params: {},
  };
  if (isPort(of)) inst.params.name = freePortName(kind === "pin_out" ? "Y" : kind === "pin_in" ? "A" : "IO", s);
  if (isProbe(of)) {
    const used = s.instances.filter((i) => isProbe(i.of)).map((i) => i.params.color);
    const count = (c: string) => used.filter((u) => u === c).length;
    inst.params.color = PALETTE.map((c) => c.color).reduce((best, c) => (count(c) < count(best) ? c : best));
  }
  return inst;
}

/** Two ports with one name would connect, so a new port gets a new name: A, B, C... or Y, Y2, Y3... */
function freePortName(wanted: string, s: SchematicView): string {
  const taken = new Set([...s.instances.filter((i) => isPort(i.of)).map((i) => String(i.params.name)), ...s.labels.map((l) => l.net)]);
  if (!taken.has(wanted)) return wanted;
  if (/^[A-P]$/.test(wanted)) {
    for (let c = wanted.charCodeAt(0) + 1; c <= "P".charCodeAt(0); c++) {
      if (!taken.has(String.fromCharCode(c))) return String.fromCharCode(c);
    }
  }
  return firstFree(wanted.replace(/\d+$/, ""), taken, 2);
}

// ---- Moving

/** A turn and a move for a group of things: mirror left to right, then turn clockwise, then move. */
export interface Motion {
  mirror: boolean;
  rot: Rotation;
  dx: number;
  dy: number;
}
export const shift = (dx: number, dy: number): Motion => ({ mirror: false, rot: 0, dx, dy });

/** A turn or a mirror image around a point. */
export function around([cx, cy]: Point, turn: { mirror?: boolean; rot?: Rotation }): Motion {
  const m = { mirror: turn.mirror ?? false, rot: turn.rot ?? 0, dx: 0, dy: 0 };
  const [x, y] = movePoint(m, [cx, cy]);
  return { ...m, dx: cx - x, dy: cy - y };
}

export const movePoint = (m: Motion, p: Point): Point => place({ x: m.dx, y: m.dy, rot: m.rot, mirror: m.mirror }, p);

export function moveInstance(m: Motion, inst: Instance): Instance {
  const [x, y] = movePoint(m, [inst.x, inst.y]);
  // A mirror image of a clockwise turn is a counterclockwise one.
  const own = m.mirror ? 360 - inst.rot : inst.rot;
  return { ...inst, x, y, rot: ((own + m.rot) % 360) as Rotation, mirror: inst.mirror !== m.mirror };
}

const moveWire = (m: Motion, w: Wire): Wire => ({ points: w.points.map((p) => movePoint(m, p)) });
const moveLabel = (m: Motion, l: NetLabel): NetLabel => {
  const [x, y] = movePoint(m, [l.x, l.y]);
  return { ...l, x, y };
};

export function moveAll(m: Motion, s: SchematicView): SchematicView {
  return {
    instances: s.instances.map((i) => moveInstance(m, i)),
    wires: s.wires.map((w) => moveWire(m, w)),
    labels: s.labels.map((l) => moveLabel(m, l)),
  };
}

export interface Edited {
  schematic: SchematicView;
  selection: Selection;
}

/** Moves or turns what is selected. Wires that lead to it stretch. */
export function moveSelection(s: SchematicView, sel: Selection, m: Motion, find: Find): Edited {
  const instances = s.instances.map((i) => (sel.parts.has(i.id) ? moveInstance(m, i) : i));
  const moving = new Set<string>();
  const fixed = new Set<string>();
  for (const p of placedPins(s.instances, find)) (sel.parts.has(p.part) ? moving : fixed).add(pointKey(p.at));
  const wireEnds = new Set([...sel.wires].flatMap((w) => [s.wires[w]!.points[0]!, s.wires[w]!.points.at(-1)!]).map(pointKey));

  const { pins, boxes } = surroundings({ ...s, instances }, find);
  const wires = s.wires.map((w, i) => (sel.wires.has(i) ? moveWire(m, w) : w));
  /** Wires that move without changing shape. */
  const whole = new Set(sel.wires);
  s.wires.forEach((old, i) => {
    const selected = sel.wires.has(i);
    const ends = [old.points[0]!, old.points.at(-1)!] as const;
    const follows = ends.map((p) => {
      const k = pointKey(p);
      return !fixed.has(k) && (selected || moving.has(k) || wireEnds.has(k));
    });
    if (follows[0] && follows[1] && m.rot === 0 && !m.mirror) {
      wires[i] = moveWire(m, old);
      whole.add(i);
      return;
    }
    (["first", "last"] as const).forEach((end, e) => {
      const target = follows[e] ? movePoint(m, ends[e]!) : ends[e]!;
      const now = wires[i]!.points;
      if (samePoint(e === 0 ? now[0]! : now.at(-1)!, target)) return;
      const others = wires.filter((_, j) => j !== i);
      wires[i] = { points: stretchWire(now, end, target, { wires: others, pins, boxes }) };
    });
  });

  const labels = s.labels.map((l, i) => {
    const at: Point = [l.x, l.y];
    if (sel.labels.has(i) || moving.has(pointKey(at))) return moveLabel(m, l);
    // A label stays on its wire.
    const host = s.wires.findIndex((w) => onPath(at, w.points));
    if (host < 0) return l;
    if (whole.has(host)) at.splice(0, 2, ...movePoint(m, at));
    const [x, y] = nearestOnPath(at, wires[host]!.points);
    return { ...l, x, y };
  });

  const moved = repair(s, { instances, wires, labels }, find);
  return finish(moved, { parts: sel.parts, labels: sel.labels, wires: [...sel.wires].map((w) => wires[w]!) }, find);
}

/** Drags one straight piece of a wire sideways. */
export function moveWirePiece(s: SchematicView, wire: number, piece: number, by: number, find: Find): Edited {
  const points = s.wires[wire]!.points;
  const [a, b] = [points[piece]!, points[piece + 1]!];
  const slide = ([x, y]: Point): Point => (a[1] === b[1] ? [x, y + by] : [x + by, y]);
  const pins = placedPins(s.instances, find);
  const attached = (p: Point) =>
    pins.some((q) => samePoint(q.at, p)) || s.wires.some((w, i) => i !== wire && (samePoint(w.points[0]!, p) || samePoint(w.points.at(-1)!, p)));
  const before = points.slice(0, piece);
  const after = points.slice(piece + 2);
  if (piece === 0 && attached(a)) before.push(a);
  if (piece === points.length - 2 && attached(b)) after.unshift(b);
  const changed: Wire = { points: [...before, slide(a), slide(b), ...after] };
  const wires = s.wires.with(wire, changed);
  return finish(repair(s, { ...s, wires, labels: keepLabels(s.labels, points, changed.points) }, find), { ...noSelection(), wires: [changed] }, find);
}

/** Finds the loose wire end near a point: one that no pin and no other wire touches. */
export function looseEndAt(s: SchematicView, [x, y]: Point, find: Find): { wire: number; end: "first" | "last"; at: Point } | undefined {
  const pins = placedPins(s.instances, find);
  const ends = s.wires.flatMap(({ points }, wire) => [{ wire, end: "first" as const, at: points[0]! }, { wire, end: "last" as const, at: points.at(-1)! }]);
  return ends.find(({ at }) => Math.hypot(at[0] - x, at[1] - y) < 0.6 && !pins.some((p) => samePoint(p.at, at)) && ends.filter((e) => samePoint(e.at, at)).length === 1);
}

/** Drags one end of a wire to another place, where it connects to whatever is there. */
export function moveWireEnd(s: SchematicView, wire: number, end: "first" | "last", to: Point, find: Find): Edited {
  const { points } = s.wires[wire]!;
  const { pins, boxes } = surroundings(s, find);
  const changed: Wire = { points: stretchWire(points, end, to, { wires: s.wires.toSpliced(wire, 1), pins, boxes }) };
  return finish({ ...s, wires: s.wires.with(wire, changed), labels: keepLabels(s.labels, points, changed.points) }, { ...noSelection(), wires: [changed] }, find);
}

/** Moves the labels of a wire along when the wire changes shape. */
const keepLabels = (labels: readonly NetLabel[], old: readonly Point[], now: readonly Point[]): NetLabel[] =>
  labels.map((l) => {
    if (!onPath([l.x, l.y], old)) return l;
    const [x, y] = nearestOnPath([l.x, l.y], now);
    return { ...l, x, y };
  });

/** Tidies the result of a move and finds the selected wires again, since tidying renumbers them. */
function finish(s: SchematicView, sel: Omit<Selection, "wires"> & { wires: Wire[] }, find: Find): Edited {
  const schematic = tidy(s, find);
  const wires = new Set<number>();
  schematic.wires.forEach((w, i) => {
    const middle = halfway(w.points);
    if (sel.wires.some((old) => onPath(middle, old.points))) wires.add(i);
  });
  return { schematic, selection: { parts: new Set(sel.parts), labels: new Set(sel.labels), wires } };
}

const halfway = (points: readonly Point[]): Point => {
  const [a, b] = [points[0]!, points[1]!];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};

const connectAll = (s: SchematicView, find: Find) => connect({ format: 1, name: "", symbol: { shapes: [], pins: [] }, schematic: s }, find);

/** Adds wires wherever a change pulled apart pins that used to be connected. */
function repair(old: SchematicView, now: SchematicView, find: Find): SchematicView {
  const nets = (s: SchematicView) => connectAll(s, find).pinNets;
  let result = now;
  const groups = new Map<number, PlacedPin[]>();
  const oldNets = nets(old);
  for (const p of placedPins(now.instances, find)) {
    const net = oldNets.get(p.part)!.get(p.pin)!;
    groups.set(net, [...(groups.get(net) ?? []), p]);
  }
  let newNets = nets(result);
  const netOf = (p: PlacedPin) => newNets.get(p.part)!.get(p.pin)!;
  for (const pins of groups.values()) {
    for (;;) {
      const here = pins.filter((p) => netOf(p) === netOf(pins[0]!));
      const apart = pins.filter((p) => netOf(p) !== netOf(pins[0]!));
      if (apart.length === 0) break;
      let best: [PlacedPin, PlacedPin] = [here[0]!, apart[0]!];
      const distance = ([a, b]: [PlacedPin, PlacedPin]) => Math.abs(a.at[0] - b.at[0]) + Math.abs(a.at[1] - b.at[1]);
      for (const a of here) for (const b of apart) if (distance([a, b]) < distance(best)) best = [a, b];
      const points = routeWire(best[0].at, best[1].at, surroundings(result, find), best[0].direction, best[1].direction);
      result = { ...result, wires: [...result.wires, { points }] };
      newNets = nets(result);
    }
  }
  return result;
}

// ---- Adding and removing

export function addWire(s: SchematicView, points: Point[], find: Find): SchematicView {
  return tidy({ ...s, wires: [...s.wires, { points }] }, find);
}

export function deleteSelection(s: SchematicView, sel: Selection, find: Find): SchematicView {
  const labels = s.labels.filter((l, i) => {
    if (sel.labels.has(i)) return false;
    // A label goes when the last thing under it goes.
    const at: Point = [l.x, l.y];
    const hosts = s.wires.map((w, j) => (onPath(at, w.points) ? j : -1)).filter((j) => j >= 0);
    return hosts.length === 0 || hosts.some((j) => !sel.wires.has(j));
  });
  return tidy({ instances: s.instances.filter((i) => !sel.parts.has(i.id)), wires: s.wires.filter((_, i) => !sel.wires.has(i)), labels }, find);
}

/** Copies what is selected, for pasting. Wires that lead out of the selection are left behind. */
export function copySelection(s: SchematicView, sel: Selection): SchematicView {
  return {
    instances: s.instances.filter((i) => sel.parts.has(i.id)),
    wires: s.wires.filter((_, i) => sel.wires.has(i)),
    labels: s.labels.filter((_, i) => sel.labels.has(i)),
  };
}

/** Adds copied or new parts, renaming those whose name is taken. Selects what was added. */
export function insert(s: SchematicView, added: SchematicView, find: Find): Edited {
  let result = s;
  const parts = new Set<string>();
  for (const inst of added.instances) {
    const taken = new Set(result.instances.map((i) => i.id));
    const copy = { ...inst, params: { ...inst.params } };
    if (taken.has(copy.id)) copy.id = firstFree(copy.id.replace(/\d+$/, ""), taken);
    if (isPort(copy.of)) copy.params.name = freePortName(String(copy.params.name), result);
    parts.add(copy.id);
    result = { ...result, instances: [...result.instances, copy] };
  }
  const labels = new Set(added.labels.map((_, i) => s.labels.length + i));
  result = { ...result, wires: [...s.wires, ...added.wires], labels: [...s.labels, ...added.labels] };
  return finish(result, { parts, labels, wires: added.wires }, find);
}

/** Changes a part's name. Returns why not, if it can't. */
export function renamePart(s: SchematicView, id: string, name: string): SchematicView | string {
  const wanted = name.trim();
  if (wanted === "") return "A part needs a name.";
  if (wanted.includes("/")) return 'A name can\'t contain "/".';
  if (wanted !== id && s.instances.some((i) => i.id === wanted)) return `There is already a part called ${wanted}.`;
  return { ...s, instances: s.instances.map((i) => (i.id === id ? { ...i, id: wanted } : i)) };
}

/** True if placing `ref` inside `self` would make a component contain itself. */
export function wouldContainItself(ref: string, self: string, find: Find, seen = new Set<string>()): boolean {
  if (ref === self) return true;
  if (seen.has(ref)) return false;
  seen.add(ref);
  return (find(ref)?.schematic?.instances ?? []).some((i) => wouldContainItself(i.of, self, find, seen));
}

/** True if a change connected pins that used to be separate, more often than was `meant`. Only looks at parts that were there before. */
export function connectsMore(before: SchematicView, after: SchematicView, find: Find, meant = 0): boolean {
  const count = (s: SchematicView) => {
    const { pinNets } = connectAll(s, find);
    return new Set(before.instances.flatMap((i) => [...(pinNets.get(i.id)?.values() ?? [])])).size;
  };
  return count(after) < count(before) - meant;
}
