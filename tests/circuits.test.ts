import { describe, expect, test } from "vitest";
import { driveInputs, flatten, Simulator, type Component } from "../src/index.ts";
import { Bench, circuit, combinations, libraries, type Parts } from "./helpers.ts";

const POWER: Parts = { VDD: ["vdd", { Y: "vdd" }], GND: ["gnd", { Y: "gnd" }] };
const toggles = (...names: string[]): Parts => Object.fromEntries(names.map((n) => [n, ["toggle", { Y: n }]]));
const pins = (inputs: string[], outputs: string[]): Parts => ({
  ...Object.fromEntries(inputs.map((n) => [`I_${n}`, ["pin_in", { P: n }, { name: n }]])),
  ...Object.fromEntries(outputs.map((n) => [`O_${n}`, ["pin_out", { P: n }, { name: n }]])),
});
const cmosNand: Parts = {
  ...POWER,
  P1: ["pmos", { G: "a", S: "vdd", D: "y" }],
  P2: ["pmos", { G: "b", S: "vdd", D: "y" }],
  N1: ["nmos", { G: "a", D: "y", S: "mid" }],
  N2: ["nmos", { G: "b", D: "mid", S: "gnd" }],
};
const cmosNor: Parts = {
  ...POWER,
  P1: ["pmos", { G: "a", S: "vdd", D: "mid" }],
  P2: ["pmos", { G: "b", S: "mid", D: "y" }],
  N1: ["nmos", { G: "a", D: "y", S: "gnd" }],
  N2: ["nmos", { G: "b", D: "y", S: "gnd" }],
};
/** Two transmission gates. `sn` is the opposite of `s`. */
const passMux: Parts = {
  INV: ["not", { A: "s", Y: "sn" }],
  N0: ["nmos", { G: "sn", D: "d0", S: "y" }],
  P0: ["pmos", { G: "s", D: "d0", S: "y" }],
  N1: ["nmos", { G: "s", D: "d1", S: "y" }],
  P1: ["pmos", { G: "sn", D: "d1", S: "y" }],
};

describe("transistor circuits", () => {
  test.each([["NAND", cmosNand, (a: number, b: number) => 1 - (a & b)], ["NOR", cmosNor, (a: number, b: number) => 1 - (a | b)]] as const)(
    "CMOS %s works, with no warnings",
    (_name, parts, expected) => {
      const b = new Bench({ ...parts, ...toggles("a", "b"), L: ["lamp", { A: "y" }] });
      for (const [a, c] of [...combinations(2), ...combinations(2).reverse()] as [0 | 1, 0 | 1][]) {
        b.set({ a, b: c });
        expect(b.get("y"), `${a}${c}`).toBe(expected(a, c));
      }
      expect([...b.sim.warnings.values()]).toEqual([]);
    },
  );

  test("transmission-gate MUX works, with no warnings", () => {
    const b = new Bench({ ...passMux, ...toggles("d0", "d1", "s"), L: ["lamp", { A: "y" }] });
    for (const [d0, d1, s] of combinations(3) as [0 | 1, 0 | 1, 0 | 1][]) {
      expect(b.set({ d0, d1, s }).get("y"), `${d0}${d1}${s}`).toBe(s ? d1 : d0);
    }
    expect([...b.sim.warnings.values()]).toEqual([]);
  });

  test("a swapped inverter passes logic values but warns that they are weak", () => {
    const b = new Bench({
      ...POWER, ...toggles("a"),
      N: ["nmos", { G: "a", D: "vdd", S: "y" }],
      P: ["pmos", { G: "a", D: "gnd", S: "y" }],
      L: ["lamp", { A: "y" }],
    });
    expect(b.set({ a: 1 }).get("y")).toBe(1);
    expect(b.kinds()).toEqual(["weak"]);
    expect(b.sim.activeWarnings()[0]!.message).toContain("weak 1 through NMOS");
    expect(b.set({ a: 0 }).get("y")).toBe(0);
    expect(b.sim.activeWarnings()[0]!.message).toContain("weak 0 through PMOS");
  });

  test("a short is unknown and reported once, naming the transistors", () => {
    const b = new Bench({ ...POWER, ...toggles("a", "b"), P: ["pmos", { G: "a", S: "vdd", D: "y" }], N: ["nmos", { G: "b", D: "y", S: "gnd" }] });
    b.set({ a: 0, b: 1 });
    expect(b.get("y")).toBe("X");
    expect(b.get("vdd")).toBe(1);
    expect(b.kinds()).toEqual(["short"]);
    expect(b.sim.activeWarnings()[0]!.devices.sort()).toEqual(["N", "P"]);
    b.set({ b: 0 });
    expect(b.get("y")).toBe(1);
    expect(b.kinds()).toEqual([]);
    expect(b.sim.warnings.size).toBe(1);
  });

  test("one transistor straight across the supply is a short", () => {
    const b = new Bench({ ...POWER, N: ["nmos", { G: "vdd", D: "vdd", S: "gnd" }] }).run(20);
    expect(b.kinds()).toEqual(["short"]);
  });

  test("a switched-off wire holds briefly, then floats, and only matters if something reads it", () => {
    const parts: Parts = { ...POWER, ...toggles("en"), N: ["nmos", { G: "en", D: "gnd", S: "y" }] };
    const b = new Bench(parts).set({ en: 1 });
    expect(b.get("y")).toBe(0);
    b.set({ en: 0 }, 8);
    expect(b.get("y")).toBe(0);
    expect(b.run(10).get("y")).toBe("Z");
    expect(b.kinds()).toEqual([]);
    const read = new Bench({ ...parts, U: ["not", { A: "y", Y: "z" }] }).set({ en: 0 });
    expect(read.get("z")).toBe("X");
    expect(read.kinds()).toEqual(["floating"]);
  });

  test("a transistor passes signals both ways", () => {
    for (const [from, to] of [["D", "S"], ["S", "D"]] as const) {
      const b = new Bench({ ...POWER, ...toggles("a"), N: ["nmos", { G: "vdd", [from]: "a", [to]: "y" }] });
      expect(b.set({ a: 0 }).get("y")).toBe(0);
      expect(b.set({ a: 1 }).get("y")).toBe(1);
    }
  });

  test("a latch from NMOS pass switches keeps its value while both switches are briefly off", () => {
    const b = new Bench({
      ...toggles("d", "en"),
      I: ["not", { A: "en", Y: "enn" }],
      N1: ["nmos", { G: "en", D: "d", S: "n" }],
      N2: ["nmos", { G: "enn", D: "q", S: "n" }],
      U1: ["not", { A: "n", Y: "qn" }],
      U2: ["not", { A: "qn", Y: "q" }],
    });
    for (const v of [1, 0, 1] as const) {
      b.set({ d: v, en: 1 });
      b.set({ en: 0 });
      expect(b.set({ d: v ? 0 : 1 }, 200).get("q")).toBe(v);
    }
  });
});

describe("other mistakes", () => {
  test("two outputs on one wire", () => {
    const b = new Bench({ ...toggles("a", "b"), U1: ["buffer", { A: "a", Y: "y" }], U2: ["buffer", { A: "b", Y: "y" }] });
    expect(b.set({ a: 1, b: 1 }).get("y")).toBe(1);
    expect(b.kinds()).toEqual([]);
    expect(b.set({ b: 0 }).get("y")).toBe("X");
    expect(b.sim.activeWarnings()[0]).toMatchObject({ kind: "conflict", devices: ["U1", "U2"] });
  });

  test("VDD wired to GND", () => {
    const b = new Bench({ V: ["vdd", { Y: "x" }], G: ["gnd", { Y: "x" }] }).run(20);
    expect([b.get("x"), b.kinds()]).toEqual(["X", ["conflict"]]);
  });

  test("an unconnected input is reported, and an unconnected output is not", () => {
    const b = new Bench({ ...toggles("a"), U: ["and2", { A: "a" }] }).run(20);
    expect(b.sim.activeWarnings().map((w) => [w.kind, w.devices])).toEqual([["floating", ["U"]]]);
  });

  test("a glitch of a few ns is not reported", () => {
    const b = new Bench({ ...toggles("a"), I: ["not", { A: "a", Y: "n" }], U1: ["buffer", { A: "a", Y: "y" }], U2: ["not", { A: "n", Y: "y" }] });
    b.set({ a: 1 }).set({ a: 0 });
    expect(b.sim.warnings.size).toBe(0);
  });
});

describe("feedback and clocks", () => {
  test("a NAND latch starts unknown, then sets, holds and resets", () => {
    const b = new Bench({
      SN: ["toggle", { Y: "sn" }, { initial: 1 }], RN: ["toggle", { Y: "rn" }, { initial: 1 }],
      U1: ["nand2", { A: "sn", B: "qn", Y: "q" }], U2: ["nand2", { A: "rn", B: "q", Y: "qn" }],
    }).run(40);
    expect(b.get("q")).toBe("X");
    b.set({ SN: 0 });
    b.set({ SN: 1 });
    expect([b.get("q"), b.get("qn")]).toEqual([1, 0]);
    b.set({ RN: 0 });
    b.set({ RN: 1 });
    expect([b.get("q"), b.get("qn")]).toEqual([0, 1]);
  });

  test("an enabled ring oscillator runs with a period of twice its delay", () => {
    const b = new Bench({
      ...toggles("en"),
      U1: ["nand2", { A: "en", B: "c", Y: "a" }], U2: ["not", { A: "a", Y: "b" }], U3: ["not", { A: "b", Y: "c" }],
      W: ["wave_probe", { A: "c" }],
    });
    b.run(20).set({ en: 1 }, 200);
    const t = b.sim.traces.get("W")!.times.slice(-5);
    expect(t.slice(1).map((v, i) => v - t[i]!)).toEqual([3, 3, 3, 3]);
  });

  test("a runaway circuit stops when its work limit is used up, and can go on", () => {
    const b = new Bench({ ...toggles("en"), U1: ["nand2", { A: "en", B: "a", Y: "a" }] }).set({ en: 1 });
    expect(b.sim.advanceTo(1e12, 1000)).toBe(false);
    const reached = b.sim.time;
    expect(reached).toBeLessThan(2000);
    expect(b.sim.advanceTo(reached + 100)).toBe(true);
    expect(b.sim.time).toBe(reached + 100);
  });

  test("a ripple counter counts, one gate delay per bit", () => {
    const parts: Parts = { CLK: ["pulse", { Y: "c0" }, { frequency: 10_000_000 }] };
    for (let i = 0; i < 4; i++) {
      parts[`F${i}`] = ["dff", { D: `c${i + 1}`, CLK: `c${i}`, Q: `q${i}`, QN: `c${i + 1}` }];
      parts[`W${i}`] = ["wave_probe", { A: `q${i}` }];
    }
    const b = new Bench(parts);
    for (let n = 1; n <= 20; n++) {
      b.sim.advanceTo(100 * n);
      const count = [0, 1, 2, 3].reduce((sum, i) => sum + Number(b.get(`q${i}`)) * 2 ** i, 0);
      expect(count).toBe(n % 16);
    }
    // At the 16th clock edge, every bit falls, each 1 ns after the one before.
    expect([0, 1, 2, 3].map((i) => b.sim.traces.get(`W${i}`)!.times.includes(1551 + i))).toEqual([true, true, true, true]);
  });

  test("a shift register moves one step per clock, even with a delayed clock", () => {
    const b = new Bench({
      ...toggles("d", "clk"), B: ["buffer", { A: "clk", Y: "clk2" }],
      F1: ["dff", { D: "d", CLK: "clk", Q: "q1" }], F2: ["dff", { D: "q1", CLK: "clk2", Q: "q2" }],
    });
    b.set({ d: 1 });
    b.set({ clk: 1 });
    expect([b.get("q1"), b.get("q2")]).toEqual([1, 0]);
    b.set({ clk: 0 });
    b.set({ clk: 1 });
    expect(b.get("q2")).toBe(1);
  });

  test("results don't depend on how often the simulator is advanced", () => {
    const parts: Parts = { P: ["pulse", { Y: "p" }, { frequency: 33_000_000 }], U1: ["nand2", { A: "p", B: "a", Y: "a" }], W: ["wave_probe", { A: "a" }] };
    const [one, many] = [new Bench(parts), new Bench(parts)];
    one.sim.advanceTo(1000);
    for (let t = 0; t <= 1000; t += 0.3) many.sim.advanceTo(t);
    many.sim.advanceTo(1000);
    expect(many.sim.traces.get("W")!.times).toEqual(one.sim.traces.get("W")!.times);
  });
});

describe("hierarchy", () => {
  const nand = circuit("nand", { ...pins(["a", "b"], ["y"]), ...cmosNand });
  const base = libraries(nand);
  const latch = circuit("latch", {
    ...pins(["d", "en"], ["q"]),
    U1: ["my/nand", { a: "d", b: "en", y: "s" }], U2: ["my/nand", { a: "s", b: "en", y: "r" }],
    U3: ["my/nand", { a: "s", b: "qn", y: "q" }], U4: ["my/nand", { a: "r", b: "q", y: "qn" }],
  }, base);
  const withLatch = libraries(nand, latch);
  const dff = circuit("my_dff", {
    ...pins(["d", "clk"], ["q"]),
    I: ["not", { A: "clk", Y: "clkn" }],
    M: ["my/latch", { d: "d", en: "clkn", q: "m" }], S: ["my/latch", { d: "m", en: "clk", q: "q" }],
  }, withLatch);
  const all = libraries(nand, latch, dff);

  test("a flip-flop built from home-made transistor NANDs drives a counter", () => {
    const parts: Parts = { ...toggles("rst"), CLK: ["pulse", { Y: "clk" }, { frequency: 5_000_000 }], INV: ["not", { A: "rst", Y: "run" }] };
    // Two-bit synchronous counter, held at 0 during reset.
    Object.assign(parts, {
      X0: ["not", { A: "q0", Y: "n0" }], A0: ["and2", { A: "n0", B: "run", Y: "d0" }],
      X1: ["xor2", { A: "q0", B: "q1", Y: "n1" }], A1: ["and2", { A: "n1", B: "run", Y: "d1" }],
      F0: ["my/my_dff", { d: "d0", clk: "clk", q: "q0" }], F1: ["my/my_dff", { d: "d1", clk: "clk", q: "q1" }],
    });
    const b = new Bench(parts, all);
    expect(b.netlist.problems).toEqual([]);
    expect(b.netlist.devices.length).toBe(2 * (8 * 6 + 1) + 7);
    b.set({ rst: 1 }, 400);
    expect([b.get("q1"), b.get("q0")]).toEqual([0, 0]);
    b.set({ rst: 0 }, 1);
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) seen.push(`${b.run(200).get("q1")}${b.get("q0")}`);
    expect(seen).toEqual(["01", "10", "11", "00", "01"]);
    expect([...b.sim.warnings.values()].filter((w) => w.active)).toEqual([]);
  });

  test("a component can be tried on its own, by switching its input pins", () => {
    const net = driveInputs(flatten(nand, (r) => all.find(r)));
    const sim = new Simulator(net);
    const y = () => sim.values[net.netNames.indexOf("y")];
    sim.advanceTo(40);
    expect([y(), sim.isOn("P1"), sim.isOn("N1"), sim.isOn("VDD")]).toEqual([1, true, false, false]);
    sim.toggle("I_a");
    sim.toggle("I_b");
    sim.advanceTo(80);
    expect([y(), sim.isOn("P1"), sim.isOn("N1")]).toEqual([0, false, true]);
    expect(sim.warnings.size).toBe(0);
  });

  test("an input pin that something else drives is left alone", () => {
    const c = circuit("c", { P: ["pin_in", { P: "a" }, { name: "a" }], T: ["toggle", { Y: "a" }], I2: ["pin_in", { P: "a" }, { name: "a" }] });
    expect(driveInputs(flatten(c, (r) => all.find(r))).devices.map((d) => d.path)).toEqual(["T"]);
  });

  test("nets inside a component can be looked up by where it is placed", () => {
    const b = new Bench({ ...toggles("a", "b"), U: ["my/nand", { a: "a", b: "b", y: "y" }] }, all).set({ a: 1, b: 1 });
    const scope = b.netlist.scopes.get("U")!;
    const inside = (name: string) => b.sim.values[scope.nets[scope.connectivity.netNames.indexOf(name)]!];
    expect([inside("mid"), inside("y")]).toEqual([0, 0]);
    expect(b.netlist.netNames).toContain("U/mid");
    expect(b.netlist.netNames).not.toContain("U/y");
  });

  test("a component that contains itself, and one that is missing, are reported", () => {
    const loop: Component = circuit("loop", { ...pins(["a"], []) });
    loop.schematic!.instances.push({ id: "SELF", of: "my/loop", x: 100, y: 0, rot: 0, mirror: false, params: {} });
    const libs = libraries(loop);
    const top = circuit("top", { U: ["my/loop", {}] }, libs);
    top.schematic!.instances.push({ id: "GONE", of: "my/gone", x: 200, y: 0, rot: 0, mirror: false, params: {} });
    const net = flatten(top, (r) => libs.find(r));
    expect(net.problems.map((p) => p.where)).toEqual(["top: GONE", "loop: SELF"]);
    expect(() => new Simulator(net).advanceTo(100)).not.toThrow();
  });

  test("bad settings are reported once and replaced by the default", () => {
    const osc = circuit("osc", { ...pins([], ["y"]), P: ["pulse", { Y: "y" }, { frequency: -5, duty: "x", colour: 1 }] });
    const libs = libraries(osc);
    const b = new Bench({ A: ["my/osc", { y: "y1" }], B: ["my/osc", { y: "y2" }] }, libs);
    expect(b.netlist.problems).toHaveLength(3);
    expect(b.netlist.devices[0]!.params).toEqual({ frequency: 1_000_000, duty: 50, delay: 0 });
  });

  test("a design that grows out of control is stopped", () => {
    const levels: Component[] = [circuit("l0", { U: ["not", {}] })];
    for (let i = 1; i < 9; i++) {
      const libs = libraries(...levels);
      levels.push(circuit(`l${i}`, Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`U${k}`, [`my/l${i - 1}`, {}]])), libs));
    }
    const libs = libraries(...levels);
    const net = flatten(levels.at(-1)!, (r) => libs.find(r));
    expect(net.problems.at(-1)!.message).toContain("too large");
  });
});
