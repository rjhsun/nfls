import { expect, test } from "vitest";
import { flatten, type Component } from "../src/index.ts";
import { Bench, circuit, libraries, type Parts } from "./helpers.ts";

const ONE: Parts = { V: ["vdd", { Y: "one" }], G: ["gnd", { Y: "zero" }] };
const idle: Parts = { ...ONE, N: ["not", { A: "one", Y: "low" }], M: ["nand2", { A: "zero", B: "zero", Y: "high" }], C: ["pulse", { Y: "c" }, { frequency: 10_000_000 }] };

test.each<[string, Record<string, string>]>([
  ["d_latch", { D: "one", EN: "low" }], ["d_latch_set", { D: "one", EN: "low", SET: "low" }], ["sr_latch", { S: "low", R: "low" }], ["sr_latch_n", { S_N: "high", R_N: "high" }],
  ["sr_latch_en", { S: "one", EN: "low", R: "zero" }], ["dff_aset", { D: "zero", CLK: "zero", SET: "low" }], ["jkff_aset_aclr", { J: "zero", K: "zero", CLK: "c", SET: "low", CLR: "low" }],
])("%s starts at 0 when gates hold it", (kind, pins) => {
  const b = new Bench({ ...idle, F: [kind, { ...pins, Q: "q", QN: "qn" }] }).run(500);
  expect([b.get("q"), b.get("qn")]).toEqual([0, 1]);
  expect(b.sim.warnings.size).toBe(0);
});

test("a divider with an unused set counts, also with a slow gate", () => {
  for (const delay of [1, 60]) {
    const b = new Bench({ ...idle, N: ["not", { A: "one", Y: "low" }, { delay }], F: ["tff_aset", { T: "one", CLK: "c", SET: "low", Q: "q" }], W: ["wave_probe", { A: "q" }] }).run(1000);
    expect(b.sim.traces.get("W")!.values.slice(0, 4)).toEqual([0, 1, 0, 1]);
    expect(b.sim.traces.get("W")!.times[0]).toBe(0);
  }
});

test("a loop of gates that nothing sets still starts unknown", () => {
  const b = new Bench({ ...ONE, A: ["nor2", { A: "zero", B: "y", Y: "x" }], B: ["nor2", { A: "zero", B: "x", Y: "y" }] }).run(100);
  expect([b.get("x"), b.get("y")]).toEqual(["X", "X"]);
});

test("the values of lamps and bus decoders are kept", () => {
  const b = new Bench({ ...ONE, C: ["pulse", { Y: "c" }, { frequency: 10_000_000 }], L: ["lamp", { A: "c" }], D: ["bus_decoder", { D1: "one", D0: "c" }, { bits: 2 }], N: ["not", { A: "c", Y: "other" }] }).run(1000);
  const net = (name: string) => b.netlist.netNames.indexOf(name);
  expect([49, 50, 99, 100].map((t) => b.sim.history.get(net("c"))!.at(t))).toEqual([0, 1, 1, 0]);
  expect(b.sim.history.get(net("one"))!.at(500)).toBe(1);
  expect(b.sim.history.has(net("other"))).toBe(false);
});

test("a small file that unfolds into millions of wires is refused quickly", () => {
  const labels = Array.from({ length: 300 }, (_, i) => ({ net: `n${i}`, x: 9 * i, y: -50 }));
  const levels: Component[] = [];
  for (let i = 0; i < 18; i++) {
    const c = circuit(`c${i}`, {});
    c.schematic = i === 0 ? { instances: [], wires: labels.map(({ x, y }) => ({ points: [[x, y], [x + 1, y]] })), labels: [] } : { instances: [0, 1].map((k) => ({ id: `U${k}`, of: `my/c${i - 1}`, x: 0, y: 40 * k, rot: 0, mirror: false, params: {} })), wires: [], labels: [] };
    levels.push(c);
  }
  const libs = libraries(...levels);
  expect(flatten(levels.at(-1)!, (ref) => libs.find(ref)).problems.map((p) => p.message).join()).toContain("too large");
});
