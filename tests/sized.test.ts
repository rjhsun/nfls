/** Parts whose number of pins is a setting. They are compared with the parts of a fixed size. */
import { describe, expect, test } from "vitest";
import { behaviorOf, IDEAL, pinsOfKind, placedPins, REGISTERS, SIZED_GATES, SIZES, sizedSymbol, symbolBounds, type Input, type Moment } from "../src/index.ts";
import { Bench, libraries } from "./helpers.ts";

const moment: Moment = { time: 0, random: Math.random, wakeAt: () => {}, violated: () => {}, settled: () => {} };
const LEVELS: Input[] = [0, 1, "X"];
const all = (n: number): Input[][] => (n === 0 ? [[]] : all(n - 1).flatMap((rest) => LEVELS.map((v) => [...rest, v])));
const run = (kind: string, params: Record<string, number>, inputs: readonly Input[]) => behaviorOf(kind, params)!.create(IDEAL)(inputs, inputs, moment);

describe("gates and multiplexers with any number of inputs", () => {
  test.each(SIZED_GATES.flatMap((g) => [2, 3, 4].map((n) => [g, n] as const)))("%s with %i inputs is like the fixed one", (gate, n) => {
    for (const inputs of all(n)) expect(run(`${gate}_n`, { inputs: n }, inputs)).toEqual(run(gate + n, {}, inputs));
  });
  test.each([2, 3, 4])("a multiplexer with %i inputs is like the fixed one", (n) => {
    for (const inputs of all(n + (n > 2 ? 2 : 1))) expect(run("mux_n", { inputs: n }, inputs), inputs.join("")).toEqual(run(`mux${n}`, {}, inputs));
  });
  test("a multiplexer with 64 unknown inputs answers at once", () => {
    expect(run("mux_n", { inputs: 64 }, new Array(70).fill("X"))).toEqual(["X"]);
    const inputs = Array.from({ length: 64 }, (_, i): Input => (i === 37 ? 1 : 0));
    expect(run("mux_n", { inputs: 64 }, [...inputs, 1, 0, 1, 0, 0, 1])).toEqual([1]);
    expect(run("mux_n", { inputs: 64 }, [...inputs, 0, 0, 1, 0, 0, 1])).toEqual([0]);
  });
  test("a big gate in a circuit", () => {
    const nets = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`I${i}`, i === 8 ? "last" : "v"]));
    const b = new Bench({ V: ["vdd", { Y: "v" }], T: ["toggle", { Y: "last" }], U: ["and_n", { ...nets, Y: "y" }, { inputs: 9 }], L: ["lamp", { A: "y" }] }).run(10);
    const y = () => b.sim.values[b.netlist.devices.find((d) => d.path === "L")!.nets[0]!];
    expect(y()).toBe(0);
    b.sim.toggle("T");
    b.run(10);
    expect(y()).toBe(1);
  });
});

test.each(REGISTERS)("register%s is like a row of flip-flops", (suffix, extra) => {
  const wide = behaviorOf(`register${suffix}`, { bits: 3 })!;
  const one = behaviorOf(`dff${suffix}`)!;
  const [register, flops] = [wide.create(IDEAL), [0, 1, 2].map(() => one.create(IDEAL))];
  let before: Record<string, Input> = Object.fromEntries(wide.inputs.map((n) => [n, 0]));
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const stored = new Set<string>();
  for (let step = 0; step < 3000; step++) {
    const now = { ...before };
    for (const name of wide.inputs) if (next(3) === 0) now[name] = next(40) === 0 ? "X" : next(extra.includes(name) ? 4 : 2) === 0 ? 1 : 0;
    const got = register(wide.inputs.map((n) => now[n]!), wide.inputs.map((n) => before[n]!), moment);
    const pick = (from: Record<string, Input>, bit: number) => one.inputs.map((n) => from[n === "D" ? `D${bit}` : n]!);
    expect(got).toEqual(flops.map((f, bit) => f(pick(now, bit), pick(before, bit), moment)[0]));
    stored.add(got.join(""));
    before = now;
  }
  expect(stored.size).toBeGreaterThan(8);
});

describe("symbols", () => {
  const find = (ref: string) => libraries().find(ref);
  test.each(Object.values(SIZES).flatMap((def, i) => [def.min, def.min + 1, def.default, 9, def.max].map((n) => [Object.keys(SIZES)[i]!, def.name, n] as const)))("%s with %s = %i has all its pins", (kind, name, n) => {
    const symbol = sizedSymbol(kind, { [name]: n })!;
    expect(symbol.pins.map((p) => p.name).sort()).toEqual([...pinsOfKind(kind, { [name]: n })!].sort());
    const pins = placedPins([{ id: "U", of: `builtin/${kind}`, x: 0, y: 0, rot: 0, mirror: false, params: { [name]: n } }], find);
    expect(new Set(pins.map((p) => p.at.join())).size).toBe(pins.length);
    expect(pins.every((p) => p.at.every(Number.isInteger))).toBe(true);
    // Every pin is at the edge, where a wire can reach it.
    const [x1, y1, x2, y2] = symbolBounds(symbol);
    for (const p of symbol.pins) expect(p.x === x1 || p.x === x2 || p.y === y1 || p.y === y2, p.name).toBe(true);
  });
});
