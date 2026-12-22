import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  flatten,
  generateSymbol, symbolOf,
  LibrarySet,
  loadLibrary,
  place,
  schematicPins,
  Simulator,
  type Component,
  type LibraryFile,
  type Netlist,
  type ParamValue,
  type SchematicView,
  type Value,
} from "../src/index.ts";

export function readFolder(folder: string): LibraryFile[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => {
      const full = join(f.parentPath, f.name);
      return { path: full.slice(folder.length + 1).replaceAll("\\", "/"), text: readFileSync(full, "utf8") };
    });
}

export const BUILTIN_FOLDER = join(import.meta.dirname, "..", "library", "builtin");

/** The built-in library, plus an empty library called "my". */
export function libraries(...mine: Component[]): LibrarySet {
  const set = new LibrarySet();
  set.add(loadLibrary("builtin", readFolder(BUILTIN_FOLDER)).library);
  set.add({ name: "my", entries: new Map(mine.map((component) => [component.name, { component, category: "" }])) });
  return set;
}

/** Part name, then the net on each pin, then parameters. A name without "/" is a built-in. */
export type Parts = Record<string, [of: string, pins: Record<string, string>, params?: Record<string, ParamValue>]>;

/** Makes a component from a list of parts, by putting a label on every pin. */
export function circuit(name: string, parts: Parts, libs = libraries()): Component {
  const schematic: SchematicView = { instances: [], wires: [], labels: [] };
  Object.entries(parts).forEach(([id, [part, nets, params = {}]], i) => {
    const of = part.includes("/") ? part : `builtin/${part}`;
    const at = { x: 0, y: 40 * i, rot: 0, mirror: false } as const;
    const symbol = symbolOf({ of, params }, (ref) => libs.find(ref))!;
    schematic.instances.push({ id, of, ...at, params });
    for (const [pin, net] of Object.entries(nets)) {
      const p = symbol.pins.find((s) => s.name === pin);
      if (!p) throw new Error(`${of} has no pin ${pin}`);
      const [x, y] = place(at, [p.x, p.y]);
      schematic.labels.push({ net, x, y });
    }
  });
  const component: Component = { format: 1, name, symbol: { shapes: [], pins: [] }, schematic };
  component.symbol = generateSymbol(name, schematicPins(component));
  return component;
}

export class Bench {
  readonly netlist: Netlist;
  readonly sim: Simulator;

  constructor(parts: Parts, libs = libraries(), random = Math.random) {
    this.netlist = flatten(circuit("bench", parts, libs), (ref) => libs.find(ref));
    this.sim = new Simulator(this.netlist, { random });
  }
  get(net: string): Value {
    const i = this.netlist.netNames.indexOf(net);
    if (i < 0) throw new Error(`no net ${net}`);
    return this.sim.values[i]!;
  }
  run(ns: number): this {
    this.sim.advanceTo(this.sim.time + ns);
    return this;
  }
  /** Sets toggles and lets the circuit settle. */
  set(values: Record<string, 0 | 1>, settle = 40): this {
    for (const [id, v] of Object.entries(values)) this.sim.toggle(id, v);
    return this.run(settle);
  }
  kinds(): string[] {
    return this.sim.activeWarnings().map((w) => w.kind).sort();
  }
}

/** Every combination of 0 and 1, counting up. */
export function combinations(n: number): (0 | 1)[][] {
  return Array.from({ length: 2 ** n }, (_, i) => Array.from({ length: n }, (_, b) => ((i >> (n - 1 - b)) & 1) as 0 | 1));
}
