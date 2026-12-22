/** Checks every built-in part against a separately written description of what it should do. */
import { describe, expect, test } from "vitest";
import { CATEGORIES, partLabel } from "../app/parts.ts";
import { busPieces, placedPins, RADIXES, readBus, sizedSymbol, type Value } from "../src/index.ts";
import { Bench, combinations, libraries, type Parts } from "./helpers.ts";

const LETTERS = ["A", "B", "C", "D"];

/** One toggle per input, each named after its pin. */
function withToggles(part: string, inputs: string[], outputs: string[]): Bench {
  const parts: Parts = { U: [part, Object.fromEntries([...inputs, ...outputs].map((p) => [p, p]))] };
  for (const p of inputs) parts[p] = ["toggle", { Y: p }];
  return new Bench(parts);
}

const GATES: Record<string, (ones: number, n: number) => boolean> = {
  and: (ones, n) => ones === n,
  nand: (ones, n) => ones !== n,
  or: (ones) => ones > 0,
  nor: (ones) => ones === 0,
  xor: (ones) => ones % 2 === 1,
  xnor: (ones) => ones % 2 === 0,
};

describe("gates", () => {
  const cases = [2, 3, 4].flatMap((n) => Object.keys(GATES).map((g) => [g, n] as const));
  test.each(cases)("%s%i", (g, n) => {
    const inputs = LETTERS.slice(0, n);
    const b = withToggles(`${g}${n}`, inputs, ["Y"]);
    for (const row of combinations(n)) {
      b.set(Object.fromEntries(inputs.map((p, i) => [p, row[i]!])));
      expect(b.get("Y"), row.join("")).toBe(GATES[g]!(row.filter(Boolean).length, n) ? 1 : 0);
    }
  });

  test("buffer and not", () => {
    for (const v of [0, 1] as const) {
      expect(withToggles("buffer", ["A"], ["Y"]).set({ A: v }).get("Y")).toBe(v);
      expect(withToggles("not", ["A"], ["Y"]).set({ A: v }).get("Y")).toBe(1 - v);
    }
  });

  test("a floating input gives an unknown output only when it matters", () => {
    const half = (part: string, a: 0 | 1) => new Bench({ T: ["toggle", { Y: "a" }, { initial: a }], U: [part, { A: "a", Y: "y" }] }).run(40).get("y");
    expect([half("and2", 0), half("and2", 1), half("or2", 0), half("or2", 1), half("xor2", 0)]).toEqual([0, "X", "X", 1, "X"]);
  });

  test("the output changes exactly 1 ns after the input", () => {
    const b = withToggles("not", ["A"], ["Y"]).run(20);
    b.set({ A: 1 }, 1);
    expect([b.get("A"), b.get("Y")]).toEqual([1, 1]);
    b.run(1);
    expect(b.get("Y")).toBe(0);
  });
});

describe("muxes", () => {
  test.each([1, 2])("%i select input(s)", (bits) => {
    const data = Array.from({ length: 2 ** bits }, (_, i) => `D${i}`);
    const select = bits === 1 ? ["S"] : ["S1", "S0"];
    const b = withToggles(`mux${data.length}`, [...data, ...select], ["Y"]);
    for (const row of combinations(data.length + bits)) {
      b.set(Object.fromEntries([...data, ...select].map((p, i) => [p, row[i]!])));
      const chosen = parseInt(row.slice(data.length).join(""), 2);
      expect(b.get("Y"), row.join("")).toBe(row[chosen]);
    }
  });

  test("3 to 1, where both select inputs at 1 also choose D2", () => {
    const pins = ["D0", "D1", "D2", "S1", "S0"];
    const b = withToggles("mux3", pins, ["Y"]);
    for (const row of combinations(5)) {
      b.set(Object.fromEntries(pins.map((p, i) => [p, row[i]!])));
      expect(b.get("Y"), row.join("")).toBe(row[Math.min(2, 2 * row[3]! + row[4]!)]);
    }
  });

  test("an unknown select doesn't matter when the inputs agree", () => {
    const b = new Bench({ T: ["toggle", { Y: "a" }], U: ["mux2", { D0: "a", D1: "a", Y: "y" }] }).run(40);
    expect(b.get("y")).toBe(0);
  });
});

describe("storage", () => {
  const q = (b: Bench) => [b.get("Q"), b.get("QN")];
  const clock = (b: Bench) => {
    b.set({ CLK: 1 });
    b.set({ CLK: 0 });
  };

  test("SR latch sets, holds and resets, and is unknown after both are released at once", () => {
    const b = withToggles("sr_latch", ["S", "R"], ["Q", "QN"]).run(20);
    expect(q(b)).toEqual([0, 1]);
    expect(q(b.set({ S: 1 }))).toEqual([1, 0]);
    expect(q(b.set({ S: 0 }))).toEqual([1, 0]);
    expect(q(b.set({ R: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ R: 0 }))).toEqual([0, 1]);
    expect(q(b.set({ S: 1, R: 1 }))).toEqual([0, 0]);
    expect(q(b.set({ R: 0 }))).toEqual([1, 0]);
    b.set({ R: 1 });
    expect(q(b.set({ S: 0, R: 0 }))).toEqual(["X", "X"]);
    expect(q(b.set({ R: 1 }))).toEqual([0, 1]);
  });

  test("D latch follows while enabled and holds otherwise", () => {
    const b = withToggles("d_latch", ["D", "EN"], ["Q", "QN"]);
    expect(q(b.set({ D: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ EN: 1 }))).toEqual([1, 0]);
    expect(q(b.set({ D: 0 }))).toEqual([0, 1]);
    b.set({ D: 1 });
    b.set({ EN: 0 });
    expect(q(b.set({ D: 0 }))).toEqual([1, 0]);
  });

  test("D flip-flop changes only on the rising edge", () => {
    const b = withToggles("dff", ["D", "CLK"], ["Q", "QN"]);
    expect(q(b.set({ D: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ CLK: 1 }))).toEqual([1, 0]);
    expect(q(b.set({ D: 0 }))).toEqual([1, 0]);
    expect(q(b.set({ CLK: 0 }))).toEqual([1, 0]);
    expect(q(b.set({ CLK: 1 }))).toEqual([0, 1]);
  });

  test("a clock that is already 1 at the start is not a rising edge", () => {
    const b = new Bench({ D: ["vdd", { Y: "d" }], C: ["gnd", { Y: "c" }], N: ["not", { A: "c", Y: "clk" }], U: ["dff", { D: "d", CLK: "clk", Q: "Q" }] });
    expect(b.run(50).get("Q")).toBe(0);
  });

  /** Compares a flip-flop with a plain description of it, over many random steps. */
  const DATA: Record<string, [inputs: string[], next: (q: number, v: Record<string, number>) => number]> = {
    dff: [["D"], (_q, v) => v.D!],
    jkff: [["J", "K"], (q, v) => (v.J && v.K ? 1 - q : v.J ? 1 : v.K ? 0 : q)],
    tff: [["T"], (q, v) => (v.T ? 1 - q : q)],
    dff_en: [["D", "EN"], (q, v) => (v.EN ? v.D! : q)],
  };
  const VERSIONS: Record<string, string[]> = {
    "": [], _aset: ["SET"], _aclr: ["CLR"], _aset_aclr: ["SET", "CLR"], _sset: ["S_SET"], _sclr: ["S_CLR"], _sset_sclr: ["S_SET", "S_CLR"],
  };
  const cases = Object.keys(DATA).flatMap((kind) => Object.keys(VERSIONS).filter((v) => kind !== "dff_en" || ["", "_aclr", "_sclr"].includes(v)).map((v) => [kind, v] as const));
  test.each(cases)("%s%s follows its description", (kind, version) => {
    const [data, next] = DATA[kind]!;
    const inputs = [...data, "CLK", ...VERSIONS[version]!];
    const b = withToggles(kind + version, inputs, ["Q", "QN"]).run(20);
    const v: Record<string, number> = Object.fromEntries(inputs.map((p) => [p, 0]));
    let expected = 0;
    let seed = 7;
    for (let step = 0; step < 400; step++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const pin = inputs[(seed >> 8) % inputs.length]!;
      v[pin] = 1 - v[pin]!;
      if (pin === "CLK" && v.CLK) expected = v.S_CLR ? 0 : v.S_SET ? 1 : next(expected, v);
      if (v.SET) expected = 1;
      if (v.CLR) expected = 0;
      b.set({ [pin]: v[pin] as 0 | 1 }, 5);
      expect(q(b), `step ${step}`).toEqual([expected, 1 - expected]);
    }
  });

  test.each(["", "_set", "_clr", "_set_clr"])("D latch%s", (version) => {
    const inputs = ["D", "EN", ...(version.includes("set") ? ["SET"] : []), ...(version.includes("clr") ? ["CLR"] : [])];
    for (const row of combinations(inputs.length)) {
      for (const start of [0, 1] as const) {
        const b = withToggles(`d_latch${version}`, inputs, ["Q", "QN"]).set({ D: start, EN: 1 }).set({ EN: 0 });
        const v = Object.fromEntries(inputs.map((p, i) => [p, row[i]!]));
        b.set(v);
        const expected = v.CLR ? 0 : v.SET ? 1 : v.EN ? v.D! : start;
        expect(q(b), row.join("")).toEqual([expected, 1 - expected]);
      }
    }
  });

  test("SR latch with enable ignores S and R while EN is 0", () => {
    const b = withToggles("sr_latch_en", ["S", "EN", "R"], ["Q", "QN"]).run(20);
    expect(q(b.set({ S: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ EN: 1 }))).toEqual([1, 0]);
    b.set({ EN: 0 });
    b.set({ S: 0 });
    expect(q(b.set({ R: 1 }))).toEqual([1, 0]);
    expect(q(b.set({ EN: 1 }))).toEqual([0, 1]);
  });

  test("SR latch with active-low inputs", () => {
    const b = withToggles("sr_latch_n", ["S_N", "R_N"], ["Q", "QN"]).run(20);
    expect(q(b)).toEqual([1, 1]);
    expect(q(b.set({ S_N: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ R_N: 1 }))).toEqual([0, 1]);
    expect(q(b.set({ S_N: 0 }))).toEqual([1, 0]);
    expect(q(b.set({ S_N: 1 }))).toEqual([1, 0]);
  });

  test("JK flip-flop, for every J, K and stored value", () => {
    for (const [j, k, start] of combinations(3) as [0 | 1, 0 | 1, 0 | 1][]) {
      const b = withToggles("jkff", ["J", "K", "CLK"], ["Q", "QN"]).set({ J: start });
      clock(b);
      expect(b.get("Q")).toBe(start);
      b.set({ J: j, K: k });
      clock(b);
      const expected = j && k ? 1 - start : j ? 1 : k ? 0 : start;
      expect(q(b), `${j}${k}${start}`).toEqual([expected, 1 - expected]);
    }
  });

  test("T flip-flop", () => {
    const b = withToggles("tff", ["T", "CLK"], ["Q", "QN"]);
    clock(b);
    expect(b.get("Q")).toBe(0);
    b.set({ T: 1 });
    clock(b);
    expect(b.get("Q")).toBe(1);
    clock(b);
    expect(q(b)).toEqual([0, 1]);
  });
});

describe("the parts list", () => {
  const library = libraries().libraries.get("builtin")!;
  const listed = CATEGORIES.flatMap((c) => c.entries.flatMap((e) => (typeof e === "string" ? [[c.folder, e]] : e.versions.map(([kind]) => [c.folder, kind]))));

  test("has every built-in part once, except those that are only kept for old files", () => {
    const kinds = [...library.entries].map(([name, { category }]) => `${category}/${name}`);
    expect(listed.map((l) => l.join("/")).sort()).toEqual(kinds.sort());
  });

  test("gives every part a name of its own", () => {
    const names = listed.map(([, kind]) => partLabel(`builtin/${kind}`));
    expect(new Set(names).size).toBe(names.length);
    expect(["and3", "dff", "dff_aclr", "bus_decoder", "sr_latch_n"].map((k) => partLabel(`builtin/${k}`))).toEqual(["AND3", "D flip-flop", "D flip-flop, async clear", "Bus decoder", "SR latch, active low"]);
  });
});

describe("bus decoder", () => {
  const bits = (text: string) => [...text].map((c) => (c === "X" || c === "Z" ? c : Number(c)) as Value);
  test.each([
    ["1010", "A", "10", "-6", "1010"], ["0111", "7", "7", "7", "0111"], ["10100101", "A5", "165", "-91", "10100101"], ["11111111", "FF", "255", "-1", "11111111"],
    ["0000X101", "0X", "X", "X", "0000X101"], ["ZZZZ0001", "Z1", "X", "X", "ZZZZ0001"], ["ZZZZ", "Z", "Z", "Z", "ZZZZ"],
    ["1", "1", "1", "-1", "1"], ["10110", "16", "22", "-10", "10110"], ["1".repeat(64), "F".repeat(16), "18446744073709551615", "-1", "1".repeat(64)],
  ])("%s", (wires, ...shown) => {
    expect(RADIXES.map((radix) => readBus(bits(wires), radix))).toEqual(shown);
  });

  test("has a pin for each bit, one unit apart, and D0 stays in place", () => {
    const find = (ref: string) => libraries().find(ref);
    const pins = (bits: number) => placedPins([{ id: "B", of: "builtin/bus_decoder", x: 10, y: 5, rot: 0, mirror: false, params: { bits } }], find);
    for (const n of [1, 5, 64]) expect(pins(n).map((p) => [p.pin, ...p.at])).toEqual(Array.from({ length: n }, (_, i) => [`D${n - 1 - i}`, 11 - (n - 1 - i), 5]));
    // Anything else can't be used.
    for (const n of [0, 2.5, 65]) expect(pins(n)).toHaveLength(4);
  });

  test("reads as many wires as it is wide", () => {
    const b = new Bench({ V: ["vdd", { Y: "v" }], G: ["gnd", { Y: "g" }], B: ["bus_decoder", { D4: "v", D3: "g", D2: "v", D1: "v", D0: "g" }, { bits: 5 }] }).run(10);
    const device = b.netlist.devices.find((d) => d.path === "B")!;
    expect(readBus(device.nets.map((n) => b.sim.values[n]!), "Decimal")).toBe("22");
  });

  test("has the same screen and pins as a bus probe, so that one can take the place of the other", () => {
    const parts = (kind: string, bits: number) => {
      const { shapes, pins } = sizedSymbol(kind, { bits })!;
      return { pins, screen: shapes.find((s) => s.type === "rect" && s.corner) };
    };
    for (const n of [1, 4, 16, 64]) expect(parts("bus_probe", n)).toEqual(parts("bus_decoder", n));
  });

  test("a bus probe records its wires, the highest bit first", () => {
    const b = new Bench({
      V: ["vdd", { Y: "v" }], P: ["pulse", { Y: "p" }, { frequency: 10_000_000 }], B: ["bus_probe", { D2: "v", D0: "p" }, { bits: 3 }],
    }).run(120);
    const { nets } = b.netlist.devices.find((d) => d.path === "B")!;
    const pieces = busPieces(nets.map((n) => b.sim.history.get(n)!), 0, 120, 1);
    expect(pieces).toEqual([{ from: 0, to: 50, value: [1, "Z", 0] }, { from: 50, to: 100, value: [1, "Z", 1] }, { from: 100, to: 120, value: [1, "Z", 0] }]);
  });

  test("a radix that doesn't exist is reported, and hexadecimal is used", () => {
    const { netlist } = new Bench({ B: ["bus_decoder", {}, { radix: "Octal" }] });
    expect(netlist.problems.map((p) => p.message)).toEqual([expect.stringContaining("should be one of: Hexadecimal")]);
    expect(netlist.devices[0]!.params.radix).toBe("Hexadecimal");
  });
});

describe("sources and probes", () => {
  test("VDD is 1 and GND is 0", () => {
    const b = new Bench({ V: ["vdd", { Y: "v" }], G: ["gnd", { Y: "g" }] });
    expect([b.get("v"), b.get("g")]).toEqual([1, 0]);
  });

  test("a toggle flips on each click, even twice at the same moment", () => {
    const b = new Bench({ T: ["toggle", { Y: "a" }, { initial: 1 }] });
    expect(b.sim.toggle("T")).toBe(0);
    expect(b.run(5).get("a")).toBe(0);
    b.sim.toggle("T");
    expect(b.sim.toggle("T")).toBe(0);
    expect(b.run(5).get("a")).toBe(0);
    expect(() => b.sim.toggle("nope")).toThrow();
  });

  test("pulse frequency, duty cycle and delay", () => {
    const b = new Bench({ P: ["pulse", { Y: "p" }, { frequency: 10_000_000, duty: 30, delay: 25 }], W: ["wave_probe", { A: "p" }] });
    b.run(300);
    const t = b.sim.traces.get("W")!;
    expect(t.times).toEqual([0, 95, 125, 195, 225, 295]);
    expect(t.values).toEqual([0, 1, 0, 1, 0, 1]);
    expect([t.at(94), t.at(95), t.at(1000)]).toEqual([0, 1, 1]);
  });

  test("a period that isn't a whole number of ns doesn't drift", () => {
    const b = new Bench({ P: ["pulse", { Y: "p" }, { frequency: 30_000_000 }], W: ["wave_probe", { A: "p" }] });
    b.run(1_000_000);
    const rises = b.sim.traces.get("W")!.values.filter((v) => v === 1).length;
    expect(rises).toBe(30_000);
  });

  test("the fastest pulse with an extreme duty cycle still pulses", () => {
    for (const duty of [1, 99]) {
      const b = new Bench({ P: ["pulse", { Y: "p" }, { frequency: 100_000_000, duty }], W: ["wave_probe", { A: "p" }] }).run(100);
      expect(b.sim.traces.get("W")!.times.length).toBeGreaterThan(18);
    }
  });
});
