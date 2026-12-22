/**
 * Works out what is connected in one schematic.
 *
 * Wires connect where an end or a corner of one touches any part of another, and where a pin
 * touches a wire or another pin. Two wires that only cross do not connect.
 */
import { symbolOf } from "../model/sized-symbols.ts";
import { simplify } from "../model/geometry.ts";
import { place } from "../model/symbol.ts";
import type { Component, Point, Problem } from "../model/types.ts";
import { UnionFind } from "./union-find.ts";

export interface Connectivity {
  /** The name of each net, from a label or a pin. Nets without one have an empty name. */
  netNames: string[];
  /** The net of each wire, in file order. */
  wireNets: number[];
  /** The net of each pin, by part id and then pin name. Parts that can't be found are left out. */
  pinNets: Map<string, Map<string, number>>;
  /** Where to draw a connection dot: every place where three or more lines meet. */
  junctions: Point[];
  problems: Problem[];
}

/** One straight piece of a wire. `from` and `to` run along the piece, in increasing order. */
interface Segment {
  wire: number;
  from: number;
  to: number;
}

const PORTS = new Set(["builtin/pin_in", "builtin/pin_out", "builtin/pin_inout"]);
const key = (x: number, y: number) => `${x},${y}`;

export function connect(component: Component, find: (ref: string) => Component | undefined): Connectivity {
  const { instances, wires, labels } = component.schematic ?? { instances: [], wires: [], labels: [] };
  const problems: Problem[] = [];
  const report = (severity: Problem["severity"], where: string, message: string) =>
    problems.push({ severity, where: `${component.name}: ${where}`, message });

  const uf = new UnionFind();
  const wireNodes = wires.map(() => uf.add());
  const rows = new Map<number, Segment[]>();
  const columns = new Map<number, Segment[]>();
  /** Places where touching means connecting, with the group each belongs to. */
  const contacts = new Map<string, { at: Point; node: number; pins: number }>();
  const contact = (at: Point) => {
    const k = key(...at);
    let c = contacts.get(k);
    if (!c) contacts.set(k, (c = { at, node: uf.add(), pins: 0 }));
    return c;
  };

  wires.forEach((wire, w) => {
    const points = simplify(wire.points);
    points.forEach((p) => contact(p));
    for (let i = 1; i < points.length; i++) {
      const [[x1, y1], [x2, y2]] = [points[i - 1]!, points[i]!];
      const horizontal = y1 === y2;
      const [index, at, a, b] = horizontal ? [rows, y1, x1, x2] : [columns, x1, y1, y2];
      if (!index.has(at)) index.set(at, []);
      index.get(at)!.push({ wire: w, from: Math.min(a, b), to: Math.max(a, b) });
    }
    // A wire of no length still connects whatever is at its one point.
    if (points.length === 1) uf.join(wireNodes[w]!, contact(points[0]!).node);
  });

  const pinNodes = new Map<string, Map<string, number>>();
  for (const inst of instances) {
    const symbol = symbolOf(inst, find);
    if (!symbol) {
      report("error", inst.id, `the component "${inst.of}" can't be found`);
      continue;
    }
    const nodes = new Map<string, number>();
    for (const pin of symbol.pins) {
      const c = contact(place(inst, [pin.x, pin.y]));
      c.pins++;
      nodes.set(pin.name, c.node);
    }
    pinNodes.set(inst.id, nodes);
  }

  const touching = (index: Map<number, Segment[]>, line: number, at: number) =>
    (index.get(line) ?? []).filter((s) => s.from <= at && at <= s.to);

  const junctions: Point[] = [];
  for (const c of contacts.values()) {
    const [x, y] = c.at;
    const across = touching(rows, y, x);
    const down = touching(columns, x, y);
    for (const s of [...across, ...down]) uf.join(c.node, wireNodes[s.wire]!);
    const arms = [across.some((s) => s.from < x), across.some((s) => s.to > x), down.some((s) => s.from < y), down.some((s) => s.to > y)];
    if (arms.filter(Boolean).length + c.pins >= 3) junctions.push([x, y]);
  }

  // Equal names connect. A pin's name counts as a label.
  const named = new Map<string, number>();
  const nameNode = (name: string, node: number) => {
    const other = named.get(name);
    if (other === undefined) named.set(name, node);
    else uf.join(other, node);
  };
  for (const inst of instances) {
    if (!PORTS.has(inst.of)) continue;
    const name = String(inst.params.name ?? "").trim();
    const node = pinNodes.get(inst.id)?.get("P");
    if (!name) report("error", inst.id, "this pin needs a name");
    else if (node !== undefined) nameNode(name, node);
  }
  for (const label of labels) {
    const at = contacts.get(key(label.x, label.y))?.node;
    const under = [...touching(rows, label.y, label.x), ...touching(columns, label.x, label.y)];
    const node = at ?? (under[0] && wireNodes[under[0].wire]);
    if (node === undefined) {
      report("warning", `label "${label.net}"`, "does nothing, because it isn't on a wire");
      continue;
    }
    if (at === undefined && new Set(under.map((s) => s.wire)).size > 1) {
      report("warning", `label "${label.net}"`, "is on a crossing of two wires. Move it onto one of them");
    }
    nameNode(label.net.trim(), node);
  }

  const groups = uf.groups();
  const netNames = new Array<string>(groups.count).fill("");
  for (const [name, node] of named) netNames[groups.of[node]!] ||= name;
  return {
    netNames,
    wireNets: wireNodes.map((n) => groups.of[n]!),
    pinNets: new Map([...pinNodes].map(([id, pins]) => [id, new Map([...pins].map(([p, n]) => [p, groups.of[n]!]))])),
    junctions,
    problems,
  };
}
