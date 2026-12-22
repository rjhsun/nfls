/** Setup and hold time, and outputs that are undecided for a while. */
import { describe, expect, test } from "vitest";
import { behaviorOf, driveInputs, flatten, Simulator, timingOf, type Input, type Moment, type ParamValue, type Violation } from "../src/index.ts";
import { circuit, libraries } from "./helpers.ts";

/** Runs one part through a list of changes, and keeps its own clock. */
function bench(kind: string, params: Record<string, ParamValue>, start: Record<string, Input> = {}, random = () => 0.6) {
  const behavior = behaviorOf(kind, params)!;
  const evaluate = behavior.create(timingOf(params));
  const now: Record<string, Input> = { ...Object.fromEntries(behavior.inputs.map((n) => [n, 0])), ...start };
  const violations: (Violation & { time: number })[] = [];
  let wakes: number[] = [];
  let settled = 0;
  let out: unknown[] = [];
  const run = (time: number, change: Record<string, Input> = {}) => {
    const before = behavior.inputs.map((n) => now[n]!);
    Object.assign(now, change);
    const m: Moment = { time, random, wakeAt: (t) => wakes.push(t), violated: (v) => violations.push({ ...v, time }), settled: () => settled++ };
    out = evaluate(behavior.inputs.map((n) => now[n]!), before, m);
  };
  run(0);
  return {
    violations,
    get settled() { return settled; },
    get wakes() { return wakes; },
    /** Goes to a moment, stopping where the part asked to be woken. */
    at(time: number, change: Record<string, Input> = {}) {
      for (const t of wakes.filter((w) => w < time).sort((a, b) => a - b)) run(t);
      wakes = wakes.filter((w) => w >= time);
      if (wakes.includes(time) || Object.keys(change).length) run(time, change);
      return out[0];
    },
  };
}
const limits = { ideal: 0, setup: 5, hold: 3, settle: 10 };

describe("a D flip-flop", () => {
  test("D that is still long enough is stored as usual", () => {
    const b = bench("dff", limits);
    b.at(95, { D: 1 });
    expect(b.at(100, { CLK: 1 })).toBe(1);
    expect(b.at(103, { D: 0 })).toBe(1);
    expect(b.violations).toEqual([]);
  });

  test("a change just before the edge breaks the setup time", () => {
    const b = bench("dff", limits);
    b.at(96, { D: 1 });
    expect(b.at(100, { CLK: 1 })).toBe("X");
    expect(b.violations).toEqual([{ rule: "setup", inputs: [0], distance: 4, limit: 5, time: 100 }]);
    // -ln(1 - 0.6) * 10 is 9.2 ns, and 0.6 settles to 1.
    expect(b.at(108)).toBe("X");
    expect(b.at(109)).toBe(1);
    expect(b.settled).toBe(1);
  });

  test("a change at the edge or just after it breaks the hold time", () => {
    for (const t of [100, 102]) {
      const b = bench("dff", limits, {}, () => 0.3);
      if (t > 100) expect(b.at(100, { CLK: 1 })).toBe(0);
      expect(b.at(t, t > 100 ? { D: 1 } : { D: 1, CLK: 1 })).toBe("X");
      expect(b.violations).toEqual([{ rule: "hold", inputs: [0], distance: t - 100, limit: 3, time: t }]);
      expect(b.at(150)).toBe(0);
    }
  });

  test("a change that wouldn't make a difference does no harm", () => {
    const en = bench("dff_en", limits);
    en.at(98, { D: 1 });
    expect(en.at(100, { CLK: 1 })).toBe(0);
    const clr = bench("dff_sclr", limits, { S_CLR: 1 });
    clr.at(98, { D: 1 });
    expect(clr.at(100, { CLK: 1 })).toBe(0);
    expect([...en.violations, ...clr.violations]).toEqual([]);
  });

  test("the falling edge has no setup or hold time", () => {
    const b = bench("dff", limits);
    b.at(100, { CLK: 1 });
    b.at(149, { D: 1 });
    b.at(150, { CLK: 0 });
    expect(b.at(151, { D: 0 })).toBe(0);
    expect(b.violations).toEqual([]);
  });

  test("clear and a good clock edge both end the doubt", () => {
    for (const [kind, end] of [["dff_aclr", { CLR: 1 }], ["dff", { CLK: 0 }]] as const) {
      const b = bench(kind, { ...limits, settle: 1000 }, { D: 1 });
      b.at(98, { D: 0 });
      expect(b.at(100, { CLK: 1 })).toBe("X");
      b.at(110, end);
      expect(b.at(120, { CLK: kind === "dff" ? 1 : 0 })).toBe(0);
      expect(b.settled).toBe(1);
      expect(b.at(5000)).toBe(0);
    }
  });

  test.each([["it is ideal, which is the default", {}], ["it is ideal and has times", { ...limits, ideal: 1 }], ["the times are 0", { ideal: 0, setup: 0, hold: 0 }]])("nothing goes wrong while %s", (_, params) => {
    const b = bench("dff", params as Record<string, ParamValue>);
    b.at(99, { D: 1 });
    expect(b.at(100, { CLK: 1, D: 0 })).toBe(1);
    expect([b.violations, b.wakes]).toEqual([[], []]);
  });

  test("it has usable times as soon as it isn't ideal", () => expect(timingOf({ ideal: 0 })).toEqual({ setup: 5, hold: 1, settle: 20 }));

  test("it settles to 0 about as often as to 1, and the average wait is the settling time", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let ones = 0;
    let wait = 0;
    for (let i = 0; i < 4000; i++) {
      const b = bench("dff", { ...limits, settle: 50 }, {}, random);
      b.at(99, { D: 1 });
      b.at(100, { CLK: 1 });
      wait += b.wakes[0]! - 100;
      ones += Number(b.at(2000));
    }
    expect(Math.abs(ones / 4000 - 0.5)).toBeLessThan(0.05);
    expect(Math.abs(wait / 4000 - 50)).toBeLessThan(5);
  });
});

test("only the bits of a register that were changing are undecided", () => {
  const b = bench("register", { ...limits, bits: 3 }, { D0: 1 });
  b.at(98, { D1: 1 });
  b.at(100, { CLK: 1 });
  expect(b.violations.map((v) => v.inputs)).toEqual([[1]]);
  expect(b.wakes).toHaveLength(1);
});

test("JK and T flip-flops have the same limits", () => {
  for (const [kind, pin] of [["jkff", "J"], ["tff", "T"]] as const) {
    const b = bench(kind, limits);
    b.at(97, { [pin]: 1 });
    expect(b.at(100, { CLK: 1 })).toBe("X");
  }
});

describe("latches, around the moment when EN falls", () => {
  test.each([["d_latch", { D: 1 }, { D: 0 }], ["sr_latch_en", { S: 1 }, { S: 0, R: 1 }]] as [string, Record<string, Input>, Record<string, Input>][])("%s", (kind, set, reset) => {
    const early = bench(kind, limits, { EN: 1 });
    expect(early.at(90, set)).toBe(1);
    expect(early.at(100, { EN: 0 })).toBe(1);
    expect(early.at(103, reset)).toBe(1);
    expect(early.violations).toEqual([]);

    const late = bench(kind, limits, { EN: 1 });
    expect(late.at(97, set)).toBe(1);
    expect(late.at(100, { EN: 0 })).toBe("X");
    expect(late.violations.map((v) => [v.rule, v.distance])).toEqual([["setup", 3]]);
    expect(late.at(200)).toBe(1);

    const after = bench(kind, limits, { EN: 1 });
    after.at(100, { EN: 0 });
    expect(after.at(101, set)).toBe("X");
    expect(after.violations.map((v) => [v.rule, v.distance])).toEqual([["hold", 1]]);
    // Opening it again decides it.
    expect(after.at(105, { EN: 1 })).toBe(1);
  });

  test("clear decides it", () => {
    const b = bench("d_latch_clr", limits, { EN: 1 });
    b.at(98, { D: 1 });
    expect(b.at(100, { EN: 0 })).toBe("X");
    expect(b.at(101, { CLR: 1 })).toBe(0);
    expect(b.at(300, { CLR: 0 })).toBe(0);
  });
});

describe("in a circuit", () => {
  const libs = libraries();
  const make = (parts: Parameters<typeof circuit>[1], random: () => number) => {
    const netlist = driveInputs(flatten(circuit("top", parts, libs), (ref) => libs.find(ref)));
    expect(netlist.problems).toEqual([]);
    return new Simulator(netlist, { random });
  };
  let seed = 3;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

  test("two flip-flops in a row keep an undecided bit away from the rest of the circuit", () => {
    const sim = make({
      CLK: ["pulse", { Y: "clk" }, { frequency: 10_000_000 }], IN: ["pulse", { Y: "in" }, { frequency: 3_170_000 }],
      A: ["dff", { D: "in", CLK: "clk", Q: "a" }, { ideal: 0, setup: 8, hold: 1, settle: 4 }], B: ["dff", { D: "a", CLK: "clk", Q: "b" }, { ideal: 0, setup: 8, hold: 1, settle: 4 }],
      WA: ["wave_probe", { A: "a" }], WB: ["wave_probe", { A: "b" }],
    }, random);
    sim.advanceTo(100_000);
    const undecided = (probe: string) => sim.traces.get(probe)!.values.filter((v, i) => v === "X" && i > 0).length;
    expect(undecided("WA")).toBeGreaterThan(10);
    expect(undecided("WB")).toBe(0);
    const warning = sim.warnings.get([...sim.warnings.keys()].find((k) => k.startsWith("timing"))!)!;
    expect(warning.devices).toEqual(["A"]);
    expect(warning.message).toMatch(/^D of A changed (\d ns before CLK rose. This breaks its setup time of 8|at the moment when CLK rose. This breaks its hold time of 1) ns\./);
  });

  test("a shift register works with a hold time of 1 ns, the delay of one part, and not with more", () => {
    for (const hold of [1, 2]) {
      const stage = { ideal: 0, setup: 5, hold, settle: 5 };
      const sim = make({
        CLK: ["pulse", { Y: "clk" }, { frequency: 10_000_000 }],
        A: ["dff", { D: "an", CLK: "clk", Q: "a", QN: "an" }, stage], B: ["dff", { D: "a", CLK: "clk", Q: "b" }, stage], W: ["wave_probe", { A: "b" }],
      }, random);
      sim.advanceTo(3000);
      expect([...sim.warnings.values()].some((w) => w.kind === "timing")).toBe(hold > 1);
    }
  });
});
