/** Checks that the example circuits do what their notes say. */
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { EXAMPLES, EXAMPLES_LIBRARY } from "../app/examples.ts";
import { checkPins, connect, driveInputs, flatten, formatQuantity, loadLibrary, placedPins, pointKey, readBus, SchematicDocument, Simulator, type Value, type Warning } from "../src/index.ts";
import { BUILTIN_FOLDER, libraries, readFolder } from "./helpers.ts";

const { library, problems } = loadLibrary(EXAMPLES_LIBRARY, readFolder(join(BUILTIN_FOLDER, "..", EXAMPLES_LIBRARY)));
const all = libraries();
all.add(library);
const find = (ref: string) => all.find(ref);
const componentOf = (name: string) => library.entries.get(name)!.component;

const NAMES = EXAMPLES.flatMap((g) => g.items.map(([name]) => name));
const isCell = (name: string) => name.startsWith("my_");
const four = [0, 1, 2, 3];

/** Runs an example on its own. Lamps, probes and toggles are looked up by name. */
function run(name: string, ns: number) {
  const netlist = driveInputs(flatten(componentOf(name), find, `${EXAMPLES_LIBRARY}/${name}`));
  let seed = 5;
  const sim = new Simulator(netlist, { random: () => (seed = (seed * 48271) % 2147483647) / 2147483647 });
  sim.advanceTo(ns);
  const now = (id: string): Value => sim.values[netlist.devices.find((d) => d.path === id)!.nets[0]!]!;
  /** What a probe showed at a moment. */
  const at = (probe: string, t: number) => Number(sim.traces.get(probe)!.at(t));
  const bus = (id: string) => readBus(netlist.devices.find((d) => d.path === id)!.nets.map((n) => sim.values[n]!), "Decimal");
  const wait = (more: number) => void sim.advanceTo(sim.time + more);
  return { netlist, sim, now, at, bus, wait };
}

test("every file can be read, and every testbench is in the list", () => {
  expect(problems).toEqual([]);
  expect([...library.entries.keys()].filter((n) => !isCell(n)).sort()).toEqual([...NAMES].sort());
});

describe.each([...library.entries.keys()])("%s", (name) => {
  test("is drawn without mistakes and runs without warnings", () => {
    const component = componentOf(name);
    const { netlist, sim } = run(name, 20_000);
    expect([...netlist.problems, ...connect(component, find).problems, ...checkPins(component)]).toEqual([]);
    // The synchronizer is about this mistake, in its first flip-flop only.
    const expected = (w: Warning) => name === "synchronizer" && w.kind === "timing" && w.devices[0] === "U1";
    expect([...sim.warnings.values()].filter((w) => !expected(w)).map((w) => w.message)).toEqual([]);
    // Opening it changes nothing, so it doesn't ask to be saved.
    expect(new SchematicDocument(component, find, EXAMPLES_LIBRARY).component.schematic).toEqual(component.schematic);
    // Wires that only look connected, or the other way around, would confuse people.
    const pins = placedPins(component.schematic!.instances, find).map((p) => pointKey(p.at));
    expect(new Set(pins).size).toBe(pins.length);
  });

  test.runIf(!isCell(name))("does something by itself, and shows it", () => {
    const { netlist, sim } = run(name, 20_000);
    expect(netlist.devices.some((d) => d.kind === "pulse")).toBe(true);
    expect(sim.traces.size > 0 || netlist.devices.some((d) => d.kind === "lamp" || d.kind.startsWith("bus"))).toBe(true);
    for (const d of netlist.devices) if (d.kind === "lamp" || d.kind.startsWith("bus")) expect(d.nets.every((n) => typeof sim.values[n] === "number"), d.path).toBe(true);
    for (const [path, trace] of sim.traces) expect(trace.times.length, path).toBeGreaterThan(1);
  });
});

test("the synchronizer: Q1 is undecided now and then, and Q2 never is", () => {
  const { sim } = run("synchronizer", 400_000);
  const undecided = (probe: string) => sim.traces.get(probe)!.values.filter((v, i) => i > 0 && v === "X").length;
  expect(undecided("Q1")).toBe(50);
  expect(undecided("Q2")).toBe(0);
  expect([...sim.warnings.values()].map((w) => w.message)).toEqual([expect.stringMatching(/^D of U1 changed 50 ns before CLK rose. This breaks its setup time of 100 ns\./)]);
});

const GATES: [name: string, output: string, rule: (a: number, b: number) => boolean][] = [
  ["cmos_nand", "Y", (a, b) => !(a && b)], ["cmos_nor", "Y", (a, b) => !(a || b)], ["xor_from_nands", "Y", (a, b) => a !== b],
  ["basic_gates", "AND", (a, b) => !!(a && b)], ["basic_gates", "NAND", (a, b) => !(a && b)], ["basic_gates", "OR", (a, b) => !!(a || b)],
  ["basic_gates", "NOR", (a, b) => !(a || b)], ["basic_gates", "XOR", (a, b) => a !== b], ["basic_gates", "XNOR", (a, b) => a === b],
];
test.each(GATES)("%s: %s goes through its truth table", (name, output, rule) => {
  const { at } = run(name, 2000);
  const rows = four.map((i) => 250 + 500 * i);
  expect(rows.map((t) => 2 * at("B", t) + at("A", t))).toEqual([0, 1, 2, 3]);
  for (const t of rows) expect(at(output, t)).toBe(Number(rule(at("A", t), at("B", t))));
});

test("the inverter, the multiplexers and the full adder do what they should", () => {
  const inverter = run("inverter", 2000);
  const tgate = run("tgate_mux", 16_000);
  const mux4 = run("mux4_select", 32_000);
  const adder = run("full_adder", 8000);
  const seen = new Set<string>();
  for (let t = 250; t < 32_000; t += 250) {
    // Away from the edges, where the outputs have settled.
    const s = t + 100;
    if (s < 2000) expect(inverter.at("OUT", s)).toBe(1 - inverter.at("IN", s));
    if (s < 16_000) expect(tgate.at("Y", s)).toBe(tgate.at(tgate.at("S", s) ? "D1" : "D0", s));
    if (s < 8000) {
      expect(adder.at("SUM", s) + 2 * adder.at("COUT", s)).toBe(adder.at("A", s) + adder.at("B", s) + adder.at("CIN", s));
      seen.add(`${adder.at("A", s)}${adder.at("B", s)}${adder.at("CIN", s)}`);
    }
    const chosen = 2 * mux4.at("S1", s) + mux4.at("S0", s);
    expect(mux4.at("Y", s)).toBe([mux4.at("D0", s), mux4.at("D1", s), 1, 0][chosen]);
  }
  expect(seen.size).toBe(8);
});

test("the adder adds, for every A and several B", () => {
  const { sim, bus, wait } = run("four_bit_adder", 250);
  for (const b of [3, 0, 15, 9]) {
    four.forEach((i) => sim.toggle(`IN${i}`, ((b >> i) & 1) as 0 | 1));
    wait(100);
    for (let i = 0; i < 16; i++) {
      expect(bus("B")).toBe(String(b));
      expect(Number(bus("SUM"))).toBe(Number(bus("A")) + b);
      wait(500);
    }
    wait(-100 + 500);
  }
});

const rises = (sim: Simulator, probe: string) => {
  const { times, values } = sim.traces.get(probe)!;
  return times.flatMap((t, i) => (values[i] === 1 && i > 0 ? [{ t, length: (times[i + 1] ?? Infinity) - t }] : []));
};

test("the pulse from the gate delay is three gates long, once per clock period", () => {
  const pulses = rises(run("gate_delay", 400).sim, "OUT").slice(1, -1);
  expect(pulses.length).toBeGreaterThan(6);
  for (const p of pulses) expect(p.length).toBe(3);
  expect(pulses[1]!.t - pulses[0]!.t).toBe(40);
});

test("the latch remembers", () => {
  const { at } = run("nand_latch", 6000);
  for (const start of [2000, 3000, 4000]) {
    // S_N is 0 for the first quarter, and R_N for the third.
    expect([100, 400, 600, 900].map((t) => `${at("S_N", start + t)}${at("R_N", start + t)}${at("Q", start + t)}${at("Q_N", start + t)}`)).toEqual(["0110", "1110", "1001", "1101"]);
  }
});

test("the latch lets changes through that the flip-flop doesn't", () => {
  const { sim, at } = run("latch_or_flipflop", 20_000);
  for (let t = 1050; t < 20_000; t += 100) if (at("CLK", t)) expect(at("LATCH", t)).toBe(at("D", t - 2));
  const edges = rises(sim, "CLK").map((r) => r.t);
  for (const t of sim.traces.get("FLIPFLOP")!.times.slice(2)) expect(edges).toContain(t - 1);
  expect(sim.traces.get("LATCH")!.times.length).toBeGreaterThan(sim.traces.get("FLIPFLOP")!.times.length + 5);
});

test("the synchronous clear misses some of the pulses that the asynchronous one sees", () => {
  const { sim, at } = run("async_or_sync_clear", 34_000);
  const cleared = rises(sim, "CLR").filter((r) => r.length < Infinity).map((r) => [at("ASYNC", r.t + 5), at("SYNC", r.t + r.length - 5)]);
  expect(cleared.every(([a]) => a === 0)).toBe(true);
  expect(new Set(cleared.map(([, s]) => s))).toEqual(new Set([0, 1]));
});

const count = ({ at }: ReturnType<typeof run>, t: number) => four.reduce((sum, i) => sum + at(`Q${i}`, t) * 2 ** i, 0);
test.each([["ripple_counter", 16], ["synchronous_counter", 16], ["decade_counter", 10]] as const)("the %s counts to %i and starts again", (name, size) => {
  const bench = run(name, 40_000);
  // The clock rises in the middle of each period.
  expect(Array.from({ length: 39 }, (_, i) => count(bench, 1000 * i + 900))).toEqual(Array.from({ length: 39 }, (_, i) => (i + 1) % size));
});

test("the shift register moves one bit along, and the bus decoder reads it from left to right", () => {
  const { at, now, netlist, sim } = run("shift_register", 32_000);
  const words = Array.from({ length: 24 }, (_, i) => four.map((q) => at(`Q${q}`, 7900 + 1000 * i)).join(""));
  expect(words.slice(0, 8)).toEqual(["1000", "0100", "0010", "0001", "0000", "0000", "0000", "0000"]);
  expect(words.slice(8, 16)).toEqual(words.slice(0, 8));
  const nets = netlist.devices.find((d) => d.path === "BITS")!.nets;
  expect(nets.map((n) => sim.values[n])).toEqual(four.map((q) => now(`Q${q}`)));
});

test("the random sequence visits 15 values and repeats", () => {
  const { at } = run("random_sequence", 40_000);
  const values = Array.from({ length: 30 }, (_, i) => four.map((q) => at(`Q${q}`, 1000 * i + 900)).join(""));
  expect(new Set(values).size).toBe(15);
  expect(values).not.toContain("1111");
  expect(values.slice(15)).toEqual(values.slice(0, 15));
});

test("the traffic light has one light on at a time: three steps green, one yellow, four red", () => {
  const { now, wait } = run("traffic_light", 100);
  const lights = Array.from({ length: 16 }, () => {
    const on = ["GREEN", "YELLOW", "RED"].filter((l) => now(l) === 1).join("+");
    wait(1000);
    return on;
  });
  const round = ["GREEN", "GREEN", "GREEN", "YELLOW", "RED", "RED", "RED", "RED"];
  expect(lights).toEqual([...round, ...round]);
});

test("removing a PMOS from the multiplexer gives the warning that the note promises", () => {
  const cell = componentOf("my_tgate_mux");
  const broken = { ...cell, schematic: { ...cell.schematic!, instances: cell.schematic!.instances.filter((i) => i.id !== "Q2") } };
  const sim = new Simulator(flatten(componentOf("tgate_mux"), (ref) => (ref.endsWith("/my_tgate_mux") ? broken : find(ref))));
  sim.advanceTo(5000);
  expect([...sim.warnings.values()].map((w) => w.kind)).toContain("weak");
});

/** The value of a number whose bits are nets of the testbench, highest bit first, at the end of every step. */
const bits = (at: ReturnType<typeof run>["at"], t: number, ...probes: string[]) => probes.reduce((n, p) => 2 * n + at(p, t), 0);
const steps = (n: number) => Array.from({ length: n }, (_, i) => 500 * i + 450);
const clocks = (n: number) => Array.from({ length: n }, (_, i) => 1000 * i + 900);

const LOGIC: [name: string, inputs: string[], outputs: string[], rule: (n: number) => number][] = [
  ["aoi_gate", ["C", "B", "A"], ["Y"], (n) => Number(!((n & 3) === 3 || n & 4))],
  ["tristate_bus", ["SEL", "D1", "D0"], ["BUS"], (n) => 1 - (n & 4 ? (n >> 1) & 1 : n & 1)],
  ["de_morgan", ["B", "A"], ["Y1", "Y2"], (n) => (n === 3 ? 0 : 3)],
  ["majority_vote", ["C", "B", "A"], ["Y"], (n) => Number([3, 5, 6, 7].includes(n))],
  ["majority_from_mux", ["A", "B", "C"], ["Y"], (n) => Number([3, 5, 6, 7].includes(n))],
  ["decoder", ["S1", "S0"], ["Y3", "Y2", "Y1", "Y0"], (n) => 1 << n],
  ["priority_encoder", ["I3", "I2", "I1", "I0"], ["VALID", "Y1", "Y0"], (n) => (n ? 4 + Math.floor(Math.log2(n)) : 0)],
  ["comparator", ["B1", "B0", "A1", "A0"], ["LESS", "EQUAL", "GREATER"], (n) => ((n & 3) < n >> 2 ? 4 : (n & 3) === n >> 2 ? 2 : 1)],
  ["parity", ["D3", "D2", "D1", "D0"], ["PARITY"], (n) => n.toString(2).replaceAll("0", "").length % 2],
  ["half_adder", ["B", "A"], ["CARRY", "SUM"], (n) => (n & 1) + (n >> 1)],
];
test.each(LOGIC)("%s is right for every input", (name, inputs, outputs, rule) => {
  const { at } = run(name, 500 * 2 ** inputs.length);
  const seen = steps(2 ** inputs.length).map((t) => [bits(at, t, ...inputs), bits(at, t, ...outputs)]);
  expect(seen).toEqual(seen.map((_, n) => [n, rule(n)]));
});

test("only one sender drives the shared wire", () => {
  const { sim } = run("tristate_bus", 40_000);
  expect(sim.warnings.size).toBe(0);
});

test("the parity check finds one flipped bit", () => {
  const { sim, netlist, now, wait } = run("parity", 450);
  const errors = (n: number) => Array.from({ length: n }, () => (wait(500), now("ERROR")));
  expect(errors(16)).toEqual(new Array(16).fill(0));
  sim.toggle(netlist.devices.find((d) => d.path === "FLIP")!.path);
  expect(errors(16)).toEqual(new Array(16).fill(1));
});

test("the multiplier multiplies", () => {
  const { bus, wait } = run("multiplier", 450);
  for (let n = 0; n < 16; n++, wait(500)) expect([bus("A"), bus("B"), bus("PRODUCT")]).toEqual([n & 3, n >> 2, (n & 3) * (n >> 2)].map(String));
});

test("the adder and subtractor does both, for every pair of numbers", () => {
  const { sim, bus, wait } = run("adder_subtractor", 400);
  for (let n = 0; n < 32; n++) {
    const [b, sub] = [n >> 1, n & 1];
    four.forEach((i) => sim.toggle(`IN${i}`, ((b >> i) & 1) as 0 | 1));
    sim.toggle("SUB", sub as 0 | 1);
    for (let a = 0; a < 16; a++) {
      // Time for the inputs that just changed to go through the gates.
      wait(50);
      expect(Number(bus("RESULT")), `${a}, ${b}, ${sub}`).toBe((sub ? a - b + 16 : a + b) % 16);
      wait(450);
    }
  }
});

test("the ALU does the operation that OP1 and OP0 choose", () => {
  const { at } = run("alu_slice", 16_000);
  steps(32).forEach((t) => {
    const [a, b, c] = [at("A", t), at("B", t), at("CIN", t)] as [number, number, number];
    expect(at("Y", t)).toBe([a & b, a | b, a ^ b, a ^ b ^ c][bits(at, t, "OP1", "OP0")]);
    expect(at("COUT", t)).toBe(Number(a + b + c > 1));
  });
});

test("the Gray code follows the count and changes one bit at a time", () => {
  const { at } = run("gray_code", 34_000);
  const codes = clocks(33).map((t) => bits(at, t, "G3", "G2", "G1", "G0"));
  expect(codes).toEqual(codes.map((_, i) => ((i + 1) % 16) ^ (((i + 1) % 16) >> 1)));
});

test("the flip-flop from two latches acts like the built-in one", () => {
  const { sim, at } = run("master_slave", 20_000);
  const edges = rises(sim, "CLK").map((r) => r.t);
  for (const t of sim.traces.get("Q")!.times.slice(2)) expect(edges.some((e) => t > e && t <= e + 3)).toBe(true);
  for (const e of edges.filter((t) => t < 19_900)) expect(at("Q", e + 10)).toBe(at("D", e - 2));
  expect(sim.traces.get("Q")!.times.length).toBeGreaterThan(5);
});

test("the JK flip-flop holds, sets, resets and flips", () => {
  const { sim, at } = run("jk_modes", 24_000);
  const modes = new Set<string>();
  for (const { t } of rises(sim, "CLK")) {
    if (t > 23_900) continue;
    const [j, k, q] = [at("J", t - 2), at("K", t - 2), at("Q", t - 2)] as [number, number, number];
    expect(at("Q", t + 5)).toBe(j && k ? 1 - q : j ? 1 : k ? 0 : q);
    modes.add(`${j}${k}`);
  }
  expect(modes.size).toBe(4);
});

test("the edge detector gives one clock period per rising edge", () => {
  const { sim } = run("edge_detector", 50_000);
  const pulses = rises(sim, "PULSE").filter((r) => r.length > 5 && r.length < Infinity);
  expect(pulses.length).toBeGreaterThan(5);
  for (const p of pulses) expect(Math.abs(p.length - 1000)).toBeLessThanOrEqual(2);
  expect(Math.abs(pulses.length - rises(sim, "IN").length)).toBeLessThanOrEqual(1);
});

test("the register takes the count only while LOAD is 1", () => {
  const { bus, wait } = run("register", 900);
  const seen = Array.from({ length: 20 }, () => {
    const pair = [Number(bus("DATA")), Number(bus("STORED"))];
    wait(1000);
    return pair;
  });
  // LOAD is 1 for the fifth rising edge, when the count is still 4.
  seen.forEach(([data, stored], i) => expect([data, stored]).toEqual([(i + 1) % 16, i < 4 ? 0 : (5 * Math.floor((i + 1) / 5) - 1) % 16]));
});

test("the accumulator adds the step, and the up and down counter turns around", () => {
  const sums = run("accumulator", 900);
  expect(Array.from({ length: 12 }, () => (sums.wait(1000), Number(sums.bus("TOTAL"))))).toEqual(Array.from({ length: 12 }, (_, i) => (3 * (i + 2)) % 16));
  const counter = run("up_down_counter", 900);
  expect(Array.from({ length: 17 }, () => { const n = Number(counter.bus("COUNT")); counter.wait(1000); return n; })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 0, 1]);
});

test("the ring counter and the Johnson counter go around", () => {
  const words = (name: string, n: number) => { const { at } = run(name, 1000 * n); return clocks(n).map((t) => four.map((q) => at(`Q${q}`, t)).join("")); };
  expect(words("ring_counter", 9)).toEqual(["1000", "0100", "0010", "0001", "1000", "0100", "0010", "0001", "1000"]);
  expect(words("johnson_counter", 9)).toEqual(["1000", "1100", "1110", "1111", "0111", "0011", "0001", "0000", "1000"]);
});

test("the sequence detector finds every 1, 0, 1", () => {
  const { sim, at } = run("sequence_detector", 40_000);
  const edges = rises(sim, "CLK").map((r) => r.t).filter((t) => t < 39_900);
  const x = edges.map((t) => at("X", t - 2)).join("");
  const found = edges.map((t) => at("FOUND", t + 10));
  expect(found).toEqual(edges.map((_, i) => Number(i >= 2 && x.slice(i - 2, i + 1) === "101")));
  expect(found.filter(Boolean).length).toBeGreaterThan(5);
});

test("pulses in the examples have frequencies that are short to write", () => {
  for (const { component } of library.entries.values()) {
    for (const inst of component.schematic!.instances.filter((i) => i.of === "builtin/pulse")) {
      expect(formatQuantity(Number(inst.params.frequency), "Hz"), `${component.name}: ${inst.id}`).toMatch(/^[\d.]{1,5} [kM]?Hz$/);
    }
  }
});
