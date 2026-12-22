/** Reading, checking and writing component files. */
import { isParamName } from "./params.ts";
import {
  FORMAT_VERSION,
  type BuiltinInfo,
  type Component,
  type Instance,
  type NetLabel,
  type ParamDef,
  type ParamValue,
  type Point,
  type Problem,
  type SchematicView,
  type Shape,
  type SymbolPin,
  type SymbolView,
  type Wire,
} from "./types.ts";

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
/** Windows refuses to create files with these names. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** True if a component or library may have this name. It becomes a file or folder name. */
export function isValidName(name: string): boolean {
  return NAME.test(name) && !RESERVED.test(name) && name.length <= 100;
}

/** Library names are folder names, so they are less strict: "Lab 1 (copy)" is fine. */
export function isValidLibraryName(name: string): boolean {
  return /^[^\\/:*?"<>|\u0000-\u001f]+$/.test(name) && !/^\.|[. ]$|^ /.test(name) && !RESERVED.test(name) && name.length <= 200;
}

export function isColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** Splits "library/component". Returns undefined if it isn't one. */
export function splitRef(ref: string): [library: string, name: string] | undefined {
  const [library = "", name = "", ...rest] = ref.split("/");
  if (rest.length > 0 || !isValidName(name)) return undefined;
  return library === OWN_LIBRARY || isValidLibraryName(library) ? [library, name] : undefined;
}

/**
 * In files, a component refers to its own library as ".", as in "./my_nand2". A library then still
 * works after its folder is renamed or copied. In memory, references always have the real name.
 */
export const OWN_LIBRARY = ".";

export type ParseResult = { ok: true; component: Component } | { ok: false; problems: Problem[] };

type Obj = Record<string, unknown>;

/** Collects every problem in a file, so that a user can fix them all at once. */
class Checker {
  problems: Problem[] = [];

  fail(where: string, message: string): void {
    this.problems.push({ severity: "error", where, message });
  }
  obj(v: unknown, where: string): Obj {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Obj;
    this.fail(where, "should be an object { }");
    return {};
  }
  list<T>(v: unknown, where: string, read: (item: unknown, where: string) => T): T[] {
    if (!Array.isArray(v)) {
      this.fail(where, "should be a list [ ]");
      return [];
    }
    return v.map((item, i) => read(item, `${where}[${i}]`));
  }
  str(v: unknown, where: string): string {
    if (typeof v === "string") return v;
    this.fail(where, "should be text");
    return "";
  }
  filled(v: unknown, where: string): string {
    const s = this.str(v, where);
    if (typeof v === "string" && s.trim() === "") this.fail(where, "should not be empty");
    return s;
  }
  num(v: unknown, where: string): number {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    this.fail(where, "should be a number");
    return 0;
  }
  positive(v: unknown, where: string): number {
    const n = this.num(v, where);
    if (typeof v === "number" && n <= 0) this.fail(where, "should be greater than 0");
    return n;
  }
  grid(v: unknown, where: string): number {
    // Tools that go through every grid line between two places would take forever on a huge sheet.
    if (Number.isInteger(v) && Math.abs(v as number) <= 100_000) return v as number;
    this.fail(where, "should be a whole number of grid units, up to 100000");
    return 0;
  }
  oneOf<T>(v: unknown, allowed: readonly T[], where: string): T {
    if (allowed.includes(v as T)) return v as T;
    this.fail(where, `should be one of: ${allowed.join(", ")}`);
    return allowed[0]!;
  }
}

function readPoint(c: Checker, v: unknown, where: string, onGrid: boolean): Point {
  if (!Array.isArray(v) || v.length !== 2) {
    c.fail(where, "should be a point [x, y]");
    return [0, 0];
  }
  const read = onGrid ? c.grid.bind(c) : c.num.bind(c);
  return [read(v[0], `${where}[0]`), read(v[1], `${where}[1]`)];
}

function readShape(c: Checker, v: unknown, where: string): Shape {
  const o = c.obj(v, where);
  const n = (key: string) => c.num(o[key], `${where}.${key}`);
  const pos = (key: string) => c.positive(o[key], `${where}.${key}`);
  const type = c.oneOf(o.type, ["line", "rect", "circle", "arc", "text"] as const, `${where}.type`);
  // The other fields can't be checked without knowing the type.
  if (type !== o.type) return { type: "line", points: [] };
  switch (type) {
    case "line": {
      const points = c.list(o.points, `${where}.points`, (p, w) => readPoint(c, p, w, false));
      if (Array.isArray(o.points) && points.length < 2) c.fail(`${where}.points`, "needs at least two points");
      return { type, points };
    }
    case "rect":
      return { type, x: n("x"), y: n("y"), w: pos("w"), h: pos("h"), ...(o.corner !== undefined && { corner: pos("corner") }) };
    case "circle":
      return { type, x: n("x"), y: n("y"), r: pos("r") };
    case "arc":
      return { type, x: n("x"), y: n("y"), r: pos("r"), start: n("start"), end: n("end") };
    case "text": {
      const shape: Shape = { type, x: n("x"), y: n("y"), text: c.str(o.text, `${where}.text`) };
      if (o.size !== undefined) shape.size = pos("size");
      if (o.align !== undefined) shape.align = c.oneOf(o.align, ["left", "center", "right"] as const, `${where}.align`);
      return shape;
    }
  }
}

function readSymbol(c: Checker, v: unknown): SymbolView {
  const o = c.obj(v, "symbol");
  const shapes = c.list(o.shapes, "symbol.shapes", (s, w) => readShape(c, s, w));
  const names = new Set<string>();
  const places = new Set<string>();
  const pins = c.list(o.pins, "symbol.pins", (p, w): SymbolPin => {
    const pin = c.obj(p, w);
    const name = c.filled(pin.name, `${w}.name`);
    const x = c.grid(pin.x, `${w}.x`);
    const y = c.grid(pin.y, `${w}.y`);
    if (names.has(name)) c.fail(`${w}.name`, `there is already a pin called "${name}"`);
    if (places.has(`${x},${y}`)) c.fail(w, `pin "${name}" is on top of another pin`);
    names.add(name);
    places.add(`${x},${y}`);
    return { name, dir: c.oneOf(pin.dir, ["in", "out", "inout"] as const, `${w}.dir`), x, y };
  });
  return { shapes, pins };
}

function readParamValue(c: Checker, v: unknown, where: string): ParamValue {
  if (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) return v;
  c.fail(where, "should be a number or text");
  return 0;
}

function readInstance(c: Checker, v: unknown, w: string, ids: Set<string>): Instance {
  const o = c.obj(v, w);
  const id = c.filled(o.id, `${w}.id`);
  if (id.includes("/")) c.fail(`${w}.id`, 'should not contain "/"');
  if (ids.has(id)) c.fail(`${w}.id`, `there is already a part called "${id}"`);
  ids.add(id);
  const of = c.str(o.of, `${w}.of`);
  if (typeof o.of === "string" && !splitRef(of)) {
    c.fail(`${w}.of`, 'should look like "library/component", or "./component" for the same library');
  }
  const params: [string, ParamValue][] = Object.entries(o.params === undefined ? {} : c.obj(o.params, `${w}.params`)).map(
    ([k, p]) => [k, readParamValue(c, p, `${w}.params.${k}`)],
  );
  return {
    id,
    of,
    x: c.grid(o.x, `${w}.x`),
    y: c.grid(o.y, `${w}.y`),
    rot: o.rot === undefined ? 0 : c.oneOf(o.rot, [0, 90, 180, 270] as const, `${w}.rot`),
    mirror: o.mirror === undefined ? false : c.oneOf(o.mirror, [false, true] as const, `${w}.mirror`),
    params: Object.fromEntries(params),
  };
}

function readSchematic(c: Checker, v: unknown): SchematicView {
  const o = c.obj(v, "schematic");
  const ids = new Set<string>();
  return {
    instances: c.list(o.instances, "schematic.instances", (i, w) => readInstance(c, i, w, ids)),
    wires: c.list(o.wires, "schematic.wires", (item, w): Wire => {
      const wire = c.obj(item, w);
      const points = c.list(wire.points, `${w}.points`, (p, pw) => readPoint(c, p, pw, true));
      if (Array.isArray(wire.points) && points.length < 2) c.fail(`${w}.points`, "needs at least two points");
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1]!, points[i]!];
        if (a[0] !== b[0] && a[1] !== b[1]) c.fail(`${w}.points[${i}]`, "wires must run straight across or straight down");
      }
      return { points };
    }),
    labels: c.list(o.labels ?? [], "schematic.labels", (item, w): NetLabel => {
      const label = c.obj(item, w);
      return { net: c.filled(label.net, `${w}.net`), x: c.grid(label.x, `${w}.x`), y: c.grid(label.y, `${w}.y`) };
    }),
  };
}

/** `own` is for the parameters of a component with a schematic, which are always numbers. */
function readParamDef(c: Checker, v: unknown, w: string, own: boolean): ParamDef {
  const p = c.obj(v, w);
  const types = ["number", "integer", ...(own ? [] : (["text", "color", "choice", "switch"] as const))] as const;
  const def: ParamDef = {
    name: c.filled(p.name, `${w}.name`),
    type: c.oneOf(p.type, types, `${w}.type`),
    default: own ? c.num(p.default, `${w}.default`) : readParamValue(c, p.default, `${w}.default`),
  };
  if (own && def.name && !isParamName(def.name)) c.fail(`${w}.name`, "should be letters, digits and _, and not start with a digit");
  if (def.type === "choice") def.options = c.list(p.options, `${w}.options`, (item, iw) => c.filled(item, iw));
  if (p.min !== undefined) def.min = c.num(p.min, `${w}.min`);
  if (p.max !== undefined) def.max = c.num(p.max, `${w}.max`);
  if (p.unit !== undefined) def.unit = c.str(p.unit, `${w}.unit`);
  if (p.unless !== undefined && !own) def.unless = c.filled(p.unless, `${w}.unless`);
  return def;
}

function readBuiltin(c: Checker, v: unknown): BuiltinInfo {
  const o = c.obj(v, "builtin");
  return {
    kind: c.filled(o.kind, "builtin.kind"),
    params: c.list(o.params ?? [], "builtin.params", (item, w) => readParamDef(c, item, w, false)),
  };
}

/** Reads one component file. Never throws: a bad file comes back as a list of problems. */
export function parseComponent(text: string): ParseResult {
  const c = new Checker();
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    c.fail("file", `is not valid JSON (${(e as Error).message})`);
    return { ok: false, problems: c.problems };
  }
  return readComponent(data);
}

/** The same for a file that is no longer text. */
export function readComponent(data: unknown): ParseResult {
  const c = new Checker();
  const o = c.obj(data, "file");
  if (c.problems.length > 0) return { ok: false, problems: c.problems };
  if (typeof o.format === "number" && o.format > FORMAT_VERSION) {
    c.fail("format", "this file was made by a newer version of No Frills Logic Simulator");
    return { ok: false, problems: c.problems };
  }
  c.oneOf(o.format, [FORMAT_VERSION], "format");
  const name = c.str(o.name, "name");
  if (typeof o.name === "string" && !isValidName(name)) {
    c.fail("name", `"${name}" can't be used as a name. Use letters, digits, _ and -`);
  }
  const component: Component = { format: FORMAT_VERSION, name, symbol: readSymbol(c, o.symbol) };
  if (o.description !== undefined) component.description = c.str(o.description, "description");
  if (o.schematic !== undefined) component.schematic = readSchematic(c, o.schematic);
  if (o.params !== undefined && o.builtin === undefined) {
    const names = new Set<string>();
    const params = c.list(o.params, "params", (item, w) => {
      const def = readParamDef(c, item, w, true);
      if (names.has(def.name)) c.fail(`${w}.name`, `there is already a parameter called "${def.name}"`);
      names.add(def.name);
      return def;
    });
    if (params.length) component.params = params;
  }
  if (o.builtin !== undefined) component.builtin = readBuiltin(c, o.builtin);
  if ((o.schematic === undefined) === (o.builtin === undefined)) {
    c.fail("file", "needs either a schematic or a built-in behavior, and not both");
  }
  return c.problems.length > 0 ? { ok: false, problems: c.problems } : { ok: true, component };
}

/** Like JSON.stringify, on one line with a space after each comma and colon. */
function row(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(row).join(", ")}]`;
  if (typeof v !== "object" || v === null) return JSON.stringify(v);
  const fields = Object.entries(v).filter(([, value]) => value !== undefined);
  return fields.length === 0 ? "{}" : `{ ${fields.map(([k, value]) => `${JSON.stringify(k)}: ${row(value)}`).join(", ")} }`;
}

/**
 * Writes a component as text. Each pin, part and wire is on its own line, so files are easy to
 * read and to compare. The same component always gives the same text.
 */
export function serializeComponent(comp: Component): string {
  const rows = (items: unknown[], indent: string) =>
    items.length === 0 ? "[]" : `[\n${items.map((i) => `${indent}  ${row(i)}`).join(",\n")}\n${indent}]`;

  const { symbol, schematic, builtin, params } = comp;
  const parts = [`  "format": ${comp.format}`, `  "name": ${JSON.stringify(comp.name)}`];
  if (comp.description !== undefined) parts.push(`  "description": ${JSON.stringify(comp.description)}`);
  if (params?.length) parts.push(`  "params": ${rows(params, "  ")}`);
  if (builtin) {
    parts.push(`  "builtin": {\n    "kind": ${JSON.stringify(builtin.kind)},\n    "params": ${rows(builtin.params, "    ")}\n  }`);
  }
  parts.push(`  "symbol": {\n    "shapes": ${rows(symbol.shapes, "    ")},\n    "pins": ${rows(symbol.pins, "    ")}\n  }`);
  if (schematic) {
    parts.push(
      `  "schematic": {\n    "instances": ${rows(schematic.instances, "    ")},\n` +
        `    "wires": ${rows(schematic.wires, "    ")},\n    "labels": ${rows(schematic.labels, "    ")}\n  }`,
    );
  }
  return `{\n${parts.join(",\n")}\n}\n`;
}
