/** Writes the example circuits. Run with: npm run examples */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addWire, componentFile, EMPTY, generateSymbol, LibrarySet, loadLibrary, placedPins, isProbe, PALETTE, schematicPins,
  type Component, type Instance, type ParamValue, type Point, type Rotation, type SchematicView, type SymbolView,
} from "../src/index.ts";

const LIBRARY = "example_circuits";
const ROOT = join(import.meta.dirname, "..", "library");
const OUT = join(ROOT, LIBRARY);
mkdirSync(OUT, { recursive: true });

const builtins = readdirSync(join(ROOT, "builtin"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"));
const libraries = new LibrarySet();
libraries.add(loadLibrary("builtin", builtins.map((path) => ({ path: path.replaceAll("\\", "/"), text: readFileSync(join(ROOT, "builtin", path), "utf8") }))).library);
libraries.add({ name: LIBRARY, entries: new Map() });
const find = (ref: string) => libraries.find(ref);

/** Rotation, mirroring and settings. */
type Extra = Record<string, ParamValue | boolean>;
type Parts = Record<string, [of: string, x: number, y: number, extra?: Extra]>;
/** A wire goes through corners and pins, such as "U1.A". A number is a step: across to that x, then up or down to the next point. */
type Path = (string | number | Point)[];
type Labels = [net: string, x: number, y: number][];

interface Drawing {
  parts: Parts;
  wires?: Path[];
  labels?: Labels;
  /** Pins that get a short wire with a name, such as { "U1.A": "SUM" }. */
  nets?: Record<string, string>;
}

function write(name: string, description: string, { parts, wires = [], labels = [], nets = {} }: Drawing, symbol?: SymbolView): void {
  let probes = 0;
  const instances = Object.entries(parts).map(([id, [of, x, y, { rot = 0, mirror = false, ...params } = {}]]): Instance => ({
    id, of: find(`builtin/${of}`) ? `builtin/${of}` : `${LIBRARY}/${of}`, x, y, rot: rot as Rotation, mirror: mirror === true,
    params: { ...(isProbe(`builtin/${of}`) && { color: PALETTE[probes++ % PALETTE.length]!.color }), ...(params as Record<string, ParamValue>) },
  }));
  const pins = new Map(placedPins(instances, find).map((p) => [`${p.part}.${p.pin}`, p.at]));
  let schematic: SchematicView = { ...EMPTY, instances };
  for (const path of wires) {
    const points: Point[] = [];
    path.forEach((p, i) => {
      if (typeof p === "number") {
        const next = path[i + 1];
        const [, y] = typeof next === "string" ? pins.get(next)! : (next as Point);
        points.push([p, points.at(-1)![1]], [p, y]);
        return;
      }
      const at = typeof p === "string" ? pins.get(p) : p;
      if (!at) throw new Error(`${name}: there is no pin ${String(p)}`);
      points.push(at);
    });
    points.slice(1).forEach(([x, y], i) => {
      if (x !== points[i]![0] && y !== points[i]![1]) throw new Error(`${name}: the wire ${JSON.stringify(path)} is not straight between ${points[i]} and ${[x, y]}`);
    });
    schematic = addWire(schematic, points, find);
  }
  for (const [key, net] of Object.entries(nets)) {
    const at = pins.get(key);
    const [part, pin] = key.split(".") as [string, string];
    const inst = instances.find((i) => i.id === part);
    if (!at || !inst) throw new Error(`${name}: there is no pin ${key}`);
    const [x, y] = at;
    const below = inst.of.includes("bus_") || (inst.of.includes("mux") && pin.startsWith("S"));
    const end: Point = below ? [x, y + 3] : [x + (x < inst.x ? -4 : 4), y];
    schematic = addWire(schematic, [at, end], find);
    labels = [...labels, [net, below || x < inst.x ? end[0] : x + 1, end[1]]];
  }
  schematic = { ...schematic, labels: labels.map(([net, x, y]) => ({ net, x, y })) };
  const component: Component = { format: 1, name, description, symbol: { shapes: [], pins: [] }, schematic };
  component.symbol = symbol ?? generateSymbol(name, schematicPins(component));
  libraries.libraries.get(LIBRARY)!.entries.set(name, { component, category: "" });
  writeFileSync(join(OUT, `${name}.json`), componentFile(component, LIBRARY));
}

const pulse = (x: number, y: number, frequency: number, duty = 50, delay = 0): Parts[string] => ["pulse", x, y, { frequency, duty, delay }];
const probe = (x: number, y: number): Parts[string] => ["wave_probe", x, y];
const MHZ = 1_000_000;

// ---- Cells: the circuits that the testbenches test. Double-clicking a part opens its cell.

/** The symbol of a built-in part, marked as home-made. */
function marked(of: string, x: number, y = 0): SymbolView {
  const { shapes, pins } = find(`builtin/${of}`)!.symbol;
  return { pins, shapes: [...shapes, { type: "text", x, y, text: "my", size: 0.8, align: "center" }] };
}
const input = (name: string, x: number, y: number, mirror = false): Parts[string] => ["pin_in", x, y, { name, mirror }];
const output = (name: string, x: number, y: number): Parts[string] => ["pin_out", x, y, { name }];

write("my_inverter", "An inverter made from two transistors.", {
  parts: { A: input("A", 8, 10), Q1: ["pmos", 16, 7], Q2: ["nmos", 16, 13], VDD: ["vdd", 16, 4], GND: ["gnd", 16, 16], Y: output("Y", 22, 10) },
  wires: [["A.P", 11, "Q1.G"], [[11, 10], [11, 13], "Q2.G"], ["Q1.D", "Q2.D"], [[16, 10], "Y.P"], ["VDD.Y", "Q1.S"], ["Q2.S", "GND.Y"]],
}, marked("not", -1.1));

write("my_nand", "A NAND gate made from four transistors.", {
  parts: {
    A: input("A", 6, 6), B: input("B", 31, 19, true), Y: output("Y", 31, 9), Q1: ["pmos", 14, 6], Q2: ["pmos", 22, 6, { mirror: true }],
    Q3: ["nmos", 18, 13], Q4: ["nmos", 18, 19, { mirror: true }], VDD: ["vdd", 18, 2], GND: ["gnd", 18, 22],
  },
  wires: [
    ["VDD.Y", [18, 3]], ["Q1.S", [14, 3], [22, 3], "Q2.S"], ["Q1.D", [14, 9], [22, 9], "Q2.D"], [[18, 9], "Q3.D"], ["Q3.S", "Q4.D"], ["Q4.S", "GND.Y"],
    ["A.P", "Q1.G"], [[9, 6], [9, 13], "Q3.G"], ["B.P", "Q4.G"], [[27, 19], [27, 6], "Q2.G"], [[22, 9], "Y.P"],
  ],
}, marked("nand2", -0.4));

write("my_nor", "A NOR gate made from four transistors.", {
  parts: {
    A: input("A", 6, 19), B: input("B", 31, 12, true), Y: output("Y", 31, 16), Q1: ["pmos", 18, 6], Q2: ["pmos", 18, 12, { mirror: true }],
    Q3: ["nmos", 14, 19], Q4: ["nmos", 22, 19, { mirror: true }], VDD: ["vdd", 18, 3], GND: ["gnd", 18, 23],
  },
  wires: [
    ["VDD.Y", "Q1.S"], ["Q1.D", "Q2.S"], ["Q2.D", [18, 16]], ["Q3.D", [14, 16], [22, 16], "Q4.D"], ["Q3.S", [14, 22], [22, 22], "Q4.S"], [[18, 22], "GND.Y"],
    ["A.P", "Q3.G"], [[9, 19], [9, 6], "Q1.G"], ["B.P", "Q2.G"], [[27, 12], [27, 19], "Q4.G"], [[22, 16], "Y.P"],
  ],
}, marked("nor2", -0.3));

write("my_tgate_mux", "A multiplexer made from two switches. Each switch is an NMOS and a PMOS side by side. The NMOS passes a 0 well, and the PMOS passes a 1 well.", {
  parts: {
    D0: input("D0", 6, 8), S: input("S", 6, 14), D1: input("D1", 6, 20), U1: ["not", 13, 4], Y: output("Y", 34, 14),
    Q1: ["nmos", 24, 6, { rot: 90 }], Q2: ["pmos", 24, 10, { rot: 270 }], Q3: ["nmos", 24, 18, { rot: 90 }], Q4: ["pmos", 24, 22, { rot: 270 }],
  },
  wires: [
    ["S.P", [24, 14]], ["Q2.G", "Q3.G"], [[9, 14], [9, 4], "U1.A"], ["U1.Y", "Q1.G"], [[18, 4], [18, 24], "Q4.G"],
    ["Q1.S", "Q2.S"], ["Q1.D", "Q2.D"], ["Q3.S", "Q4.S"], ["Q3.D", "Q4.D"], ["D0.P", [22, 8]], ["D1.P", [22, 20]],
    [[26, 8], [30, 8], [30, 20], [26, 20]], [[30, 14], "Y.P"],
  ],
}, marked("mux2", 0.4));

write("my_xor", "An XOR gate made from four copies of my_nand.", {
  parts: { A: input("A", 6, 4), B: input("B", 6, 16), U1: ["my_nand", 16, 10], U2: ["my_nand", 28, 5], U3: ["my_nand", 28, 15], U4: ["my_nand", 40, 10], Y: output("Y", 47, 10) },
  wires: [
    ["A.P", "U2.A"], ["B.P", "U3.B"], [[10, 4], [10, 9], "U1.A"], [[10, 16], [10, 11], "U1.B"], ["U1.Y", 22, "U2.B"], [[22, 10], [22, 14], "U3.A"],
    ["U2.Y", 34, "U4.A"], ["U3.Y", 34, "U4.B"], ["U4.Y", "Y.P"],
  ],
}, marked("xor2", -0.2));

write("my_full_adder", "Adds the bits A, B and CIN. SUM is the ones of the result and COUT is the twos.", {
  parts: {
    A: input("A", 6, 4), B: input("B", 6, 8), CIN: input("CIN", 6, 12), U1: ["xor2", 16, 5], U2: ["xor2", 28, 6], U3: ["and2", 28, 13], U4: ["and2", 28, 19], U5: ["or2", 38, 16],
    SUM: output("SUM", 44, 6), COUT: output("COUT", 44, 16),
  },
  wires: [
    ["A.P", "U1.A"], ["B.P", 10, "U1.B"], ["U1.Y", "U2.A"], [[22, 5], [22, 12], "U3.A"], ["CIN.P", 20, "U2.B"], [[20, 12], [20, 14], "U3.B"],
    [[8, 4], [8, 18], "U4.A"], [[10, 8], [10, 20], "U4.B"], ["U3.Y", 33, "U5.A"], ["U4.Y", 33, "U5.B"], ["U2.Y", "SUM.P"], ["U5.Y", "COUT.P"],
  ],
});

write("my_latch", "Two NAND gates that remember one bit. Each one keeps the other in place.", {
  parts: { S_N: input("S_N", 8, 5), R_N: input("R_N", 8, 15), U1: ["nand2", 18, 6], U2: ["nand2", 18, 14], Q: output("Q", 30, 6), Q_N: output("Q_N", 30, 14) },
  wires: [
    ["S_N.P", "U1.A"], ["R_N.P", "U2.B"], ["U1.Y", "Q.P"], ["U2.Y", "Q_N.P"], [[23, 6], [23, 11], [12, 11], [12, 13], "U2.A"], [[25, 14], [25, 9], [12, 9], [12, 7], "U1.B"],
  ],
});

const X = [18, 36, 60, 84];
write("my_counter4", "A counter with four bits that all change at the same moment. Each flip-flop flips when all lower bits are 1. CLR makes the count 0 at the next rising edge of CLK.", {
  parts: {
    CLK: input("CLK", 6, 16), CLR: input("CLR", 6, 20), VDD: ["vdd", 13, 8], U1: ["and2", 50, 8], U2: ["and2", 74, 8],
    ...Object.fromEntries(X.flatMap((x, i): [string, Parts[string]][] => [[`F${i}`, ["tff_sclr", x, 10]], [`Q${i}`, output(`Q${i}`, x + 8, 24)]])),
  },
  wires: [
    ["VDD.Y", [13, 9], "F0.T"], ["CLK.P", [79, 16]], ["CLR.P", [80, 20]],
    ...X.flatMap((x, i): Path[] => [[`F${i}.CLK`, [x - 5, 11], [x - 5, 16]], [`F${i}.S_CLR`, [x - 4, 13], [x - 4, 20]], [`F${i}.Q`, 24 - 18 + x, `Q${i}.P`]]),
    [[24, 9], "F1.T"], [[27, 9], [27, 5], [45, 5], [45, 7], "U1.A"], [[42, 9], "U1.B"], ["U1.Y", 55, "F2.T"], [[54, 8], [54, 4], [69, 4], [69, 7], "U2.A"], [[66, 9], "U2.B"], ["U2.Y", 79, "F3.T"],
  ],
});

write("my_half_adder", "Adds two bits. SUM is the ones of the result and CARRY is the twos.", {
  parts: { A: input("A", 6, 5), B: input("B", 6, 10), U1: ["xor2", 20, 6], U2: ["and2", 20, 14], SUM: output("SUM", 28, 6), CARRY: output("CARRY", 28, 14) },
  wires: [["A.P", "U1.A"], [[10, 5], [10, 13], "U2.A"], ["B.P", 13, "U1.B"], [[13, 10], [13, 15], "U2.B"], ["U1.Y", "SUM.P"], ["U2.Y", "CARRY.P"]],
});

write("my_aoi", "Six transistors that work out NOT (A AND B OR C) in one step. NMOS in a row means AND, and NMOS side by side means OR. The PMOS half is the other way around.", {
  parts: {
    A: input("A", 5, 20), B: input("B", 5, 26), C: input("C", 31, 28, true), Y: output("Y", 31, 17), VDD: ["vdd", 18, 2], GND: ["gnd", 18, 30],
    Q1: ["pmos", 14, 6], Q2: ["pmos", 22, 6, { mirror: true }], Q3: ["pmos", 18, 13], Q4: ["nmos", 14, 20], Q5: ["nmos", 14, 26], Q6: ["nmos", 22, 23, { mirror: true }],
  },
  wires: [
    ["VDD.Y", [18, 3]], ["Q1.S", [14, 3], [22, 3], "Q2.S"], ["Q1.D", [14, 9], [22, 9], "Q2.D"], [[18, 9], "Q3.S"], ["Q3.D", [18, 17]], ["Q4.D", [14, 17], [22, 17], "Q6.D"], [[22, 17], "Y.P"],
    ["Q4.S", "Q5.D"], ["Q5.S", [14, 29], [22, 29], "Q6.S"], [[18, 29], "GND.Y"], ["A.P", "Q4.G"], [[9, 20], [9, 6], "Q1.G"], ["B.P", "Q5.G"], ["C.P", 27, "Q6.G"],
  ],
  nets: { "Q2.G": "B", "Q3.G": "C" }, labels: [["B", 7, 26], ["C", 28, 28]],
});

write("my_tristate", "An inverter that can let go of its output. While EN is 1, Y is the opposite of A. While EN is 0, the two transistors in the middle are off and nothing drives Y.", {
  parts: {
    A: input("A", 4, 6), EN: input("EN", 4, 18), U1: ["not", 9, 12], Y: output("Y", 26, 15), VDD: ["vdd", 18, 3], GND: ["gnd", 18, 27],
    Q1: ["pmos", 18, 6], Q2: ["pmos", 18, 12], Q3: ["nmos", 18, 18], Q4: ["nmos", 18, 24],
  },
  wires: [
    ["VDD.Y", "Q1.S"], ["Q1.D", "Q2.S"], ["Q2.D", "Q3.D"], ["Q3.S", "Q4.D"], ["Q4.S", "GND.Y"], [[18, 15], "Y.P"],
    ["A.P", "Q1.G"], [[14, 6], [14, 24], "Q4.G"], ["EN.P", "Q3.G"], [[6, 18], "U1.A"], ["U1.Y", "Q2.G"],
  ],
});

write("my_adder4", "Four full adders in a row. Each carry goes to the next one.", {
  parts: {
    CIN: input("CIN", 6, 1), COUT: output("COUT", 42, 40),
    ...Object.fromEntries([0, 1, 2, 3].flatMap((i): [string, Parts[string]][] => [
      [`A${i}`, input(`A${i}`, 6, 5 + 11 * i)], [`B${i}`, input(`B${i}`, 6, 8 + 11 * i)], [`U${i}`, ["my_full_adder", 24, 4 + 11 * i]], [`S${i}`, output(`S${i}`, 42, 5 + 11 * i)],
    ])),
  },
  wires: [
    ["CIN.P", 21, "U0.CIN"], ["U3.COUT", [42, 40]],
    ...[0, 1, 2, 3].flatMap((i): Path[] => [[`A${i}.P`, `U${i}.A`], [`B${i}.P`, 15, `U${i}.B`], [`U${i}.SUM`, `S${i}.P`]]),
    ...[0, 1, 2].map((i): Path => [`U${i}.COUT`, [36, 7 + 11 * i], [36, 11 + 11 * i], [18, 11 + 11 * i], [18, 20 + 11 * i], `U${i + 1}.CIN`]),
  ],
});

write("my_register4", "Four D flip-flops that share a clock and store a number of four bits. CLR makes it 0 at the next rising edge of CLK.", {
  parts: {
    CLK: input("CLK", 6, 42), CLR: input("CLR", 6, 46),
    ...Object.fromEntries([0, 1, 2, 3].flatMap((i): [string, Parts[string]][] => [
      [`D${i}`, input(`D${i}`, 6, 5 + 10 * i)], [`U${i}`, ["dff_sclr", 24, 6 + 10 * i]], [`Q${i}`, output(`Q${i}`, 32, 5 + 10 * i)],
    ])),
  },
  wires: [
    ["CLK.P", [13, 42], [13, 7]], ["CLR.P", [17, 46], [17, 9]],
    ...[0, 1, 2, 3].flatMap((i): Path[] => [[`D${i}.P`, `U${i}.D`], [[13, 7 + 10 * i], `U${i}.CLK`], [[17, 9 + 10 * i], `U${i}.S_CLR`], [`U${i}.Q`, `Q${i}.P`]]),
  ],
});

// ---- Testbenches: they run on their own, with pulses that go through the input values

/** Two pulses that go through all four combinations, and a gate. */
function twoInputs(name: string, dut: string, description: string): void {
  write(name, description, {
    parts: { P1: pulse(4, 5, MHZ), P2: pulse(4, 9, MHZ / 2), U1: [dut, 22, 7], A: probe(11, 1), B: probe(11, 13), Y: probe(30, 17), L1: ["lamp", 30, 7] },
    wires: [["P1.Y", 14, "U1.A"], ["P2.Y", 14, "U1.B"], [[9, 5], [9, 1], "A.A"], [[9, 9], [9, 13], "B.A"], ["U1.Y", "L1.A"], [[28, 7], [28, 17], "Y.A"]],
  });
}
const INSIDE = "Double-click U1 to see the transistors inside, even during a run.";

write("inverter", `IN switches between 0 and 1, and OUT is always the opposite. ${INSIDE} Turn on View > Wire values to see which transistor is on.`, {
  parts: { P1: pulse(4, 6, MHZ), U1: ["my_inverter", 18, 6], IN: probe(11, 2), OUT: probe(26, 10), L1: ["lamp", 26, 6] },
  wires: [["P1.Y", "U1.A"], [[9, 6], [9, 2], "IN.A"], ["U1.Y", "L1.A"], [[24, 6], [24, 10], "OUT.A"]],
});
twoInputs("cmos_nand", "my_nand", `A and B go through all four combinations. Y is 0 only while both are 1. ${INSIDE}`);
twoInputs("cmos_nor", "my_nor", `A and B go through all four combinations. Y is 1 only while both are 0. ${INSIDE} Compare it with the NAND gate. The two pairs of transistors trade places.`);
write("tgate_mux", `Y follows D0 while S is 0, and D1 while S is 1. ${INSIDE} Delete one PMOS there and run this testbench again to see a warning.`, {
  parts: {
    P1: pulse(4, 4, MHZ), P2: pulse(4, 8, MHZ / 2), P3: pulse(4, 14, MHZ / 8), U1: ["my_tgate_mux", 24, 6],
    D0: probe(11, 0), D1: probe(11, 11), S: probe(11, 17), Y: probe(31, 19), L1: ["lamp", 31, 6],
  },
  wires: [
    ["P1.Y", 16, "U1.D0"], ["P2.Y", 18, "U1.D1"], ["P3.Y", [24, 14], "U1.S"], ["U1.Y", "L1.A"], [[29, 6], [29, 19], "Y.A"],
    [[9, 4], [9, 0], "D0.A"], [[9, 8], [9, 11], "D1.A"], [[9, 14], [9, 17], "S.A"],
  ],
});

const GATES = ["and", "nand", "or", "nor", "xor", "xnor"];
write("basic_gates", "Six gates share two inputs, which go through all four combinations. Predict the waveform of each gate, then press Run to check.", {
  parts: {
    P1: pulse(4, 4, MHZ), P2: pulse(4, 8, MHZ / 2), A: probe(11, -4), B: probe(13, 0),
    ...Object.fromEntries(GATES.flatMap((g, i): [string, Parts[string]][] => [[`U${i + 1}`, [`${g}2`, 24, 5 + 5 * i]], [g.toUpperCase(), probe(31, 5 + 5 * i)]])),
  },
  wires: [
    ["P1.Y", [17, 4]], ["P2.Y", [19, 8]], [[17, 4], [17, 29]], [[19, 6], [19, 31]], [[9, 4], [9, -4], "A.A"], [[11, 8], [11, 0], "B.A"],
    ...GATES.flatMap((g, i): Path[] => [[[17, 4 + 5 * i], `U${i + 1}.A`], [[19, 6 + 5 * i], `U${i + 1}.B`], [`U${i + 1}.Y`, `${g.toUpperCase()}.A`]]),
  ],
});
twoInputs("xor_from_nands", "my_xor", "Y is 1 while A and B are different. The XOR is made from four NAND gates, and those are made from transistors. Double-click U1 to look inside. Then open one of its gates.");
write("mux4_select", "S1 and S0 count from 0 to 3 and choose D0, D1, D2 and D3 in turn. D0 and D1 are pulses with different speeds. Click D2 and D3 to change them.", {
  parts: {
    P1: pulse(4, 3, MHZ), P2: pulse(4, 7, MHZ / 2), D2: ["toggle", 4, 11, { initial: 1 }], D3: ["toggle", 4, 15, { initial: 0 }], P3: pulse(4, 19, MHZ / 8), P4: pulse(4, 25, MHZ / 16),
    U1: ["mux4", 26, 8], D0: probe(11, -3), D1: probe(13, 1), S0: probe(11, 22), S1: probe(11, 28), Y: probe(34, 32), L1: ["lamp", 34, 8],
  },
  wires: [
    ["P1.Y", 20, "U1.D0"], ["P2.Y", "U1.D1"], ["D2.Y", 18, "U1.D2"], ["D3.Y", 20, "U1.D3"], ["P3.Y", [27, 19], "U1.S0"], ["P4.Y", [25, 25], "U1.S1"],
    [[9, 3], [9, -3], "D0.A"], [[11, 7], [11, 1], "D1.A"], [[9, 19], [9, 22], "S0.A"], [[9, 25], [9, 28], "S1.A"], ["U1.Y", "L1.A"], [[32, 8], [32, 32], "Y.A"],
  ],
});
write("full_adder", "Adds three bits, which go through all eight combinations. SUM is the ones of the result and COUT is the twos. Two inputs at 1 turn on COUT alone. Three inputs at 1 turn on both.", {
  parts: {
    P1: pulse(4, 5, MHZ), P2: pulse(4, 9, MHZ / 2), P3: pulse(4, 13, MHZ / 4), U1: ["my_full_adder", 24, 6],
    A: probe(11, -1), B: probe(13, 3), CIN: probe(11, 16), SUM: probe(38, 19), COUT: probe(38, 23), L1: ["lamp", 38, 7], L2: ["lamp", 38, 11],
  },
  wires: [
    ["P1.Y", 20, "U1.A"], ["P2.Y", "U1.B"], ["P3.Y", 20, "U1.CIN"], [[9, 5], [9, -1], "A.A"], [[11, 9], [11, 3], "B.A"], [[9, 13], [9, 16], "CIN.A"],
    ["U1.SUM", "L1.A"], [[36, 7], [36, 19], "SUM.A"], ["U1.COUT", 35, "L2.A"], [[35, 11], [35, 23], "COUT.A"],
  ],
});

const down = (letter: string, from: number) => Array.from({ length: from + 1 }, (_, i) => `${letter}${from - i}`);
const four = [0, 1, 2, 3];
/** A bus decoder or bus probe, with a named wire on every pin. The highest bit comes first. */
function display(id: string, [x, y]: Point, nets: string[], radix = "Decimal", kind = "bus_decoder"): Required<Pick<Drawing, "parts" | "nets">> {
  return { parts: { [id]: [kind, x, y, { bits: nets.length, radix }] }, nets: Object.fromEntries(nets.map((n, i) => [`${id}.D${nets.length - 1 - i}`, n])) };
}
/** Puts several pieces of a drawing together. */
const together = (...drawings: Drawing[]): Drawing => ({
  parts: Object.assign({}, ...drawings.map((d) => d.parts)) as Parts,
  wires: drawings.flatMap((d) => d.wires ?? []),
  labels: drawings.flatMap((d) => d.labels ?? []),
  nets: Object.assign({}, ...drawings.map((d) => d.nets ?? {})) as Record<string, string>,
});

write("four_bit_adder", "Four full adders add two numbers and pass each carry to the next one. A counts from 0 to 15. Click B0 to B3 to change B. Wires with the same name are connected. Stop and select a bus decoder to change its width or radix.", together(display("A", [51, 6], down("A", 3)), display("B", [59, 6], down("B", 3)), display("SUM", [55, 18], down("S", 4)), {
  parts: {
    ...Object.fromEntries(four.flatMap((i): [string, Parts[string]][] => [
      [`P${i}`, pulse(4, 5 + 4 * i, MHZ / 2 ** i)], [`IN${i}`, ["toggle", 4, 25 + 4 * i, { initial: i < 2 ? 1 : 0 }]], [`U${i}`, ["my_full_adder", 26, 4 + 11 * i]],
    ])),
    GND1: ["gnd", 17, 10],
  },
  wires: [
    ...four.flatMap((i): Path[] => [[`P${i}.Y`, [10, 5 + 4 * i]], [`IN${i}.Y`, [10, 25 + 4 * i]], [[21, 5 + 11 * i], `U${i}.A`], [[21, 7 + 11 * i], `U${i}.B`], [`U${i}.SUM`, [41, 5 + 11 * i]]]),
    ...four.slice(0, 3).map((i): Path => [`U${i}.COUT`, [38, 7 + 11 * i], [38, 11 + 11 * i], [19, 11 + 11 * i], [19, 20 + 11 * i], `U${i + 1}.CIN`]),
    ["U0.CIN", [17, 9], "GND1.Y"], ["U3.COUT", [41, 40]],
  ],
  labels: [
    ...four.flatMap((i): Labels => [[`A${i}`, 7, 5 + 4 * i], [`B${i}`, 7, 25 + 4 * i], [`A${i}`, 21, 5 + 11 * i], [`B${i}`, 21, 7 + 11 * i], [`S${i}`, 39, 5 + 11 * i]]),
    ["S4", 39, 40],
  ],
}));

write("gate_delay", "Every gate takes a moment to react. The clock reaches one input of the AND gate directly. It reaches the other through three inverters. After each rising edge both inputs are 1 for a short time, so OUT gives a short pulse. Zoom in on the waveforms to see it. Then stop, select an inverter and increase its delay to widen the pulse.", {
  parts: { P1: pulse(4, 6, 25 * MHZ), U1: ["not", 14, 12], U2: ["not", 22, 12], U3: ["not", 30, 12], U4: ["and2", 42, 7], CLK: probe(11, 2), LATE: probe(39, 12), OUT: probe(48, 16) },
  wires: [
    ["P1.Y", "U4.A"], [[9, 6], [9, 2], "CLK.A"], [[9, 6], [9, 12], "U1.A"], ["U1.Y", "U2.A"], ["U2.Y", "U3.A"], ["U3.Y", "LATE.A"], [[36, 12], [36, 8], "U4.B"], ["U4.Y", [46, 7], [46, 16], "OUT.A"],
  ],
});

write("nand_latch", "The latch remembers which input was 0 last. A short 0 on S_N sets Q to 1. A short 0 on R_N resets it to 0. Double-click U1 to see the two NAND gates.", {
  parts: {
    P1: pulse(4, 7, MHZ, 75), P2: pulse(4, 13, MHZ, 75, 500), U1: ["my_latch", 24, 6], S_N: probe(11, 3), R_N: probe(11, 16), Q: probe(35, 19), Q_N: probe(35, 23), L1: ["lamp", 35, 7], L2: ["lamp", 35, 11],
  },
  wires: [
    ["P1.Y", "U1.S_N"], ["P2.Y", 19, "U1.R_N"], [[9, 7], [9, 3], "S_N.A"], [[9, 13], [9, 16], "R_N.A"], ["U1.Q", "L1.A"], [[33, 7], [33, 19], "Q.A"], ["U1.Q_N", 32, "L2.A"], [[32, 11], [32, 23], "Q_N.A"],
  ],
});
write("latch_or_flipflop", "Both parts store D. The latch follows D while CLK is 1, so changes in D get through. The flip-flop only looks at D when CLK rises.", {
  parts: { P1: pulse(4, 6, 1.25 * MHZ), P2: pulse(4, 11, MHZ / 2), U1: ["d_latch", 30, 7], U2: ["dff", 30, 15], CLK: probe(11, -2), D: probe(15, 2), LATCH: probe(37, 6), FLIPFLOP: probe(37, 14) },
  wires: [
    ["P1.Y", "U1.D"], [[23, 6], [23, 14], "U2.D"], ["P2.Y", 21, "U1.EN"], [[21, 11], [21, 16], "U2.CLK"], [[9, 11], [9, -2], "CLK.A"], [[13, 6], [13, 2], "D.A"], ["U1.Q", "LATCH.A"], ["U2.Q", "FLIPFLOP.A"],
  ],
});
write("async_or_sync_clear", "Both flip-flops load a 1 at every rising edge of CLK and share the same CLR. The asynchronous one goes to 0 as soon as CLR rises. The synchronous one waits for the next rising edge. It misses a CLR that ends before then.", {
  parts: {
    P1: pulse(4, 9, MHZ), P2: pulse(4, 14, 290_000, 20), VDD: ["vdd", 23, 5], U1: ["dff_aclr", 30, 8], U2: ["dff_sclr", 30, 20], CLK: probe(11, 0), CLR: probe(13, 4), ASYNC: probe(37, 7), SYNC: probe(37, 19),
  },
  wires: [
    ["VDD.Y", [23, 7], "U1.D"], [[23, 7], [23, 19], "U2.D"], ["P1.Y", "U1.CLK"], [[19, 9], [19, 21], "U2.CLK"], ["P2.Y", [30, 14], "U1.CLR"], [[17, 14], [17, 23], "U2.S_CLR"],
    [[9, 9], [9, 0], "CLK.A"], [[11, 14], [11, 4], "CLR.A"], ["U1.Q", "ASYNC.A"], ["U2.Q", "SYNC.A"],
  ],
});

// The times are long compared with the clock, so that the doubt is easy to see. IN changes in the setup time of U1 once every 8 clock periods.
const slowToSettle: Extra = { ideal: 0, setup: 100, hold: 1, settle: 100 };
write("synchronizer", "IN doesn't follow CLK, so it sometimes changes just before CLK rises. This breaks the setup time of U1, and a warning is expected. Q1 is then X until it settles to 0 or 1. U2 waits a whole clock period before it looks at Q1, so Q2 is clean. Real flip-flops settle much faster. Turn on Ideal for U1 to compare.", {
  parts: {
    P1: pulse(4, 7, 312_500, 50, 850), P2: pulse(4, 15, MHZ), U1: ["dff", 24, 8, slowToSettle], U2: ["dff", 40, 8, slowToSettle],
    IN: probe(11, 3), CLK: probe(11, 19), Q1: probe(32, 3), Q2: probe(48, 3), L1: ["lamp", 48, 7],
  },
  wires: [
    ["P1.Y", "U1.D"], ["P2.Y", [17, 15], [17, 9], "U1.CLK"], [[17, 15], [33, 15], [33, 9], "U2.CLK"], ["U1.Q", "U2.D"], ["U2.Q", "L1.A"],
    [[9, 7], [9, 3], "IN.A"], [[9, 15], [9, 19], "CLK.A"], [[30, 7], [30, 3], "Q1.A"], [[46, 7], [46, 3], "Q2.A"],
  ],
});

{
  write("ripple_counter", "Counts clock pulses from 0 to 15. Each flip-flop flips when the one before it goes back to 0, so it changes half as often. Changes ripple from one flip-flop to the next. Zoom in where several bits change to see this.", together(display("COUNT", [40, -3], down("Q", 3)), {
    parts: {
      P1: pulse(6, 11, MHZ), CLK: probe(12, 5),
      ...Object.fromEntries(four.flatMap((i): [string, Parts[string]][] => [[`U${i + 1}`, ["dff", 20 + 14 * i, 10]], [`Q${i}`, probe(28 + 14 * i, 5)]])),
    },
    wires: [
      ["P1.Y", "U1.CLK"], [[10, 11], [10, 5], "CLK.A"],
      ...four.flatMap((i): Path[] => {
        const x = 14 * i;
        return [
          [`U${i + 1}.QN`, [x + 25, 11], [x + 25, 14], [x + 15, 14], [x + 15, 9], `U${i + 1}.D`], [`U${i + 1}.Q`, 26 + x, `Q${i}.A`], ...(i < 3 ? [[[x + 25, 11], `U${i + 2}.CLK`] satisfies Path] : []),
        ];
      }),
    ],
    labels: four.map((i): Labels[number] => [`Q${i}`, 26 + 14 * i, 7]),
  }));
}

/** The four-bit counter with probes and a bus decoder. */
function counterBench(name: string, description: string, clear: Drawing): void {
  const rows = [2, 6, 10, 14];
  write(name, description, together(display("COUNT", [54, 7], down("Q", 3)), {
    parts: {
      P1: pulse(4, 7, MHZ), U1: ["my_counter4", 22, 6], CLK: probe(11, -2),
      ...Object.fromEntries(rows.map((y, i) => [`Q${i}`, probe(39, y)])), ...clear.parts,
    },
    wires: [["P1.Y", "U1.CLK"], [[9, 7], [9, -2], "CLK.A"], ...rows.map((_, i): Path => [`U1.Q${i}`, [32, 33, 34, 34][i]!, `Q${i}.A`]), ...(clear.wires ?? [])],
    labels: [...rows.map((y, i): Labels[number] => [`Q${i}`, 36, y]), ...(clear.labels ?? [])],
  }));
}
counterBench("synchronous_counter", "Counts from 0 to 15. All flip-flops share one clock, so all bits change at the same moment. Compare it with the ripple counter. Click CLR to hold it at 0. Double-click U1 to see how it works.", {
  parts: { CLR: ["toggle", 4, 13, { initial: 0 }] }, wires: [["CLR.Y", 17, "U1.CLR"]],
});
counterBench("decade_counter", "Counts from 0 to 9. At 9, Q3 and Q0 are both 1 and the AND gate turns on CLR. The next clock pulse returns the counter to 0. Try to make it count to 5 instead.", {
  parts: { U2: ["and2", 12, 16] }, wires: [[[5, 15], "U2.A"], [[5, 17], "U2.B"], ["U2.Y", 17, "U1.CLR"]], labels: [["Q3", 5, 15], ["Q0", 5, 17]],
});

/** Four D flip-flops in a row, each one passing its bit to the next. */
function chain(name: string, description: string, radix: string, busAt: Point, more: Drawing): void {
  write(name, description, together(display("BITS", busAt, ["Q0", "Q1", "Q2", "Q3"], radix), {
    parts: {
      P1: pulse(4, 16, MHZ), CLK: probe(10, 20),
      ...Object.fromEntries(four.flatMap((i): [string, Parts[string]][] => [[`U${i + 1}`, ["dff", 20 + 16 * i, 10]], [`Q${i}`, probe(28 + 16 * i, 20)]])), ...more.parts,
    },
    wires: [
      ["P1.Y", [63, 16]], [[8, 16], [8, 20], "CLK.A"],
      ...four.flatMap((i): Path[] => [[`U${i + 1}.CLK`, [15 + 16 * i, 11], [15 + 16 * i, 16]], [`U${i + 1}.Q`, 26 + 16 * i, `Q${i}.A`], ...(i < 3 ? [[[26 + 16 * i, 9], `U${i + 2}.D`] satisfies Path] : [])]),
      ...(more.wires ?? []),
    ],
    labels: four.map((i): Labels[number] => [`Q${i}`, 26 + 16 * i, 13]),
  }));
}
chain("shift_register", "Every clock pulse moves each bit one flip-flop to the right. DATA is 1 for one clock period out of eight. Follow that 1 through Q0, Q1, Q2 and Q3.", "Binary", [44, 0], {
  parts: { P2: pulse(4, 9, MHZ / 8, 12.5), DATA: probe(12, 4) }, wires: [["P2.Y", "U1.D"], [[10, 9], [10, 4], "DATA.A"]],
});
chain("random_sequence", "A shift register that feeds itself. The XNOR of the last two bits goes back in at the start. The sequence looks random but repeats after 15 steps. It visits every value except F.", "Hexadecimal", [30, -5], {
  parts: { U5: ["xnor2", 46, 2, { mirror: true }] },
  wires: [["U5.Y", [14, 2], [14, 9], "U1.D"], [[57, 9], [57, 3], "U5.B"], [[74, 9], [74, 1], "U5.A"]],
});
write("traffic_light", "A counter steps through eight equal times. Green lasts three, yellow one and red four. Three gates and two inverters turn the count into the lights. Try to give yellow two steps.", {
  parts: {
    P1: pulse(4, 7, MHZ), U1: ["my_counter4", 18, 6], GND: ["gnd", 15, 10], U2: ["nand2", 37, 8], U3: ["not", 37, 15], U4: ["not", 46, 19], U5: ["and2", 58, 9], U6: ["and2", 58, 18],
    GREEN: ["lamp", 65, 9, { color: PALETTE[2]!.color }], YELLOW: ["lamp", 65, 18], RED: ["lamp", 65, 24, { color: PALETTE[1]!.color }],
  },
  wires: [
    ["P1.Y", "U1.CLK"], ["U1.CLR", [15, 9], "GND.Y"], ["U1.Q0", "U2.A"], ["U1.Q1", "U2.B"], ["U1.Q2", 30, "U3.A"], [[30, 15], [30, 24], "RED.A"], ["U2.Y", "U5.A"], [[42, 8], [42, 19], "U4.A"],
    ["U3.Y", 51, "U5.B"], [[51, 15], [51, 17], "U6.A"], ["U4.Y", "U6.B"], ["U5.Y", "GREEN.A"], ["U6.Y", "YELLOW.A"],
  ],
});

// ---- More testbenches. Those with many connections use named wires.

/** One pulse for each name, the first one fastest, so that together they count through all combinations. Each has a probe and a named wire. */
function countingInputs(names: string[], x = 4, y = 4): Required<Pick<Drawing, "parts" | "wires" | "labels">> {
  return {
    parts: Object.fromEntries(names.flatMap((n, i): [string, Parts[string]][] => [[`P${i + 1}`, pulse(x, y + 4 * i, MHZ / 2 ** i)], [n, probe(x + 10, y + 4 * i)]])),
    wires: names.map((n, i): Path => [`P${i + 1}.Y`, `${n}.A`]),
    labels: names.map((n, i): Labels[number] => [n, x + 4, y + 4 * i]),
  };
}
write("aoi_gate", `Y is 0 while A and B are both 1, or while C is 1. ${INSIDE} An AND, an OR and an inverter would do the same with more transistors.`, {
  parts: {
    P1: pulse(4, 5, MHZ), P2: pulse(4, 9, MHZ / 2), P3: pulse(4, 13, MHZ / 4), U1: ["my_aoi", 24, 6], A: probe(11, -1), B: probe(13, 3), C: probe(11, 16), Y: probe(38, 15), L1: ["lamp", 38, 7],
  },
  wires: [
    ["P1.Y", 20, "U1.A"], ["P2.Y", "U1.B"], ["P3.Y", 20, "U1.C"], [[9, 5], [9, -1], "A.A"], [[11, 9], [11, 3], "B.A"], [[9, 13], [9, 16], "C.A"], ["U1.Y", "L1.A"], [[36, 7], [36, 15], "Y.A"],
  ],
});
write("tristate_bus", "Two senders share one wire. SEL chooses which one drives it, and the other one lets go. Each sender inverts its input. BUS shows the opposite of D1 while SEL is 1, and of D0 while SEL is 0. Double-click U2 to see how it lets go.", together(countingInputs(["D0", "D1", "SEL"]), {
  parts: { U1: ["not", 27, 11], U2: ["my_tristate", 36, 4], U3: ["my_tristate", 36, 12], BUS: probe(54, 9) },
  wires: [["U1.Y", 32, "U2.EN"], ["U2.Y", 51, "BUS.A"], ["U3.Y", 51, "BUS.A"]],
  nets: { "U2.A": "D0", "U1.A": "SEL", "U3.A": "D1", "U3.EN": "SEL" },
}));

write("de_morgan", "NOT (A AND B) is the same as (NOT A) OR (NOT B). Both circuits share the same inputs, and Y1 and Y2 always agree.", {
  parts: { P1: pulse(4, 4, MHZ), P2: pulse(4, 8, MHZ / 2), A: probe(11, -4), B: probe(13, 0), U1: ["nand2", 32, 5], U2: ["not", 25, 12], U3: ["not", 25, 17], U4: ["or2", 36, 14], Y1: probe(44, 5), Y2: probe(44, 14) },
  wires: [
    ["P1.Y", "U1.A"], ["P2.Y", [19, 8]], [[9, 4], [9, -4], "A.A"], [[11, 8], [11, 0], "B.A"], [[17, 4], [17, 12], "U2.A"], [[19, 17], [19, 6], "U1.B"], [[19, 17], "U3.A"],
    ["U2.Y", 30, "U4.A"], ["U3.Y", 30, "U4.B"], ["U1.Y", "Y1.A"], ["U4.Y", "Y2.A"],
  ],
});
write("majority_vote", "Y is 1 when at least two of the three inputs are 1. One AND gate checks each pair of inputs, and an OR gate collects the results. This form is called a sum of products.", together(countingInputs(["A", "B", "C"]), {
  parts: { U1: ["and2", 30, 3], U2: ["and2", 30, 9], U3: ["and2", 30, 15], U4: ["or3", 41, 9], Y: probe(49, 14), L1: ["lamp", 49, 9] },
  wires: [["U1.Y", 36, "U4.A"], ["U2.Y", "U4.B"], ["U3.Y", 36, "U4.C"], ["U4.Y", "L1.A"], [[46, 9], [46, 14], "Y.A"]],
  nets: { "U1.A": "A", "U1.B": "B", "U2.A": "A", "U2.B": "C", "U3.A": "B", "U3.B": "C" },
}));
write("majority_from_mux", "A multiplexer can replace any small circuit. A and B choose one of four inputs, and each of these is 0, C or 1. The result matches the majority vote made from gates. Change the inputs to make a different function.", together(countingInputs(["C", "B", "A"]), {
  parts: { U1: ["mux4", 34, 8], GND: ["gnd", 22, 5], VDD: ["vdd", 22, 11], Y: probe(42, 13), L1: ["lamp", 42, 8] },
  wires: [["U1.D0", "GND.Y"], ["U1.D3", "VDD.Y"], ["U1.Y", "L1.A"], [[39, 8], [39, 13], "Y.A"]],
  nets: { "U1.D1": "C", "U1.D2": "C", "U1.S0": "B", "U1.S1": "A" },
}));
write("decoder", "Turns a number of two bits into one of four signals. S1 and S0 count from 0 to 3. Exactly one output is 1 at any time.", together(countingInputs(["S0", "S1"]), {
  parts: {
    U5: ["not", 12, 14], U6: ["not", 12, 19],
    ...Object.fromEntries(four.flatMap((i): [string, Parts[string]][] => [[`U${i + 1}`, ["and2", 32, 3 + 6 * i]], [`Y${i}`, probe(39, 3 + 6 * i)]])),
  },
  wires: four.map((i): Path => [`U${i + 1}.Y`, `Y${i}.A`]),
  nets: {
    "U5.A": "S0", "U5.Y": "S0_N", "U6.A": "S1", "U6.Y": "S1_N",
    ...Object.fromEntries(four.flatMap((i) => [[`U${i + 1}.A`, i & 2 ? "S1" : "S1_N"], [`U${i + 1}.B`, i & 1 ? "S0" : "S0_N"]])),
  },
}));
write("priority_encoder", "Y1 and Y0 give the number of the highest input that is 1. VALID is 0 when no input is 1, because the number means nothing then.", together(countingInputs(["I0", "I1", "I2", "I3"]), {
  parts: { U1: ["or2", 31, 4], U2: ["not", 27, 11], U3: ["and2", 36, 12], U4: ["or2", 48, 13], U5: ["or2", 31, 20], U6: ["or2", 48, 21], Y1: probe(56, 4), Y0: probe(56, 13), VALID: probe(56, 21) },
  wires: [["U1.Y", "Y1.A"], ["U2.Y", "U3.A"], ["U3.Y", "U4.A"], ["U4.Y", "Y0.A"], ["U5.Y", "U6.A"], ["U6.Y", "VALID.A"]],
  labels: [["Y1", 40, 4]],
  nets: { "U1.A": "I3", "U1.B": "I2", "U2.A": "I2", "U3.B": "I1", "U4.B": "I3", "U5.A": "I0", "U5.B": "I1", "U6.B": "Y1" },
}));
write("comparator", "Compares two numbers of two bits. A equals B when both pairs of bits are the same. A is greater when its high bit wins. If the high bits are the same, the low bits decide. Otherwise A is less.", together(
  countingInputs(["A0", "A1", "B0", "B1"]), display("A", [7, 28], ["A1", "A0"]), display("B", [19, 28], ["B1", "B0"]), {
    parts: {
      U1: ["xnor2", 32, 4], U2: ["xnor2", 32, 10], U3: ["and2", 45, 7], U4: ["not", 32, 19], U5: ["and2", 45, 18], U6: ["not", 32, 26], U7: ["and2", 45, 25], U8: ["and2", 57, 26],
      U9: ["or2", 69, 19], U10: ["nor2", 69, 33], EQUAL: probe(77, 7), GREATER: probe(77, 19), LESS: probe(77, 33),
    },
    wires: [["U1.Y", 39, "U3.A"], ["U2.Y", 39, "U3.B"], ["U3.Y", "EQUAL.A"], ["U4.Y", "U5.B"], ["U6.Y", "U7.B"], ["U7.Y", "U8.A"], ["U5.Y", "U9.A"], ["U8.Y", 63, "U9.B"], ["U9.Y", "GREATER.A"], ["U10.Y", "LESS.A"]],
    labels: [["SAME1", 35, 4], ["EQ", 50, 7], ["GT", 73, 19]],
    nets: { "U1.A": "A1", "U1.B": "B1", "U2.A": "A0", "U2.B": "B0", "U4.A": "B1", "U5.A": "A1", "U6.A": "B0", "U7.A": "A0", "U8.B": "SAME1", "U10.A": "EQ", "U10.B": "GT" },
  },
));
write("parity", "The sender adds PARITY to make the number of ones even. The receiver checks this and turns on ERROR when the number is odd. Click FLIP to damage D0 on its way. Two damaged bits would cancel out and go unnoticed.", together(countingInputs(["D0", "D1", "D2", "D3"]), {
  parts: {
    U1: ["xor2", 32, 4], U2: ["xor2", 32, 10], U3: ["xor2", 45, 7], PARITY: probe(56, 7), FLIP: ["toggle", 4, 24, { initial: 0 }],
    U4: ["xor2", 32, 20], U5: ["xor2", 45, 21], U6: ["xor2", 45, 28], U7: ["xor2", 57, 24], U8: ["xor2", 69, 25], ERROR: ["lamp", 76, 25, { color: PALETTE[1]!.color }],
  },
  wires: [
    ["U1.Y", 39, "U3.A"], ["U2.Y", 39, "U3.B"], ["U3.Y", "PARITY.A"], ["FLIP.Y", [14, 24]], ["U4.Y", "U5.A"], ["U5.Y", 51, "U7.A"], ["U6.Y", 51, "U7.B"], ["U7.Y", "U8.A"], ["U8.Y", "ERROR.A"],
  ],
  labels: [["P", 50, 7], ["FLIP", 9, 24]],
  nets: { "U1.A": "D0", "U1.B": "D1", "U2.A": "D2", "U2.B": "D3", "U4.A": "D0", "U4.B": "FLIP", "U5.B": "D1", "U6.A": "D2", "U6.B": "D3", "U8.B": "P" },
}));
write("half_adder", "Adds two bits. SUM is 1 when one of them is 1. CARRY is 1 when both are 1. Double-click U1 to see the two gates inside.", {
  parts: { P1: pulse(4, 5, MHZ), P2: pulse(4, 9, MHZ / 2), U1: ["my_half_adder", 24, 4], A: probe(11, 1), B: probe(11, 13), SUM: probe(40, 15), CARRY: probe(40, 19), L1: ["lamp", 40, 5], L2: ["lamp", 40, 9] },
  wires: [
    ["P1.Y", "U1.A"], ["P2.Y", 19, "U1.B"], [[9, 5], [9, 1], "A.A"], [[9, 9], [9, 13], "B.A"], ["U1.SUM", "L1.A"], [[38, 5], [38, 15], "SUM.A"], ["U1.CARRY", 36, "L2.A"], [[36, 9], [36, 19], "CARRY.A"],
  ],
});
write("multiplier", "Multiplies two numbers of two bits, as on paper. Each AND gate multiplies two bits. The half adders add up the columns.", together(
  countingInputs(["A0", "A1", "B0", "B1"]), display("A", [7, 28], ["A1", "A0"]), display("B", [19, 28], ["B1", "B0"]), display("PRODUCT", [74, 24], ["P3", "P2", "P1", "P0"]), {
    parts: { U1: ["and2", 32, 4], U2: ["and2", 32, 10], U3: ["and2", 32, 16], U4: ["and2", 32, 22], U5: ["my_half_adder", 42, 9], U6: ["my_half_adder", 60, 11] },
    wires: [["U2.Y", "U5.A"], ["U3.Y", 38, "U5.B"], ["U5.CARRY", "U6.A"], ["U4.Y", 56, "U6.B"], ["U1.Y", [39, 4]]],
    labels: [["P0", 36, 4]],
    nets: { "U1.A": "A0", "U1.B": "B0", "U2.A": "A1", "U2.B": "B0", "U3.A": "A0", "U3.B": "B1", "U4.A": "A1", "U4.B": "B1", "U5.SUM": "P1", "U6.SUM": "P2", "U6.CARRY": "P3" },
  },
));
{
  const bits = four.map((i) => 5 + 4 * i);
  write("adder_subtractor", "Adds B to A while SUB is 0, and subtracts B from A while SUB is 1. To subtract, the XOR gates invert B and SUB adds 1 through the carry input. The numbers are signed, from -8 to 7. A result outside that range wraps around. Click SUB and B0 to B3 to try other sums.", together(
    display("A", [58, 6], down("A", 3), "Signed decimal"), display("B", [70, 6], down("B", 3), "Signed decimal"), display("RESULT", [64, 20], down("S", 3), "Signed decimal"), {
      parts: {
        ...Object.fromEntries(four.flatMap((i): [string, Parts[string]][] => [
          [`P${i}`, pulse(4, bits[i]!, MHZ / 2 ** i)], [`IN${i}`, ["toggle", 4, 24 + 4 * i, { initial: i < 2 ? 1 : 0 }]], [`X${i}`, ["xor2", 22, 5 + 6 * i]],
        ])),
        SUB: ["toggle", 4, 42, { initial: 1 }], U1: ["my_adder4", 36, 4],
      },
      wires: [...four.flatMap((i): Path[] => [[`P${i}.Y`, [11, bits[i]!]], [`IN${i}.Y`, [11, 24 + 4 * i]]]), ["SUB.Y", [11, 42]]],
      labels: [...four.flatMap((i): Labels => [[`A${i}`, 8, bits[i]!], [`B${i}`, 8, 24 + 4 * i]]), ["SUB", 8, 42]],
      nets: {
        "U1.CIN": "SUB",
        ...Object.fromEntries(four.flatMap((i) => [[`X${i}.A`, `B${i}`], [`X${i}.B`, "SUB"], [`X${i}.Y`, `X${i}`], [`U1.A${i}`, `A${i}`], [`U1.B${i}`, `X${i}`], [`U1.S${i}`, `S${i}`]])),
      },
    },
  ));
}
write("alu_slice", "One bit of the part of a processor that calculates. All four operations are always worked out. OP1 and OP0 choose AND, OR, XOR or ADD as the result.", together(countingInputs(["A", "B", "CIN", "OP0", "OP1"]), {
  parts: { U1: ["and2", 32, 4], U2: ["or2", 32, 10], U3: ["xor2", 32, 16], U4: ["my_full_adder", 30, 21], U5: ["mux4", 51, 13], Y: probe(59, 13), COUT: probe(59, 24) },
  wires: [["U1.Y", 44, "U5.D0"], ["U2.Y", 42, "U5.D1"], ["U3.Y", 42, "U5.D2"], ["U4.SUM", 44, "U5.D3"], ["U5.Y", "Y.A"], ["U4.COUT", "COUT.A"]],
  nets: { "U1.A": "A", "U1.B": "B", "U2.A": "A", "U2.B": "B", "U3.A": "A", "U3.B": "B", "U4.A": "A", "U4.B": "B", "U4.CIN": "CIN", "U5.S0": "OP0", "U5.S1": "OP1" },
}));
write("gray_code", "Only one bit of a Gray code changes at each step. In a binary count, several bits can change at once. Each bit is the XOR of two neighbors in the count. The highest bit stays the same.", together(
  display("COUNT", [18, 24], down("Q", 3)), display("GRAY", [32, 24], ["Q3", "G2", "G1", "G0"], "Binary"), {
    parts: {
      P1: pulse(4, 7, MHZ), GND: ["gnd", 15, 9], U1: ["my_counter4", 18, 6], ...Object.fromEntries([0, 1, 2].flatMap((i): [string, Parts[string]][] => [[`U${i + 2}`, ["xor2", 44, 3 + 6 * i]], [`G${i}`, probe(54, 3 + 6 * i)]])),
      G3: probe(54, 21),
    },
    wires: [["P1.Y", "U1.CLK"], ["U1.CLR", "GND.Y"], ...[0, 1, 2].map((i): Path => [`U${i + 2}.Y`, `G${i}.A`]), [[37, 21], "G3.A"]],
    labels: [["Q3", 37, 21], ...[0, 1, 2].map((i): Labels[number] => [`G${i}`, 48, 3 + 6 * i])],
    nets: { ...Object.fromEntries(four.map((i) => [`U1.Q${i}`, `Q${i}`])), ...Object.fromEntries([0, 1, 2].flatMap((i) => [[`U${i + 2}.A`, `Q${i}`], [`U${i + 2}.B`, `Q${i + 1}`]])) },
  },
));

write("master_slave", "A flip-flop made from two latches. The first latch follows D while CLK is 0. When CLK rises, the first latch holds and the second one passes its value on. Q only changes at a rising edge.", {
  parts: {
    P1: pulse(4, 6, 1.25 * MHZ), P2: pulse(4, 11, MHZ / 2), U1: ["d_latch", 32, 7], U2: ["d_latch", 46, 7], U3: ["not", 22, 8], CLK: probe(11, -2), D: probe(15, 2), MIDDLE: probe(41, 1), Q: probe(54, 6),
  },
  wires: [
    ["P1.Y", "U1.D"], ["P2.Y", [40, 11], [40, 8], "U2.EN"], [[17, 11], [17, 8], "U3.A"], ["U3.Y", "U1.EN"], ["U1.Q", "U2.D"], ["U2.Q", "Q.A"],
    [[9, 11], [9, -2], "CLK.A"], [[13, 6], [13, 2], "D.A"], [[38, 6], [38, 1], "MIDDLE.A"],
  ],
});
write("jk_modes", "Shows what a JK flip-flop does at each rising edge of CLK. It holds while J and K are 0. J alone sets it and K alone resets it. Both together flip it.", {
  parts: { P1: pulse(4, 7, MHZ / 4), P2: pulse(4, 11, MHZ / 8), P3: pulse(4, 15, MHZ), U1: ["jkff", 30, 8], J: probe(11, 0), K: probe(13, 4), CLK: probe(11, 19), Q: probe(38, 7) },
  wires: [["P1.Y", "U1.J"], ["P2.Y", 20, "U1.K"], ["P3.Y", 22, "U1.CLK"], [[9, 7], [9, 0], "J.A"], [[11, 11], [11, 4], "K.A"], [[9, 15], [9, 19], "CLK.A"], ["U1.Q", "Q.A"]],
});
write("edge_detector", "PULSE is 1 for one clock period each time IN goes from 0 to 1. It doesn't matter how long IN stays 1. U1 copies IN at each rising edge of CLK, and U2 keeps the copy before it. The AND gate looks for a new 1 after an old 0.", {
  parts: { P1: pulse(4, 6, 140_000, 50, 200), P2: pulse(4, 14, MHZ), U1: ["dff", 22, 7], U2: ["dff", 36, 7], U3: ["and2", 50, 5], IN: probe(11, 2), CLK: probe(11, 18), PULSE: probe(58, 5) },
  wires: [
    ["P1.Y", "U1.D"], ["P2.Y", [31, 14], [31, 8], "U2.CLK"], [[17, 14], [17, 8], "U1.CLK"], ["U1.Q", "U2.D"], [[28, 6], [28, 2], [45, 2], [45, 4], "U3.A"], ["U2.QN", 43, "U3.B"], ["U3.Y", "PULSE.A"],
    [[9, 6], [9, 2], "IN.A"], [[9, 14], [9, 18], "CLK.A"],
  ],
});

write("register", "Stores a number of four bits. DATA counts all the time. STORED takes its value at the rising edge of CLK while EN is 1, and holds it in between. Stop and select the register to change its width.", together(
  display("D", [18, 27], down("D", 3)), display("Q", [44, 27], down("Q", 3)),
  display("DATA", [28, 27], down("D", 3), "Decimal", "bus_probe"), display("STORED", [54, 27], down("Q", 3), "Decimal", "bus_probe"), {
    parts: {
      P1: pulse(4, 7, MHZ), P2: pulse(4, 17, MHZ / 5, 20), CLK: probe(14, 3), LOAD: probe(14, 17), GND: ["gnd", 15, 9], U1: ["my_counter4", 18, 6], U2: ["register_en", 46, 6, { bits: 4 }],
    },
    wires: [["P1.Y", "U1.CLK"], [[11, 7], [11, 3], "CLK.A"], ["U1.CLR", "GND.Y"], ["P2.Y", "LOAD.A"]],
    labels: [["CLK", 7, 7], ["LOAD", 7, 17]],
    nets: { "U2.CLK": "CLK", "U2.EN": "LOAD", ...Object.fromEntries(four.flatMap((i) => [[`U1.Q${i}`, `D${i}`], [`U2.D${i}`, `D${i}`], [`U2.Q${i}`, `Q${i}`]])) },
  },
));

/** A register whose next value comes from an adder. */
function addingRegister(name: string, description: string, more: Drawing): void {
  write(name, description, together({
    parts: { P1: pulse(4, 4, MHZ), CLK: probe(12, 4), U1: ["my_adder4", 26, 4], U2: ["my_register4", 48, 4] },
    wires: [["P1.Y", "CLK.A"]], labels: [["CLK", 8, 4]],
    nets: { "U2.CLK": "CLK", ...Object.fromEntries(four.flatMap((i) => [[`U1.A${i}`, `Q${i}`], [`U1.S${i}`, `S${i}`], [`U2.D${i}`, `S${i}`], [`U2.Q${i}`, `Q${i}`]])) },
  }, more));
}
addingRegister("accumulator", "TOTAL grows by STEP at every clock pulse. The adder works out the next total, and the register stores it when CLK rises. The count wraps around after 15. Click B0 to B3 to change the step. Click CLR to start over.", together(
  display("STEP", [68, 6], down("B", 3)), display("TOTAL", [68, 18], down("Q", 3)), {
    parts: { ...Object.fromEntries(four.map((i) => [`IN${i}`, ["toggle", 4, 9 + 4 * i, { initial: i < 2 ? 1 : 0 }] satisfies Parts[string]])), CLR: ["toggle", 4, 26, { initial: 0 }], GND: ["gnd", 19, 5] },
    wires: [...four.map((i): Path => [`IN${i}.Y`, [11, 9 + 4 * i]]), ["CLR.Y", [11, 26]], ["U1.CIN", "GND.Y"]],
    labels: [...four.map((i): Labels[number] => [`B${i}`, 8, 9 + 4 * i]), ["CLR", 8, 26]],
    nets: { "U2.CLR": "CLR", ...Object.fromEntries(four.map((i) => [`U1.B${i}`, `B${i}`])) },
  },
));
addingRegister("up_down_counter", "Counts up while DOWN is 0, and down while DOWN is 1. The adder adds 0001 to go up and 1111 to go down, because 1111 means -1. Compare it with the accumulator.", together(display("COUNT", [68, 10], down("Q", 3)), {
  parts: { P2: pulse(4, 9, MHZ / 16), DOWN: probe(12, 9), VDD: ["vdd", 10, 16], GND: ["gnd", 19, 5], GND2: ["gnd", 43, 16] },
  wires: [["P2.Y", "DOWN.A"], ["VDD.Y", [10, 18], [14, 18]], ["U1.CIN", "GND.Y"], ["U2.CLR", [43, 15], "GND2.Y"]],
  labels: [["DOWN", 8, 9], ["ONE", 11, 18]],
  nets: { "U1.B0": "ONE", "U1.B1": "DOWN", "U1.B2": "DOWN", "U1.B3": "DOWN" },
}));

chain("ring_counter", "A single 1 goes around in a circle. Each output is on for one clock period out of four. The NOR gate adds a new 1 when Q0, Q1 and Q2 are all 0. This also starts the circle.", "Binary", [30, -8], {
  parts: { U5: ["nor3", 46, 0, { mirror: true }] },
  wires: [["U5.Y", [14, 0], [14, 9], "U1.D"], [[26, 9], [26, 4], [53, 4], [53, -1], "U5.A"], [[42, 9], [42, 5], [55, 5], [55, 0], "U5.B"], [[58, 9], [58, 1], "U5.C"]],
});
chain("johnson_counter", "A shift register that receives the opposite of its last bit. It fills up with ones and then with zeros. Four flip-flops give eight steps, and only one bit changes at each step.", "Binary", [44, -2], {
  parts: {}, wires: [["U4.QN", [72, 11], [72, 4], [14, 4], [14, 9], "U1.D"]],
});
write("sequence_detector", "Looks for 1, 0, 1 in the bits of X, one bit per clock pulse. Two flip-flops remember how much of the sequence has appeared. FOUND is 1 after the last bit. The end of one match can be the start of the next.", together({
  parts: {
    P1: pulse(4, 7, MHZ), CLK: probe(14, 3), GND: ["gnd", 15, 9], U1: ["my_counter4", 18, 6], U2: ["xor2", 46, 8], X: probe(58, 8),
    U3: ["not", 16, 24], U4: ["and2", 28, 25], U5: ["not", 16, 33], U6: ["and2", 28, 34], U7: ["and2", 40, 35], U8: ["or2", 52, 27], S1: ["dff", 65, 28], S0: ["dff", 65, 37], U9: ["and2", 80, 28], FOUND: probe(88, 28),
  },
  wires: [
    ["P1.Y", "U1.CLK"], [[11, 7], [11, 3], "CLK.A"], ["U1.CLR", "GND.Y"], ["U2.Y", "X.A"], ["U3.Y", "U4.A"], ["U5.Y", "U6.A"], ["U6.Y", "U7.A"], ["U4.Y", 47, "U8.A"], ["U7.Y", 47, "U8.B"], ["U8.Y", "S1.D"], ["U9.Y", "FOUND.A"],
  ],
  labels: [["CLK", 7, 7], ["X", 51, 8]],
  nets: {
    "U1.Q0": "Q0", "U1.Q2": "Q2", "U2.A": "Q0", "U2.B": "Q2", "U3.A": "X", "U4.B": "S0", "U5.A": "S0", "U6.B": "X", "U7.B": "S1", "S1.CLK": "CLK", "S0.CLK": "CLK", "S0.D": "X", "S1.Q": "S1", "S0.Q": "S0", "U9.A": "S1", "U9.B": "S0",
  },
}));
