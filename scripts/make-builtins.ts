/** Writes the built-in library files. Run with: npm run builtins */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serializeComponent } from "../src/model/file.ts";
import { RADIXES } from "../src/engine/bus.ts";
import { SET_CLEAR } from "../src/engine/logic.ts";
import { TIMING } from "../src/engine/timing.ts";
import { gateSymbol, sizedSymbol } from "../src/model/sized-symbols.ts";
import { levelSettings } from "../src/model/levels.ts";
import { REGISTERS, SIZES } from "../src/model/sizes.ts";
import type { ParamDef, PinDir, Point, Shape, SymbolPin } from "../src/model/types.ts";

const OUT = join(import.meta.dirname, "..", "library", "builtin");

const round = (n: number) => Math.round(n * 1000) / 1000;
const line = (...points: Point[]): Shape => ({ type: "line", points: points.map(([x, y]) => [round(x), round(y)]) });
const rect = (x: number, y: number, w: number, h: number): Shape => ({ type: "rect", x, y, w, h });
const circle = (x: number, y: number, r: number): Shape => ({ type: "circle", x, y, r });
const text = (x: number, y: number, t: string, align: "left" | "center" | "right" = "center", size = 1): Shape => ({
  type: "text", x, y, text: t, size, align,
});
const pin = (name: string, dir: PinDir, x: number, y: number): SymbolPin => ({ name, dir, x, y });

function write(
  category: string,
  name: string,
  description: string,
  shapes: Shape[],
  pins: SymbolPin[],
  params: ParamDef[] = [],
): void {
  const path = join(OUT, category, `${name}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, serializeComponent({ format: 1, name, description, builtin: { kind: name, params }, symbol: { shapes, pins } }));
}

// Power
write("power", "vdd", "The power supply, such as a battery. Always 1.", [line([0, 0], [0, -1]), line([-1, -1], [1, -1]), text(0, -1.7, "VDD")], [pin("Y", "out", 0, 0)]);
write(
  "power", "gnd", "Constant 0: ground.",
  [line([0, 0], [0, 1]), line([-1, 1], [1, 1]), line([-0.6, 1.4], [0.6, 1.4]), line([-0.2, 1.8], [0.2, 1.8])],
  [pin("Y", "out", 0, 0)],
);

// Transistors. PMOS has its source at the top, because it is normally connected to VDD.
for (const p of [false, true]) {
  write(
    "transistors", p ? "pmos" : "nmos",
    p ? "Switch that is on when its gate is 0." : "Switch that is on when its gate is 1.",
    [
      line([-2, 0], [p ? -1.5 : -1, 0]),
      ...(p ? [circle(-1.25, 0, 0.25)] : []),
      line([-1, -1], [-1, 1]),
      line([-0.6, -1], [-0.6, 1]),
      line([-0.6, -1], [0, -1], [0, -2]),
      line([-0.6, 1], [0, 1], [0, 2]),
    ],
    [pin("G", "in", -2, 0), pin("D", "inout", 0, p ? 2 : -2), pin("S", "inout", 0, p ? -2 : 2)],
  );
}

// Gates
/** The same from every input to the output. */
const DELAY: ParamDef = { name: "delay", type: "integer", default: 1, min: 1, max: 1_000_000, unit: "ns" };
const writeGate = (name: string, description: string, [shapes, pins]: [Shape[], SymbolPin[]]) => write("gates", name, description, shapes, pins, [DELAY]);
const gate = (base: "buffer" | "and" | "or" | "xor", inverted: boolean, count: number): [Shape[], SymbolPin[]] => {
  const { shapes, pins } = gateSymbol(base, inverted, [..."ABCD"].slice(0, count));
  return [shapes, pins];
};

writeGate("buffer", "Output equals the input.", gate("buffer", false, 1));
writeGate("not", "Inverter. The output is the opposite of the input.", gate("buffer", true, 1));
for (const n of [2, 3, 4]) {
  writeGate(`and${n}`, "1 when every input is 1.", gate("and", false, n));
  writeGate(`nand${n}`, "0 when every input is 1.", gate("and", true, n));
  writeGate(`or${n}`, "1 when at least one input is 1.", gate("or", false, n));
  writeGate(`nor${n}`, "0 when at least one input is 1.", gate("or", true, n));
  writeGate(`xor${n}`, n === 2 ? "1 when the inputs differ." : "1 when an odd number of inputs are 1.", gate("xor", false, n));
  writeGate(`xnor${n}`, n === 2 ? "1 when the inputs are equal." : "1 when an even number of inputs are 1.", gate("xor", true, n));
}

/** A part whose number of pins is a setting. The file has the symbol for the default size. */
function writeSized(category: string, kind: string, description: string, params: ParamDef[] = []): void {
  const { shapes, pins } = sizedSymbol(kind)!;
  write(category, kind, description, shapes, pins, [SIZES[kind]!, ...params]);
}
writeSized("gates", "and_n", "1 when every input is 1. The number of inputs is adjustable.", [DELAY]);
writeSized("gates", "nand_n", "0 when every input is 1. The number of inputs is adjustable.", [DELAY]);
writeSized("gates", "or_n", "1 when at least one input is 1. The number of inputs is adjustable.", [DELAY]);
writeSized("gates", "nor_n", "0 when at least one input is 1. The number of inputs is adjustable.", [DELAY]);
writeSized("gates", "xor_n", "1 when an odd number of inputs are 1. The number of inputs is adjustable.", [DELAY]);
writeSized("gates", "xnor_n", "1 when an even number of inputs are 1. The number of inputs is adjustable.", [DELAY]);

// MUXes
writeSized("muxes", "mux_n", "The number on the select inputs chooses which data input goes to Y. S0 is the lowest bit. A number that is too high chooses the last input. The number of data inputs is adjustable.");
write(
  "muxes", "mux2", "Y is D0 when S is 0, and D1 when S is 1.",
  [
    line([-1, -3], [1, -2], [1, 2], [-1, 3], [-1, -3]),
    line([-2, -1], [-1, -1]), line([-2, 1], [-1, 1]), line([1, 0], [2, 0]), line([0, 3], [0, 2.5]),
    text(-0.7, -1, "0", "left"), text(-0.7, 1, "1", "left"), text(0, 1.9, "S", "center", 0.7),
  ],
  [pin("D0", "in", -2, -1), pin("D1", "in", -2, 1), pin("S", "in", 0, 3), pin("Y", "out", 2, 0)],
);
write(
  "muxes", "mux3", "S1 and S0 choose which of D0 to D2 goes to Y. S1 is the higher bit. D2 is also chosen when both are 1.",
  [
    line([-2, -4], [2, -2], [2, 2], [-2, 4], [-2, -4]),
    ...[-2, 0, 2].flatMap((y, i) => [line([-3, y], [-2, y]), text(-1.7, y, String(i), "left")]),
    line([2, 0], [3, 0]), line([-1, 4], [-1, 3.5]), line([1, 4], [1, 2.5]),
    text(-1, 2.9, "S1", "center", 0.7), text(1, 1.9, "S0", "center", 0.7),
  ],
  [
    ...[-2, 0, 2].map((y, i) => pin(`D${i}`, "in", -3, y)),
    pin("S0", "in", 1, 4), pin("S1", "in", -1, 4), pin("Y", "out", 3, 0),
  ],
);
write(
  "muxes", "mux4", "S1 and S0 choose which of D0 to D3 goes to Y. S1 is the higher bit.",
  [
    line([-2, -5], [2, -3], [2, 3], [-2, 5], [-2, -5]),
    ...[-3, -1, 1, 3].flatMap((y, i) => [line([-3, y], [-2, y]), text(-1.7, y, String(i), "left")]),
    line([2, 0], [3, 0]), line([-1, 5], [-1, 4.5]), line([1, 5], [1, 3.5]),
    text(-1, 3.9, "S1", "center", 0.7), text(1, 2.9, "S0", "center", 0.7),
  ],
  [
    ...[-3, -1, 1, 3].map((y, i) => pin(`D${i}`, "in", -3, y)),
    pin("S0", "in", 1, 5), pin("S1", "in", -1, 5), pin("Y", "out", 3, 0),
  ],
);

// Storage

/**
 * Inputs that wait for the clock or act on their own are on the left. SET at the top and CLR at the
 * bottom act at once, which is how textbooks draw them.
 */
function storage(name: string, description: string, inputs: string[]): void {
  const left = inputs.filter((p) => p !== "SET" && p !== "CLR");
  // CLR needs a row of its own when the lowest input on the left has a name beside it.
  const crowded = inputs.includes("CLR") && left.length > 1 && left.at(-1) !== "CLK";
  const height = 2 * Math.max(2, left.length) + (crowded ? 1 : 0);
  const top = -2;
  const bottom = top + height;
  const shapes: Shape[] = [rect(-2, top, 4, height)];
  const pins: SymbolPin[] = [];
  left.forEach((p, i) => {
    const y = top + 1 + 2 * i;
    const inverted = p.endsWith("_N");
    shapes.push(line([-3, y], [inverted ? -2.5 : -2, y]));
    if (inverted) shapes.push(circle(-2.25, y, 0.25));
    if (p === "CLK") shapes.push(line([-2, y - 0.5], [-1.4, y], [-2, y + 0.5]));
    else shapes.push(text(-1.7, y, p.replace(/^S_(?=SET|CLR)|_N$/, ""), "left"));
    pins.push(pin(p, "in", -3, y));
  });
  if (inputs.includes("SET")) {
    shapes.push(line([0, top - 1], [0, top]), text(0, top + 0.6, "SET", "center", 0.8));
    pins.push(pin("SET", "in", 0, top - 1));
  }
  if (inputs.includes("CLR")) {
    shapes.push(line([0, bottom], [0, bottom + 1]), text(0, bottom - 0.6, "CLR", "center", 0.8));
    pins.push(pin("CLR", "in", 0, bottom + 1));
  }
  shapes.push(line([2, -1], [3, -1]), text(1.7, -1, "Q", "right"));
  shapes.push(circle(2.25, 1, 0.25), line([2.5, 1], [3, 1]), text(1.7, 1, "Q\u0305", "right"));
  pins.push(pin("Q", "out", 3, -1), pin("QN", "out", 3, 1));
  write("storage", name, description, shapes, pins, inputs.includes("CLK") || inputs.includes("EN") ? [...levelSettings(inputs), ...TIMING] : []);
}

/** What the set and clear inputs of a part do. */
function setClearText(inputs: readonly string[]): string {
  const [set, clear] = [inputs.some((p) => p.endsWith("SET")), inputs.some((p) => p.endsWith("CLR"))];
  if (!set && !clear) return "";
  const what = set && clear ? "SET makes Q 1 and CLR makes Q 0" : set ? "SET makes Q 1" : "CLR makes Q 0";
  const when = inputs.some((p) => p.startsWith("S_")) ? "when CLK rises" : "at once, without waiting for CLK";
  return ` ${what} ${when}.${set && clear ? " CLR wins if both are on." : ""}`;
}

storage("sr_latch", "S sets Q to 1 and R resets it to 0. Avoid turning both on.", ["S", "R"]);
storage("sr_latch_en", "SR latch that only listens to S and R while EN is 1.", ["S", "EN", "R"]);
storage("sr_latch_n", "SR latch as made from NAND gates. A 0 on S sets Q, and a 0 on R resets it. Avoid setting both to 0.", ["S_N", "R_N"]);
const D_LATCH = "Q follows D while EN is 1, and holds while EN is 0.";
storage("d_latch", D_LATCH, ["D", "EN"]);
storage("d_latch_set", `${D_LATCH} SET makes Q 1 in either case.`, ["D", "EN", "SET"]);
storage("d_latch_clr", `${D_LATCH} CLR makes Q 0 in either case.`, ["D", "EN", "CLR"]);
storage("d_latch_set_clr", `${D_LATCH} SET makes Q 1 and CLR makes Q 0 in either case. CLR wins if both are on.`, ["D", "EN", "SET", "CLR"]);
for (const [suffix, extra] of SET_CLEAR) {
  storage(`dff${suffix}`, `Q takes the value of D when CLK rises.${setClearText(extra)}`, ["D", "CLK", ...extra]);
  storage(`jkff${suffix}`, `When CLK rises, J sets Q and K resets it. Both together flip Q.${setClearText(extra)}`, ["J", "K", "CLK", ...extra]);
  storage(`tff${suffix}`, `Q flips when CLK rises, if T is 1.${setClearText(extra)}`, ["T", "CLK", ...extra]);
}
const DFF_EN = "Q takes the value of D when CLK rises, if EN is 1.";
storage("dff_en", DFF_EN, ["D", "CLK", "EN"]);
storage("dff_en_aclr", `${DFF_EN}${setClearText(["CLR"])}`, ["D", "CLK", "EN", "CLR"]);
storage("dff_en_sclr", `${DFF_EN}${setClearText(["S_CLR"])} It does so even if EN is 0.`, ["D", "CLK", "EN", "S_CLR"]);
for (const [suffix, inputs] of REGISTERS) {
  const when = inputs.includes("EN") ? "when CLK rises, if EN is 1" : "when CLK rises";
  const controls = inputs.filter((p) => p !== "EN");
  const text = setClearText(controls).replace("makes Q 1 and", "makes every bit 1 and").replace("makes Q 1", "makes every bit 1").replace("makes Q 0", "makes every bit 0");
  writeSized("storage", `register${suffix}`, `Memory for one number. Each Q takes the value of its D ${when}.${text} The number of bits is adjustable.`, [...levelSettings(["CLK", ...inputs]), ...TIMING]);
}

// Sources
write(
  "sources", "toggle", "A switch. Click it during a run to change between 0 and 1.",
  [rect(-3, -1, 4, 2), line([1, 0], [2, 0])],
  [pin("Y", "out", 2, 0)],
  [{ name: "initial", type: "integer", default: 0, min: 0, max: 1 }],
);
write(
  "sources", "pulse", "Repeating pulse, such as a clock. Each period starts at 0 and ends at 1.",
  [rect(-3, -1, 4, 2), line([-2.5, 0.5], [-1.7, 0.5], [-1.7, -0.5], [-0.8, -0.5], [-0.8, 0.5], [0, 0.5], [0, -0.5], [0.5, -0.5]), line([1, 0], [2, 0])],
  [pin("Y", "out", 2, 0)],
  [
    { name: "frequency", type: "number", default: 1_000_000, min: 0.001, max: 100_000_000, unit: "Hz" },
    { name: "duty", type: "number", default: 50, min: 1, max: 99, unit: "%" },
    { name: "delay", type: "integer", default: 0, min: 0, max: 1_000_000_000_000, unit: "ns" },
  ],
);

// Probes
write(
  "probes", "lamp", "A light, like an LED. It is on when the wire is 1. The color is adjustable.",
  [line([0, 0], [1, 0]), circle(2, 0, 1)],
  [pin("A", "in", 0, 0)],
  [{ name: "color", type: "color", default: "#be8900" }],
);
write(
  "probes", "wave_probe", "Shows this wire in the waveform viewer. The color is adjustable.",
  [
    line([0, 0], [1, 0]),
    line([1, 0], [1.8, -1], [5, -1], [5, 1], [1.8, 1], [1, 0]),
    { type: "rect", x: 1.8, y: -0.68, w: 2.85, h: 1.36, corner: 0.4 },
    line([2.15, 0.32], [2.58, 0.32], [2.58, -0.32], [3.225, -0.32], [3.225, 0.32], [3.87, 0.32], [3.87, -0.32], [4.3, -0.32]),
  ],
  [pin("A", "in", 0, 0)],
  [{ name: "color", type: "color", default: "#1b66c9" }],
);

const RADIX: ParamDef = { name: "radix", type: "choice", default: "Hexadecimal", options: [...RADIXES] };
writeSized("probes", "bus_decoder", "Display that shows several wires as one number. The highest bit is on the left.", [RADIX]);
writeSized("probes", "bus_probe", "Shows several wires as one number in the waveform viewer. The highest bit is on the left. The color is adjustable.", [RADIX, { name: "color", type: "color", default: "#1b66c9" }]);

// Pins of a component's own schematic
const portName: ParamDef[] = [{ name: "name", type: "text", default: "" }];
write("pins", "pin_in", "An input of this component.", [line([-3, -0.7], [-1.7, -0.7], [-1, 0], [-1.7, 0.7], [-3, 0.7], [-3, -0.7]), line([-1, 0], [0, 0])], [pin("P", "inout", 0, 0)], portName);
write("pins", "pin_out", "An output of this component.", [line([0, 0], [1, 0]), line([1, -0.7], [2.3, -0.7], [3, 0], [2.3, 0.7], [1, 0.7], [1, -0.7])], [pin("P", "inout", 0, 0)], portName);
write("pins", "pin_inout", "An input and output of this component.", [line([0, 0], [1, 0]), line([1, 0], [1.7, -0.7], [2.3, -0.7], [3, 0], [2.3, 0.7], [1.7, 0.7], [1, 0])], [pin("P", "inout", 0, 0)], portName);
