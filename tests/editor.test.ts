import { describe, expect, test } from "vitest";
import {
  addShape, addWire, arcThrough, around, checkPins, connect, copySelection, deleteSelection, distanceTo, EMPTY, generateSymbol, handles, insert, isGenerated, lampColor, loadLibrary, looseEndAt, componentFile, moveHandle, moveInstance, moveInSymbol, movePoint, moveSelection, moveWireEnd, moveWirePiece,
  newInstance, noSelection, onPath, PALETTE, parseComponent, place, pinsOverlap, placedPins, pointKey, renamePart, routeWire, SchematicDocument, serializeComponent, shift, simplify, surroundings, tidyWires, wouldContainItself,
  type Component, type Point, type Rotation, type SchematicView, type Selection, type Shape, type SymbolView, type Wire,
} from "../src/index.ts";
import { circuit, libraries } from "./helpers.ts";

const libs = libraries();
const find = (ref: string) => libs.find(ref);
const asComponent = (schematic: SchematicView): Component => ({ format: 1, name: "t", symbol: { shapes: [], pins: [] }, schematic });
const select = (parts: string[], wires: number[] = [], labels: number[] = []): Selection => ({ parts: new Set(parts), wires: new Set(wires), labels: new Set(labels) });

/** A repeatable source of random numbers. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { int, of: <T>(list: readonly T[]): T => list[int(0, list.length - 1)]! };
}

/** Which pins are connected, as a list of groups. */
function pinGroups(s: SchematicView): Map<string, number> {
  const groups = new Map<string, number>();
  for (const [part, pins] of connect(asComponent(s), find).pinNets) for (const [pin, net] of pins) groups.set(`${part}.${pin}`, net);
  return groups;
}
/** Pairs of pins that were connected before and are not any more. */
function broken(before: SchematicView, after: SchematicView): string[] {
  const [a, b] = [pinGroups(before), pinGroups(after)];
  const first = new Map<number, string>();
  const lost: string[] = [];
  for (const [pin, net] of a) {
    if (!first.has(net)) first.set(net, pin);
    else if (b.get(pin) !== b.get(first.get(net)!)) lost.push(`${first.get(net)} - ${pin}`);
  }
  return lost;
}

/** Parts in a loose grid, so that they don't touch, and wires between random pins. */
function randomSchematic(r: ReturnType<typeof random>): SchematicView {
  let s = EMPTY;
  const kinds = ["nand2", "not", "dff", "nmos", "pmos", "mux2", "toggle", "lamp", "vdd", "gnd", "and4"];
  for (let i = 0; i < r.int(2, 8); i++) {
    const inst = { ...newInstance(`builtin/${r.of(kinds)}`, s), x: 16 * (i % 3) + r.int(0, 3), y: 16 * Math.floor(i / 3) + r.int(0, 3), rot: r.of([0, 90, 180, 270] as Rotation[]), mirror: r.of([true, false]) };
    s = { ...s, instances: [...s.instances, inst] };
  }
  const pins = placedPins(s.instances, find);
  for (let i = 0; i < r.int(1, 8); i++) {
    const [a, b] = [r.of(pins), r.of(pins)];
    if (a !== b) s = addWire(s, routeWire(a.at, b.at, surroundings(s, find), a.direction, b.direction), find);
  }
  return s;
}

describe("wires", () => {
  test("tidying never changes what is connected, and doing it twice changes nothing", () => {
    for (let seed = 0; seed < 400; seed++) {
      const r = random(seed);
      const wires: Wire[] = Array.from({ length: r.int(1, 8) }, () => {
        const points: Point[] = [[r.int(0, 8), r.int(0, 8)]];
        for (let i = 0; i < r.int(1, 4); i++) {
          const [x, y] = points.at(-1)!;
          points.push(r.int(0, 1) ? [r.int(0, 8), y] : [x, r.int(0, 8)]);
        }
        return { points };
      });
      // Lamps have one pin, at their origin, so they show what each point is connected to.
      const spots = new Map(Array.from({ length: 6 }, () => [r.int(0, 8), r.int(0, 8)] as Point).map((p) => [pointKey(p), p]));
      const instances = [...spots.values()].map(([x, y], i) => ({ id: `L${i}`, of: "builtin/lamp", x, y, rot: 0 as const, mirror: false, params: {} }));
      const tidied = tidyWires(wires, [...spots.values()]);
      const groups = (w: Wire[]) => [...pinGroups({ instances, wires: w, labels: [] }).values()];
      const pattern = (g: number[]) => g.map((n) => g.indexOf(n));
      expect(pattern(groups(tidied)), `seed ${seed}`).toEqual(pattern(groups(wires)));
      const again = tidyWires(tidied, [...spots.values()]);
      expect(again.length).toBe(tidied.length);
      // Tidy wires touch other things only at their ends.
      tidied.forEach(({ points }, i) => {
        const inner = points.slice(1, -1);
        for (const [j, other] of tidied.entries()) {
          if (i === j) continue;
          for (const p of inner) expect(onPath(p, other.points), `seed ${seed}`).toBe(false);
        }
      });
    }
  });

  test("a wire can be deleted between two junctions", () => {
    const s = addWire(addWire({ ...EMPTY }, [[0, 0], [10, 0]], find), [[5, 0], [5, 5]], find);
    expect(s.wires.map((w) => w.points)).toEqual([[[0, 0], [5, 0]], [[5, 0], [10, 0]], [[5, 0], [5, 5]]]);
    // With the branch gone, the two halves are one wire again.
    expect(deleteSelection(s, select([], [2]), find).wires).toEqual([{ points: [[0, 0], [10, 0]] }]);
  });

  test("a new wire doesn't run over pins it isn't meant for", () => {
    const pins: Point[] = [[5, 0], [10, 3]];
    const path = routeWire([0, 0], [10, 6], { wires: [], pins, boxes: [] });
    expect(pins.some((p) => onPath(p, path))).toBe(false);
    expect([path[0], path.at(-1)]).toEqual([[0, 0], [10, 6]]);
    const straight = routeWire([0, 0], [0, 10], { wires: [], pins: [[0, 5]], boxes: [] });
    expect(onPath([0, 5], straight)).toBe(false);
  });
});

describe("moving", () => {
  test("no move, turn or mirror ever breaks a connection", () => {
    let moves = 0;
    let shorts = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = random(seed);
      let s = randomSchematic(r);
      for (let i = 0; i < 6; i++) {
        const parts = s.instances.filter(() => r.int(0, 2) === 0).map((p) => p.id);
        const wires = s.wires.map((_, w) => w).filter(() => r.int(0, 4) === 0);
        const m = r.int(0, 2) ? shift(r.int(-6, 6), r.int(-6, 6)) : around([r.int(0, 30), r.int(0, 30)], { rot: 90, mirror: r.of([true, false]) });
        const next = moveSelection(s, select(parts, wires), m, find).schematic;
        expect(broken(s, next), `seed ${seed} step ${i}`).toEqual([]);
        for (const w of next.wires) expect(simplify(w.points)).toEqual(w.points);
        expect(parseComponent(componentFile(asComponent(next), "my")).ok, `seed ${seed}`).toBe(true);
        moves++;
        if (new Set(pinGroups(next).values()).size < new Set(pinGroups(s).values()).size) shorts++;
        s = next;
      }
    }
    console.log(`${moves} moves, ${shorts} connected something new`);
  });

  test("dragging a piece of a wire never breaks a connection", () => {
    for (let seed = 0; seed < 300; seed++) {
      const r = random(seed);
      const s = randomSchematic(r);
      if (s.wires.length === 0) continue;
      const wire = r.int(0, s.wires.length - 1);
      const next = moveWirePiece(s, wire, r.int(0, s.wires[wire]!.points.length - 2), r.int(-5, 5), find).schematic;
      expect(broken(s, next), `seed ${seed}`).toEqual([]);
    }
  });

  test("a wire keeps its shape when a part moves", () => {
    let s = insert(EMPTY, { ...EMPTY, instances: [{ ...newInstance("builtin/not", EMPTY), x: 0, y: 0 }] }, find).schematic;
    s = insert(s, { ...EMPTY, instances: [{ ...newInstance("builtin/not", s), x: 20, y: 6 }] }, find).schematic;
    s = addWire(s, [[3, 0], [10, 0], [10, 6], [17, 6]], find);
    const moved = moveSelection(s, select(["U2"]), shift(2, 3), find).schematic;
    expect(moved.wires).toEqual([{ points: [[3, 0], [10, 0], [10, 9], [19, 9]] }]);
  });

  test("pulling apart two pins that touch puts a wire between them", () => {
    const at = (id: string, of: string, x: number) => ({ id, of: `builtin/${of}`, x, y: 0, rot: 0 as const, mirror: false, params: {} });
    const s = { ...EMPTY, instances: [at("V", "vdd", 3), at("U", "not", 6)] };
    const moved = moveSelection(s, select(["U"]), shift(4, 0), find).schematic;
    expect(moved.wires).toEqual([{ points: [[3, 0], [7, 0]] }]);
  });

  test("a label stays on its wire", () => {
    const at = (id: string, x: number) => ({ id, of: "builtin/not", x, y: 0, rot: 0 as const, mirror: false, params: {} });
    const s: SchematicView = { instances: [at("U1", 0), at("U2", 20)], wires: [{ points: [[3, 0], [17, 0]] }], labels: [{ net: "n", x: 10, y: 0 }] };
    for (const parts of [["U1"], ["U2"], ["U1", "U2"]]) {
      const { schematic } = moveSelection(s, select(parts), shift(1, 5), find);
      const { x, y } = schematic.labels[0]!;
      expect(schematic.wires.some((w) => onPath([x, y], w.points)), parts.join()).toBe(true);
      expect(connect(asComponent(schematic), find).problems).toEqual([]);
    }
  });

  test("turning a part agrees with turning its pins", () => {
    for (const rot of [0, 90, 180, 270] as Rotation[]) for (const mirror of [false, true]) for (const own of [0, 90, 180, 270] as Rotation[]) for (const ownMirror of [false, true]) {
      const inst = { id: "U", of: "x/y", x: 3, y: -2, rot: own, mirror: ownMirror, params: {} };
      const m = { rot, mirror, dx: 5, dy: 7 };
      expect(place(moveInstance(m, inst), [2, 1])).toEqual(movePoint(m, place(inst, [2, 1])));
    }
  });
});

describe("adding and copying", () => {
  test("pasted parts get new names and keep their wires", () => {
    let s = insert(EMPTY, { ...EMPTY, instances: [newInstance("builtin/pin_in", EMPTY)] }, find).schematic;
    s = insert(s, { ...EMPTY, instances: [{ ...newInstance("builtin/not", s), x: 10 }] }, find).schematic;
    s = addWire(s, [[0, 0], [7, 0]], find);
    const copied = copySelection(s, select(["P1", "U1"], [0]));
    const pasted = insert(s, { ...copied, instances: copied.instances.map((i) => ({ ...i, y: 20 })), wires: [{ points: [[0, 20], [7, 20]] }] }, find);
    expect([...pasted.selection.parts]).toEqual(["P2", "U2"]);
    expect(pasted.selection.wires.size).toBe(1);
    expect(pasted.schematic.instances.map((i) => i.params.name)).toEqual(["A", undefined, "B", undefined]);
    const groups = pinGroups(pasted.schematic);
    expect(groups.get("P2.P")).toBe(groups.get("U2.A"));
    expect(groups.get("P2.P")).not.toBe(groups.get("P1.P"));
  });

  test("each probe gets a color of its own", () => {
    let s = EMPTY;
    for (let i = 0; i < PALETTE.length; i++) s = insert(s, { ...EMPTY, instances: [{ ...newInstance(`builtin/${i % 2 ? "bus" : "wave"}_probe`, s), y: 10 * i }] }, find).schematic;
    expect(new Set(s.instances.map((i) => i.params.color)).size).toBe(PALETTE.length);
  });

  test("a part dropped on a wire connects to it", () => {
    const s = addWire(EMPTY, [[0, 0], [10, 0]], find);
    const next = insert(s, { ...EMPTY, instances: [{ ...newInstance("builtin/lamp", s), x: 5 }] }, find).schematic;
    expect(next.wires).toHaveLength(2);
  });

  test("names must be unique", () => {
    const s = { ...EMPTY, instances: [newInstance("builtin/not", EMPTY)] };
    const two = insert(s, s, find).schematic;
    expect(renamePart(two, "U1", "U2")).toContain("already");
    expect(renamePart(two, "U1", " ")).toBeTypeOf("string");
    expect(renamePart(two, "U1", "a/b")).toBeTypeOf("string");
    expect((renamePart(two, "U1", "inv") as SchematicView).instances[0]!.id).toBe("inv");
  });

  test("a component can't be placed inside itself, directly or not", () => {
    const a = circuit("a", { U: ["not", {}] });
    const b = circuit("b", { U: ["my/a", {}] }, libraries(a));
    const all = libraries(a, b);
    const look = (r: string) => all.find(r);
    expect(wouldContainItself("my/b", "my/a", look)).toBe(true);
    expect(wouldContainItself("my/a", "my/b", look)).toBe(false);
  });
});

describe("documents", () => {
  const port = (kind: string, s: SchematicView, y: number) => insert(s, { ...EMPTY, instances: [{ ...newInstance(`builtin/${kind}`, s), y }] }, find).schematic;

  test("undo and redo, and knowing when there is something to save", () => {
    const doc = SchematicDocument.blank("x", find);
    expect(doc.changed).toBe(false);
    doc.edit(port("pin_in", doc.schematic, 0));
    expect([doc.changed, doc.canUndo, doc.canRedo]).toEqual([true, true, false]);
    doc.undo();
    expect([doc.changed, doc.canUndo, doc.canRedo]).toEqual([false, false, true]);
    doc.redo();
    expect(doc.schematic.instances).toHaveLength(1);
    doc.markSaved(doc.asNamed("y"), "my", "");
    expect([doc.changed, doc.ref]).toEqual([false, "my/y"]);
    expect(doc.component.symbol.shapes.some((s) => s.type === "text" && s.text === "y")).toBe(true);
  });

  test.each(["x", "y"])("a change made while the file is being written stays, saved as %s", (name) => {
    const doc = SchematicDocument.blank("x", find);
    doc.edit(port("pin_in", doc.schematic, 0));
    const from = doc.component;
    const written = doc.asNamed(name);
    doc.edit(port("pin_out", doc.schematic, 20));
    doc.markSaved(written, "my", "", from);
    expect([doc.name, doc.changed, doc.schematic.instances.length]).toEqual([name, true, 2]);
    doc.undo();
    expect([doc.name, doc.changed, doc.schematic.instances.length]).toEqual([name, false, 1]);
  });

  test("the generated symbol follows the ports without reordering the old ones", () => {
    const doc = SchematicDocument.blank("x", find);
    doc.edit(port("pin_in", doc.schematic, 10));
    doc.edit(port("pin_out", doc.schematic, 20));
    const before = doc.component.symbol.pins;
    doc.edit(port("pin_in", doc.schematic, 0));
    const pins = doc.component.symbol.pins;
    expect(pins.map((p) => p.name)).toEqual(["A", "B", "Y"]);
    expect(pins.find((p) => p.name === "A")).toEqual(before.find((p) => p.name === "A"));
  });

  test("a hand-made symbol keeps its drawing and gets the new pins", () => {
    const c = circuit("c", { P1: ["pin_in", {}, { name: "A" }] });
    c.symbol.shapes.push({ type: "circle", x: 0, y: 0, r: 1 });
    const doc = new SchematicDocument(c, find, "my");
    doc.edit(port("pin_out", doc.schematic, 50));
    const { shapes, pins } = doc.component.symbol;
    expect(shapes.slice(0, c.symbol.shapes.length)).toEqual(c.symbol.shapes);
    expect(pins.slice(0, 1)).toEqual(c.symbol.pins);
    expect(pins[1]).toMatchObject({ name: "Y", dir: "out", x: 5 });
    expect(checkPins(doc.component)).toEqual([]);
  });

  test("renaming a pin keeps its place, in a generated symbol and in a hand-made one", () => {
    const rename = (s: SchematicView, from: string, to: string): SchematicView => ({ ...s, instances: s.instances.map((i) => (i.params.name === from ? { ...i, params: { name: to } } : i)) });
    for (const custom of [false, true]) {
      const c = circuit("c", { P1: ["pin_in", {}, { name: "A" }], P2: ["pin_in", {}, { name: "B" }] });
      if (custom) c.symbol.shapes.push({ type: "circle", x: 0, y: 0, r: 1 });
      const doc = new SchematicDocument(c, find, "my");
      doc.edit(rename(doc.schematic, "A", "D"));
      expect(doc.component.symbol.pins).toEqual(c.symbol.pins.map((p) => (p.name === "A" ? { ...p, name: "D" } : p)));
      expect(doc.component.symbol.shapes).toContainEqual(expect.objectContaining({ type: "text", text: "D" }));
      expect(doc.component.symbol.shapes).not.toContainEqual(expect.objectContaining({ type: "text", text: "A" }));
    }
  });

  test("deleting a pin removes its line and its name from a hand-made symbol", () => {
    const c = circuit("c", { P1: ["pin_in", {}, { name: "A" }], P2: ["pin_out", {}, { name: "Y" }] });
    c.symbol.shapes.push({ type: "circle", x: 2, y: 1, r: 1 });
    const doc = new SchematicDocument(c, find, "my");
    doc.edit(deleteSelection(doc.schematic, { ...noSelection(), parts: new Set(["P2"]) }, find));
    expect(doc.component.symbol.pins.map((p) => p.name)).toEqual(["A"]);
    expect(doc.component.symbol.shapes).toHaveLength(c.symbol.shapes.length - 2);
  });

  test("a component without pins still gets a box, so that it can be seen", () => {
    const doc = SchematicDocument.blank("x", find);
    doc.edit(port("lamp", doc.schematic, 0));
    expect(doc.component.symbol).toEqual(generateSymbol("x", []));
  });

  test("symbol changes can be undone", () => {
    const doc = SchematicDocument.blank("x", find);
    doc.editSymbol(addShape(doc.component.symbol, { type: "circle", x: 0, y: 0, r: 1 }).symbol);
    expect(isGenerated("x", doc.component.symbol)).toBe(false);
    doc.undo();
    expect(doc.component.symbol.shapes).toEqual([]);
  });
});

describe("symbols", () => {
  const box = generateSymbol("x", [{ name: "A", dir: "in" }, { name: "Y", dir: "out" }]);
  const lineAt = (s: SymbolView, name: string) => {
    const pin = s.pins.find((p) => p.name === name)!;
    return s.shapes.find((l) => l.type === "line" && l.points.some(([x, y]) => x === pin.x && y === pin.y));
  };

  test("a pin takes its line and name along, and stretches the line when it is pulled out", () => {
    const pins = new Set(["A"]);
    const down = moveInSymbol(box, { shapes: new Set(), pins }, 0, 2);
    expect(lineAt(down, "A")).toEqual({ type: "line", points: [[-1, 3], [0, 3]] });
    expect(down.shapes).toContainEqual(expect.objectContaining({ text: "A", x: 0.3, y: 3 }));
    const out = moveInSymbol(box, { shapes: new Set(), pins }, -2, 0);
    expect(lineAt(out, "A")).toEqual({ type: "line", points: [[-3, 1], [0, 1]] });
    expect(out.shapes).toContainEqual(expect.objectContaining({ text: "A", x: 0.3, y: 1 }));
  });

  test("moving everything keeps the drawing the same", () => {
    const all = { shapes: new Set(box.shapes.keys()), pins: new Set(["A", "Y"]) };
    const there = moveInSymbol(box, all, 3, -2);
    expect(there.pins[0]).toMatchObject({ x: 2, y: -1 });
    expect(moveInSymbol(there, all, -3, 2)).toEqual(box);
  });

  test("two pins in one place are noticed", () => {
    const { x, y } = box.pins[1]!;
    const { x: ax, y: ay } = box.pins[0]!;
    expect(pinsOverlap(box)).toBe(false);
    expect(pinsOverlap(moveInSymbol(box, { shapes: new Set(), pins: new Set(["A"]) }, x - ax, y - ay))).toBe(true);
  });

  test("an arc goes through its three points, from either side", () => {
    for (const [a, b, c] of [[[0, 0], [0, 4], [2, 2]], [[0, 0], [0, 4], [-2, 2]], [[0, 0], [4, 0], [2, -0.5]], [[1, 1], [5, 3], [5, 0]]] as [Point, Point, Point][]) {
      const arc = arcThrough(a, b, c);
      expect(arc.type).toBe("arc");
      for (const p of [a, b, c]) expect(distanceTo(arc, p)).toBeLessThan(0.02);
      const [start, , end] = handles(arc);
      expect([a, b].every((p) => [start!, end!].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01))).toBe(true);
    }
    expect(arcThrough([0, 0], [4, 0], [2, 0]).type).toBe("line");
  });

  test("dragging a handle reshapes", () => {
    expect(moveHandle({ type: "rect", x: 0, y: 0, w: 4, h: 2 }, 0, [6, 5])).toEqual({ type: "rect", x: 4, y: 2, w: 2, h: 3 });
    expect(moveHandle({ type: "circle", x: 0, y: 0, r: 1 }, 0, [0, 3])).toMatchObject({ r: 3 });
    expect(moveHandle({ type: "line", points: [[0, 0], [1, 0], [1, 1]] }, 1, [2, 0])).toEqual({ type: "line", points: [[0, 0], [2, 0], [1, 1]] });
  });

  test("every kind of shape survives being written to a file and read back", () => {
    const shapes: Shape[] = [arcThrough([0, 0], [0, 4], [2, 2]), { type: "circle", x: 1, y: 1, r: 0.5 }, { type: "line", points: [[0, 0], [1.5, 2]] }, { type: "text", x: 0, y: 0, text: "Q", size: 1.5, align: "right" }];
    const component: Component = { format: 1, name: "x", symbol: { shapes, pins: [] }, schematic: EMPTY };
    const back = parseComponent(serializeComponent(component));
    expect(back.ok && back.component.symbol.shapes).toEqual(shapes);
  });
});

describe("moving a library", () => {
  test("a library still works after its folder is renamed", () => {
    const inner = circuit("inner", { U: ["not", {}] });
    const outer = circuit("outer", { X: ["my/inner", {}], U: ["not", {}] }, libraries(inner));
    const text = componentFile(outer, "my");
    expect(text).toContain('"./inner"');
    const { library, problems } = loadLibrary("Lab 1 (copy)", [{ path: "outer.json", text }, { path: "inner.json", text: componentFile(inner, "my") }]);
    expect(problems).toEqual([]);
    expect(library.entries.get("outer")!.component.schematic!.instances.map((i) => i.of)).toEqual(["Lab 1 (copy)/inner", "builtin/not"]);
  });

  test("JSON files that aren't components are skipped quietly", () => {
    const { library, problems } = loadLibrary("my", [{ path: "package.json", text: '{"name":"x"}' }, { path: "list.json", text: "[1]" }]);
    expect([library.entries.size, problems]).toEqual([0, []]);
  });
});

test("selecting nothing and moving it changes nothing", () => {
  const s = randomSchematic(random(5));
  expect(moveSelection(s, noSelection(), shift(5, 5), find).schematic.wires.length).toBe(s.wires.length);
});

describe("wires from a part to itself", () => {
  test.each([0, 90, 180, 270] as const)("go around it, turned by %i degrees", (rot) => {
    const { find } = { find: (ref: string) => libraries().find(ref) };
    for (const [kind, out, back] of [["dff_aclr", "QN", "D"], ["not", "Y", "A"], ["dff", "QN", "D"], ["d_latch_set_clr", "QN", "D"]] as const) {
      const s: SchematicView = { instances: [{ ...newInstance(`builtin/${kind}`, { instances: [], wires: [], labels: [] }), x: 20, y: 20, rot }], wires: [], labels: [] };
      const pins = placedPins(s.instances, find);
      const [a, b] = [pins.find((p) => p.pin === out)!, pins.find((p) => p.pin === back)!];
      const around = surroundings(s, find);
      const path = routeWire(a.at, b.at, around, a.direction, b.direction);
      const [x1, y1, x2, y2] = around.boxes[0]!;
      // Every pin is outside the body, on the side where it sticks out.
      expect(pins.some(({ at: [x, y] }) => x > x1 && x < x2 && y > y1 && y < y2)).toBe(false);
      const through = path.slice(1).some(([x, y], i) => Math.max(x, path[i]![0]) > x1 && Math.min(x, path[i]![0]) < x2 && Math.max(y, path[i]![1]) > y1 && Math.min(y, path[i]![1]) < y2);
      expect(through, `${kind} ${JSON.stringify(path)}`).toBe(false);
      if (kind === "dff_aclr" && rot === 0) expect(Math.min(...path.map(([, y]) => y)) < 17 || Math.max(...path.map(([, y]) => y)) > 22).toBe(true);
      expect(pins.filter((p) => p !== a && p !== b && onPath(p.at, path))).toEqual([]);
    }
  });
});

describe("the loose end of a wire", () => {
  const wire = (...points: Point[]): Wire => ({ points });

  test("is only one that nothing touches", () => {
    const s: SchematicView = { ...EMPTY, instances: [{ ...newInstance("builtin/vdd", EMPTY), x: 0, y: 0 }], wires: [wire([0, 0], [0, 5]), wire([0, 5], [4, 5]), wire([0, 5], [-4, 5])] };
    expect(looseEndAt(s, [0, 0], find)).toBeUndefined();
    expect(looseEndAt(s, [0, 5], find)).toBeUndefined();
    expect(looseEndAt(s, [4.3, 5.2], find)).toEqual({ wire: 1, end: "last", at: [4, 5] });
    expect(looseEndAt(s, [2, 5], find)).toBeUndefined();
  });

  test("connects to the middle of another wire, and takes its label along", () => {
    const s: SchematicView = { ...EMPTY, wires: [wire([0, 0], [5, 0]), wire([10, -5], [10, 5])], labels: [{ net: "a", x: 5, y: 0 }] };
    const { schematic, selection } = moveWireEnd(s, 0, "last", [10, 0], find);
    expect(connect(asComponent(schematic), find)).toMatchObject({ junctions: [[10, 0]], problems: [] });
    expect(new Set(connect(asComponent(schematic), find).wireNets).size).toBe(1);
    expect(selection.wires.size).toBe(1);
  });

  test("can be dragged anywhere without breaking or adding other connections", () => {
    let joined = 0;
    let crowded = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = random(seed);
      let s = randomSchematic(r);
      const start = r.of(placedPins(s.instances, find)).at;
      s = addWire(s, simplify([start, [start[0], start[1] + r.int(-3, 3)], [start[0] + r.int(1, 4), start[1] + r.int(-3, 3)]].map(([x, y], i, all): Point => (i === 2 ? [x!, all[1]![1]!] : [x!, y!]))), find);
      const ends = s.wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!]).map((p) => looseEndAt(s, p, find)).filter((e) => e !== undefined);
      if (ends.length === 0) continue;
      const { wire: index, end } = r.of(ends);
      const target = r.of(placedPins(s.instances, find));
      const next = moveWireEnd(s, index, end, target.at, find).schematic;
      expect(broken(s, next), `seed ${seed}`).toEqual([]);
      for (const { points } of next.wires) for (let i = 1; i < points.length; i++) expect(points[i]![0] === points[i - 1]![0] || points[i]![1] === points[i - 1]![1], `seed ${seed}`).toBe(true);
      const [before, after] = [pinGroups(s), pinGroups(next)];
      const count = (g: Map<string, number>) => new Set(g.values()).size;
      // In a crowded place there may be no way without touching something else. The editor says so then.
      if (count(before) - count(after) > 1) crowded++;
      if (count(before) !== count(after)) joined++;
    }
    expect(joined).toBeGreaterThan(50);
    expect(crowded).toBeLessThan(8);
  });
});

test("a lamp is amber until another color is picked", () => {
  const amber = PALETTE.find((c) => c.name === "Amber")!;
  expect(lampColor(undefined)).toBe(amber.bright);
  expect(find("builtin/lamp")!.builtin!.params[0]!.default).toBe(amber.color);
  expect(lampColor(PALETTE[1]!.color)).toBe(PALETTE[1]!.bright);
  // A color from an older file stays, and anything else can't get into the page.
  expect(lampColor("#123456")).toBe("#123456");
  expect(lampColor("red;x:url(y)")).toBe(amber.bright);
});
