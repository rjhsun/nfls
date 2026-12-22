import { describe, expect, test } from "vitest";
import {
  checkPins, connect, generateSymbol, isValidName, loadLibrary, parseComponent, pinsOfKind, place, serializeComponent,
  type Component, type Rotation, type SchematicView,
} from "../src/index.ts";
import { BUILTIN_FOLDER, circuit, libraries, readFolder } from "./helpers.ts";

const empty: SchematicView = { instances: [], wires: [], labels: [] };
const make = (schematic: Partial<SchematicView>, name = "test"): Component => ({
  format: 1, name, symbol: { shapes: [], pins: [] }, schematic: { ...empty, ...schematic },
});
const at = (id: string, of: string, x: number, y: number, params = {}) => ({ id, of: `builtin/${of}`, x, y, rot: 0 as const, mirror: false, params });

describe("component files", () => {
  test("a component survives saving and loading unchanged", () => {
    const original = circuit("my-nand", {
      P1: ["pin_in", { P: "a" }, { name: "a" }],
      P2: ["pin_out", { P: "y" }, { name: "y" }],
      U1: ["not", { A: "a", Y: "y" }],
    });
    original.description = 'Quotes " and { brackets }, and é';
    original.schematic!.wires.push({ points: [[0, 0], [5, 0], [5, -3]] });
    const text = serializeComponent(original);
    expect(parseComponent(text)).toEqual({ ok: true, component: original });
    const again = parseComponent(text);
    expect(again.ok && serializeComponent(again.component)).toBe(text);
  });

  test("a small file written by hand is valid", () => {
    const text = `
      {
        "format": 1,
        "name": "my_nand2",
        "symbol": {
          "shapes": [{ "type": "rect", "x": 0, "y": 0, "w": 4, "h": 4 }],
          "pins": [
            { "name": "A", "dir": "in", "x": -1, "y": 1 },
            { "name": "B", "dir": "in", "x": -1, "y": 3 },
            { "name": "Y", "dir": "out", "x": 5, "y": 2 }
          ]
        },
        "schematic": {
          "instances": [
            { "id": "Q1", "of": "builtin/nmos", "x": 10, "y": 12, "rot": 0, "mirror": false, "params": {} }
          ],
          "wires": [{ "points": [[10, 8], [10, 10], [14, 10]] }],
          "labels": [{ "net": "mid", "x": 10, "y": 14 }]
        }
      }
    `;
    expect(parseComponent(text)).toMatchObject({ ok: true });
  });

  test("every problem in a file is reported, with its place", () => {
    const bad = {
      format: 1, name: "bad name",
      symbol: { shapes: [{ type: "blob" }], pins: [{ name: "A", dir: "in", x: 0.5, y: 0 }, { name: "A", dir: "up", x: 1, y: 1 }] },
      schematic: {
        instances: [{ id: "U1", of: "nand2", x: 0, y: 0, rot: 45 }],
        wires: [{ points: [[0, 0], [1, 1]] }],
        labels: [],
      },
    };
    const result = parseComponent(JSON.stringify(bad));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => p.where)).toEqual([
      "name", "symbol.shapes[0].type", "symbol.pins[0].x", "symbol.pins[1].name", "symbol.pins[1].dir",
      "schematic.instances[0].of", "schematic.instances[0].rot", "schematic.wires[0].points[1]",
    ]);
  });

  test.each([["", "file"], ["[]", "file"], ["null", "file"], ['{"format": 2}', "format"], ["{}", "format"]])("%j is refused without crashing", (text, where) => {
    const result = parseComponent(text);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems[0]!.where).toBe(where);
  });

  test("names work as file names on every system", () => {
    expect(["my_nand2", "4bit-adder"].every(isValidName)).toBe(true);
    expect(["", "a b", "a/b", "../x", "con", "NUL", "é", "-x"].some(isValidName)).toBe(false);
  });
});

describe("libraries", () => {
  const file = (path: string, name: string) => ({ path, text: serializeComponent(make({}, name)) });

  test("folders become categories, and bad files don't stop the rest", () => {
    const { library, problems } = loadLibrary("my", [
      file("top.json", "top"), file("a/b/deep.json", "deep"), file("wrong.json", "other"),
      { path: "broken.json", text: "{" }, { path: "readme.txt", text: "hi" }, file("a/TOP.json", "TOP"),
    ]);
    expect([...library.entries].map(([n, e]) => [n, e.category])).toEqual([["top", ""], ["deep", "a/b"]]);
    expect(problems.map((p) => p.where)).toEqual(["wrong.json", "broken.json: file", "a/TOP.json"]);
  });

  test("a user library can't contain built-in parts", () => {
    const { problems } = loadLibrary("my", readFolder(BUILTIN_FOLDER).slice(0, 1));
    expect(problems).toHaveLength(1);
  });

  test("the built-in library loads cleanly, and its symbols have the pins the engine expects", () => {
    const { library, problems } = loadLibrary("builtin", readFolder(BUILTIN_FOLDER));
    expect(problems).toEqual([]);
    expect(library.entries.size).toBe(84);
    for (const { component } of library.entries.values()) {
      const kind = component.builtin!.kind;
      expect(component.symbol.pins.map((p) => p.name).sort(), kind).toEqual([...pinsOfKind(kind)!].sort());
    }
  });

  test("places far outside any real sheet are refused", () => {
    const text = (x: number) => serializeComponent(make({ instances: [at("U1", "not", x, 0)] }));
    expect(parseComponent(text(100_000)).ok).toBe(true);
    expect(parseComponent(text(1e8)).ok).toBe(false);
  });
});

describe("symbols", () => {
  test("mirroring comes before rotation, and rotation is clockwise", () => {
    const spot = (rot: Rotation, mirror: boolean) => place({ x: 10, y: 20, rot, mirror }, [3, 1]);
    expect([0, 90, 180, 270].map((r) => spot(r as Rotation, false))).toEqual([[13, 21], [9, 23], [7, 19], [11, 17]]);
    expect([0, 90, 180, 270].map((r) => spot(r as Rotation, true))).toEqual([[7, 21], [9, 17], [13, 19], [11, 23]]);
  });

  test("a generated symbol has every pin, on the grid, in a file that loads", () => {
    const pins = [{ name: "A", dir: "in" }, { name: "long_name", dir: "in" }, { name: "Y", dir: "out" }, { name: "IO", dir: "inout" }] as const;
    const component = make({}, "thing");
    component.symbol = generateSymbol("thing", [...pins]);
    expect(component.symbol.pins.map((p) => p.name).sort()).toEqual(["A", "IO", "Y", "long_name"]);
    expect(parseComponent(serializeComponent(component)).ok).toBe(true);
  });

  test("differences between the symbol and the schematic are reported", () => {
    const c = circuit("c", { P1: ["pin_in", {}, { name: "A" }], P2: ["pin_out", {}, { name: "Y" }] });
    expect(checkPins(c)).toEqual([]);
    c.symbol.pins[0]!.name = "B";
    c.symbol.pins[1]!.dir = "in";
    expect(checkPins(c)).toHaveLength(3);
  });
});

describe("connections", () => {
  const libs = libraries();
  const nets = (s: Partial<SchematicView>) => connect(make(s), (r) => libs.find(r));

  test("crossing wires don't connect, but a T does", () => {
    const cross = nets({ wires: [{ points: [[0, 5], [10, 5]] }, { points: [[5, 0], [5, 10]] }] });
    expect(new Set(cross.wireNets).size).toBe(2);
    expect(cross.junctions).toEqual([]);
    const tee = nets({ wires: [{ points: [[0, 5], [10, 5]] }, { points: [[5, 5], [5, 10]] }] });
    expect(new Set(tee.wireNets).size).toBe(1);
    expect(tee.junctions).toEqual([[5, 5]]);
  });

  test("a four-way connection is made by ending wires on it", () => {
    const four = nets({ wires: [{ points: [[0, 5], [10, 5]] }, { points: [[5, 0], [5, 5]] }, { points: [[5, 5], [5, 10]] }] });
    expect(new Set(four.wireNets).size).toBe(1);
    expect(four.junctions).toEqual([[5, 5]]);
  });

  test("a needless point in a straight wire doesn't turn a crossing into a connection", () => {
    const c = nets({ wires: [{ points: [[0, 5], [5, 5], [10, 5]] }, { points: [[5, 0], [5, 10]] }] });
    expect(new Set(c.wireNets).size).toBe(2);
  });

  test("a corner touching another wire connects, and wires joined end to end have no dot", () => {
    expect(new Set(nets({ wires: [{ points: [[0, 5], [10, 5]] }, { points: [[3, 9], [3, 5], [6, 5], [6, 1]] }] }).wireNets).size).toBe(1);
    const chain = nets({ wires: [{ points: [[0, 0], [5, 0]] }, { points: [[5, 0], [5, 5]] }] });
    expect(new Set(chain.wireNets).size).toBe(1);
    expect(chain.junctions).toEqual([]);
  });

  test("pins connect to wires passing over them and to other pins", () => {
    const c = nets({
      instances: [at("V", "vdd", 5, 5), at("L1", "lamp", 20, 20), at("G", "gnd", 20, 20)],
      wires: [{ points: [[0, 5], [10, 5]] }],
    });
    expect(c.pinNets.get("V")!.get("Y")).toBe(c.wireNets[0]);
    expect(c.pinNets.get("L1")!.get("A")).toBe(c.pinNets.get("G")!.get("Y"));
    expect(c.junctions).toEqual([[5, 5]]);
  });

  test("equal labels connect, and a pin's name counts as a label", () => {
    const c = nets({
      instances: [at("P", "pin_in", 0, 20, { name: "a" })],
      wires: [{ points: [[0, 0], [5, 0]] }, { points: [[0, 10], [5, 10]] }],
      labels: [{ net: "a", x: 2, y: 0 }, { net: "a", x: 5, y: 10 }],
    });
    expect(c.wireNets[0]).toBe(c.wireNets[1]);
    expect(c.pinNets.get("P")!.get("P")).toBe(c.wireNets[0]);
    expect(c.netNames[c.wireNets[0]!]).toBe("a");
    expect(c.problems).toEqual([]);
  });

  test("stray and unclear labels are reported", () => {
    const c = nets({
      wires: [{ points: [[0, 5], [10, 5]] }, { points: [[5, 0], [5, 10]] }],
      labels: [{ net: "lost", x: 50, y: 50 }, { net: "cross", x: 5, y: 5 }],
    });
    expect(c.problems).toHaveLength(2);
    expect(new Set(c.wireNets).size).toBe(2);
  });

  test("rotated parts connect at their rotated pins", () => {
    const c = nets({ instances: [{ ...at("U", "not", 10, 10), rot: 90 }], wires: [{ points: [[10, 13], [10, 20]] }] });
    expect(c.pinNets.get("U")!.get("Y")).toBe(c.wireNets[0]);
  });
});
