/** Gates with a delay of their own. */
import { join } from "node:path";
import { expect, test } from "vitest";
import { driveInputs, flatten, loadLibrary, Simulator } from "../src/index.ts";
import { Bench, BUILTIN_FOLDER, libraries, readFolder } from "./helpers.ts";

const slow = (delay: number) => ({ delay });
/** When a probe changed, and to what, leaving out the start. */
const changes = (b: Bench, probe: string, from: number) => {
  const { times, values } = b.sim.traces.get(probe)!;
  return times.flatMap((t, i) => (t >= from ? [[t, values[i]]] : []));
};

test.each(["and2", "nand2", "or2", "nor2", "xor2", "xnor2", "and_n"])("%s: every input has the same delay, both ways", (kind) => {
  const idle = kind.startsWith("and") || kind.startsWith("nand") ? 1 : 0;
  for (const [first, second] of [[0, 1], [1, 0]] as const) {
    const pins = libraries().find(`builtin/${kind}`)!.symbol.pins.filter((p) => p.dir === "in").map((p) => p.name);
    const moving = pins[first]!;
    const still = pins[second]!;
    const b = new Bench({
      T: ["toggle", { Y: "t" }], S: ["toggle", { Y: "s" }, { initial: idle }], Y: ["wave_probe", { A: "y" }],
      U: [kind, { [moving]: "t", [still]: "s", Y: "y" }, { ...slow(7), ...(kind === "and_n" && { inputs: 2 }) }],
    });
    b.run(100).set({ T: 1 }, 50).set({ T: 0 }, 50);
    // The toggle itself takes 1 ns.
    expect(changes(b, "Y", 50).map(([t]) => t)).toEqual([108, 158]);
  }
});

test("a delay of 1 ns is the default, and one gate's delay leaves the others alone", () => {
  const b = new Bench({
    T: ["toggle", { Y: "t" }], U1: ["buffer", { A: "t", Y: "a" }], U2: ["not", { A: "a", Y: "b" }, slow(20)], U3: ["not", { A: "b", Y: "c" }],
    A: ["wave_probe", { A: "a" }], B: ["wave_probe", { A: "b" }], C: ["wave_probe", { A: "c" }],
  });
  b.run(100).set({ T: 1 }, 100);
  expect([changes(b, "A", 50), changes(b, "B", 50), changes(b, "C", 50)]).toEqual([[[102, 1]], [[122, 0]], [[123, 1]]]);
});

test("a pulse gets through if it lasts as long as the delay, and not if it is shorter", () => {
  for (const [width, passes] of [[9, false], [10, true], [11, true]] as const) {
    const b = new Bench({ T: ["toggle", { Y: "t" }], U: ["buffer", { A: "t", Y: "y" }, slow(10)], Y: ["wave_probe", { A: "y" }] });
    b.run(100).set({ T: 1 }, width).set({ T: 0 }, 100);
    expect(changes(b, "Y", 50)).toEqual(passes ? [[111, 1], [111 + width, 0]] : []);
  }
});

test("a change that comes back in time starts the wait again", () => {
  const b = new Bench({ T: ["toggle", { Y: "t" }], U: ["buffer", { A: "t", Y: "y" }, slow(10)], Y: ["wave_probe", { A: "y" }] });
  b.run(100).set({ T: 1 }, 6).set({ T: 0 }, 2).set({ T: 1 }, 100);
  expect(changes(b, "Y", 50)).toEqual([[119, 1]]);
});

test("unequal paths make a glitch as wide as the difference", () => {
  // Y = S ? B : A with A and B both 1. The inverter is slow, so for a while neither side holds Y up.
  const b = new Bench({
    V: ["vdd", { Y: "one" }], S: ["toggle", { Y: "s" }, { initial: 1 }], N: ["not", { A: "s", Y: "sn" }, slow(8)],
    G1: ["nand2", { A: "one", B: "s", Y: "g1" }], G2: ["nand2", { A: "one", B: "sn", Y: "g2" }], G3: ["nand2", { A: "g1", B: "g2", Y: "y" }], Y: ["wave_probe", { A: "y" }],
  });
  b.run(100).set({ S: 0 }, 100);
  expect(changes(b, "Y", 50)).toEqual([[103, 0], [111, 1]]);
});

test("the slowest path limits the clock when the flip-flop has a setup time", () => {
  // The flip-flop starts undecided. A fixed random number makes it settle early, in time for the next edge.
  for (const [delay, late] of [[90, false], [97, true]] as const) {
    const ff = { ideal: 0, setup: 5, hold: 1, settle: 5 };
    const b = new Bench({ C: ["pulse", { Y: "c" }, { frequency: 10_000_000 }], F: ["dff", { D: "d", CLK: "c", Q: "q" }, ff], N: ["not", { A: "q", Y: "d" }, slow(delay)] }, libraries(), () => 0.1);
    b.run(5000);
    expect([...b.sim.warnings.values()].some((w) => w.kind === "timing")).toBe(late);
  }
});

const cells = loadLibrary("example_circuits", readFolder(join(BUILTIN_FOLDER, "..", "example_circuits"))).library;
test.each([2, 20, 200])("a multiplexer from switches has no false alarms with an inverter of %i ns", (delay) => {
  const libs = libraries();
  const own = structuredClone(cells);
  libs.add(own);
  own.entries.get("my_tgate_mux")!.component.schematic!.instances.find((i) => i.of === "builtin/not")!.params.delay = delay;
  const sim = new Simulator(driveInputs(flatten(own.entries.get("tgate_mux")!.component, (ref) => libs.find(ref))));
  sim.advanceTo(20_000);
  expect(sim.warnings.size).toBe(0);
});

test("real mistakes are still found in a circuit with a slow gate, a little later", () => {
  const b = new Bench({
    V: ["vdd", { Y: "one" }], G: ["gnd", { Y: "zero" }], A: ["buffer", { A: "one", Y: "w" }], B: ["buffer", { A: "zero", Y: "w" }],
    S: ["not", { A: "loose", Y: "s" }, slow(50)],
  });
  expect(b.run(40).kinds()).toEqual([]);
  expect(b.run(40).kinds()).toEqual(["conflict", "floating"]);
});
