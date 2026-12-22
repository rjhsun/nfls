/** Logic values and the behavior of every built-in gate, MUX and storage element. */

import { gateInputs } from "../model/sized-symbols.ts";
import { REGISTERS, selectCount, SIZED_GATES, sizeOf } from "../model/sizes.ts";
import { invertedPins } from "../model/levels.ts";
import type { ParamValue } from "../model/types.ts";
import { type Moment, type Timing, Undecided } from "./timing.ts";

/** 0 and 1, "X" for unknown, "Z" for floating (nothing is driving the wire). */
export type Value = 0 | 1 | "X" | "Z";
/** What an input sees. A floating input could be read either way, so it counts as unknown. */
export type Input = 0 | 1 | "X";

export const asInput = (v: Value): Input => (v === "Z" ? "X" : v);

export function not(a: Input): Input {
  return a === "X" ? "X" : a === 1 ? 0 : 1;
}
/** An unknown input doesn't matter if another input already decides the result. */
export function and(inputs: readonly Input[]): Input {
  if (inputs.includes(0)) return 0;
  return inputs.includes("X") ? "X" : 1;
}
export function or(inputs: readonly Input[]): Input {
  if (inputs.includes(1)) return 1;
  return inputs.includes("X") ? "X" : 0;
}
/** 1 when an odd number of inputs are 1. */
export function xor(inputs: readonly Input[]): Input {
  if (inputs.includes("X")) return "X";
  return inputs.filter((v) => v === 1).length % 2 === 1 ? 1 : 0;
}

/** Tries both values for every unknown input. The result is known only if it never changes. */
function tryAll(inputs: readonly Input[], f: (known: (0 | 1)[]) => 0 | 1): Input {
  const at = inputs.indexOf("X");
  if (at < 0) return f(inputs as (0 | 1)[]);
  const low = tryAll(inputs.with(at, 0), f);
  return low !== "X" && low === tryAll(inputs.with(at, 1), f) ? low : "X";
}

/**
 * Computes the outputs from the inputs. `before` holds the inputs as they were just before
 * this moment, which is what an edge-triggered part samples.
 */
export type Evaluate = (now: readonly Input[], before: readonly Input[], moment: Moment) => Value[];

export interface Behavior {
  inputs: readonly string[];
  outputs: readonly string[];
  /** Keeps its state. It starts at 0. */
  stores?: boolean;
  /** Makes one copy of the part, with its own stored state. */
  create: (timing: Timing) => Evaluate;
}

const LETTERS = ["A", "B", "C", "D"];

function gate(count: number, f: (inputs: readonly Input[]) => Input): Behavior {
  return { inputs: LETTERS.slice(0, count), outputs: ["Y"], create: () => (now) => [f(now)] };
}

/** What set and clear do to a stored bit. Clear wins when both are on. */
const setClear = (q: Input, set: Input, clear: Input) => tryAll([q, set, clear], ([q0, s, c]) => (c ? 0 : s ? 1 : q0!));

/** Finds the inputs called SET and CLR. One that a part doesn't have counts as 0. */
function controls(inputs: readonly string[], prefix: string): (values: readonly Input[]) => [set: Input, clear: Input] {
  const [set, clear] = [inputs.indexOf(`${prefix}SET`), inputs.indexOf(`${prefix}CLR`)];
  return (values) => [values[set] ?? 0, values[clear] ?? 0];
}

/**
 * Setup and hold time of a latch, around the moment when EN falls. The result takes the place of
 * the bit that an ideal latch would store.
 */
function latchTiming({ setup, hold, settle }: Timing, inputs: readonly string[]) {
  const undecided = new Undecided(settle);
  const en = inputs.indexOf("EN");
  const data = inputs.flatMap((name, i) => (["D", "S", "R"].includes(name) ? [i] : []));
  let last: readonly Input[] | undefined;
  let changed = { time: -Infinity, inputs: [] as number[] };
  let closed = -Infinity;
  /** `open` is what the latch would store if EN were still 1. `forced` is true while set or clear decides. */
  return (old: Input, ideal: Input, open: Input, forced: boolean, now: readonly Input[], m: Moment): Input => {
    let q = ideal;
    const wasOpen = last?.[en] === 1;
    const moved = data.filter((i) => last !== undefined && last[i] !== now[i]);
    last = now;
    undecided.finish(m, (_, value) => (q = value));
    if (forced || now[en] === 1) {
      undecided.stop(0, m);
      closed = -Infinity;
      // Only a change that reached the stored bit can be too late.
      if (forced) changed = { time: -Infinity, inputs: [] };
      else if (q !== old) changed = { time: m.time, inputs: moved };
      return forced ? ideal : q;
    }
    if (wasOpen && now[en] === 0) {
      closed = m.time;
      const distance = m.time - changed.time;
      if (distance > 0 && distance < setup) {
        undecided.start(0, m);
        m.violated({ rule: "setup", inputs: changed.inputs, distance, limit: setup });
      } else if (q === "X") undecided.start(0, m);
    }
    if (m.time < closed + hold && moved.length > 0 && open !== q && !undecided.has(0)) {
      undecided.start(0, m);
      m.violated({ rule: "hold", inputs: moved, distance: m.time - closed, limit: hold });
    }
    return undecided.has(0) ? "X" : q;
  };
}
const isTimed = ({ setup, hold }: Timing) => setup > 0 || hold > 0;

/** A latch: the stored bit follows D while EN is 1, and set and clear come first. It starts at 0. */
function latch(inputs: string[]): Behavior {
  const controlsNow = controls(inputs, "");
  return {
    inputs,
    outputs: ["Q", "QN"],
    stores: true,
    create: (timing) => {
      let q: Input = 0;
      const check = isTimed(timing) ? latchTiming(timing, inputs) : undefined;
      return (now, _before, m) => {
        const old = q;
        const [set, clear] = controlsNow(now);
        q = setClear(enabled(q, now[0]!, now[1]!), set, clear);
        if (check) q = check(old, q, now[0]!, set === 1 || clear === 1, now, m);
        return [q, not(q)];
      };
    },
  };
}

/**
 * Flip-flops that share a clock. `next` gives bit `i` from its old value and the inputs just
 * before the edge. Bits change only on a rising edge of CLK, and start at 0.
 * SET and CLR act at once. S_SET and S_CLR wait for the clock like the other inputs.
 */
function clocked(inputs: string[], outputs: string[], bits: number, next: (q: Input, before: readonly Input[], i: number) => Input): Behavior {
  const clk = inputs.indexOf("CLK");
  const [atOnce, atEdge] = [controls(inputs, ""), controls(inputs, "S_")];
  const sampled = inputs.flatMap((name, i) => (["CLK", "SET", "CLR"].includes(name) ? [] : [i]));
  const step = (q: Input, before: readonly Input[], i: number) => setClear(next(q, before, i), ...atEdge(before));
  const withInverse = outputs.length > bits;

  return {
    inputs,
    outputs,
    stores: true,
    create: (timing) => {
      const q = new Array<Input>(bits).fill(0);
      // An edge needs a known 0 first, so a clock that is still settling at the start is not an edge.
      let lastClock: Input = "X";
      const { setup, hold, settle } = timing;
      const timed = isTimed(timing);
      const undecided = new Undecided(settle);
      const lastChange = new Array<number>(inputs.length).fill(-Infinity);
      let last: readonly Input[] | undefined;
      /** The last rising edge: what was stored before it, what the inputs were, and which of them were moving. */
      let edge = { time: -Infinity, old: [...q], inputs: [] as readonly Input[], moving: new Set<number>() };

      /** Works out the bits again as if the moving inputs could have been read either way. */
      const doubt = (rule: "setup" | "hold", moving: number[], distance: number, limit: number, m: Moment) => {
        if (moving.length === 0) return;
        for (const i of moving) edge.moving.add(i);
        const seen = edge.inputs.map((v, i) => (edge.moving.has(i) ? "X" : v));
        let found = false;
        for (let i = 0; i < bits; i++) {
          if (undecided.has(i) || step(edge.old[i]!, seen, i) !== "X") continue;
          q[i] = "X";
          undecided.start(i, m);
          found = true;
        }
        if (found) m.violated({ rule, inputs: moving, distance, limit });
      };

      return (now, before, m) => {
        const clock = now[clk]!;
        if (timed) undecided.finish(m, (i, value) => (q[i] = value));
        if (lastClock === 0 && clock === 1) {
          const old = [...q];
          for (let i = 0; i < bits; i++) q[i] = step(old[i]!, before, i);
          if (timed) {
            edge = { time: m.time, old, inputs: before, moving: new Set() };
            const late = sampled.filter((i) => lastChange[i]! > m.time - setup);
            for (let i = 0; i < bits; i++) undecided.stop(i, m);
            doubt("setup", late, m.time - Math.max(...late.map((i) => lastChange[i]!)), setup, m);
            // Reading an input that is undecided itself makes this bit undecided too.
            for (let i = 0; i < bits; i++) if (q[i] === "X" && !undecided.has(i)) undecided.start(i, m);
          }
        }
        if (clock !== "X") lastClock = clock;
        if (timed) {
          const moved = sampled.filter((i) => last !== undefined && last[i] !== now[i]);
          last = now;
          for (const i of moved) lastChange[i] = m.time;
          if (m.time < edge.time + hold) doubt("hold", moved, m.time - edge.time, hold, m);
        }
        const [set, clear] = atOnce(now);
        for (let i = 0; i < bits; i++) q[i] = setClear(q[i]!, set, clear);
        if (timed && (set === 1 || clear === 1)) {
          for (let i = 0; i < bits; i++) undecided.stop(i, m);
          edge.time = -Infinity;
        }
        return withInverse ? [...q, ...q.map(not)] : [...q];
      };
    },
  };
}
const flipFlop = (inputs: string[], next: (q: Input, before: readonly Input[]) => Input): Behavior => clocked(inputs, ["Q", "QN"], 1, next);

function register(bits: number, extra: readonly string[]): Behavior {
  const names = (letter: string) => Array.from({ length: bits }, (_, i) => `${letter}${i}`);
  const inputs = [...names("D"), "CLK", ...extra];
  const en = inputs.indexOf("EN");
  return clocked(inputs, names("Q"), bits, (q, before, i) => (en < 0 ? before[i]! : enabled(q, before[i]!, before[en]!)));
}

/** Only looks at the inputs that the select inputs could be choosing, because trying every combination of many inputs takes too long. */
function multiplexer(count: number): Behavior {
  const selects = selectCount(count);
  return {
    inputs: [...Array.from({ length: count }, (_, i) => `D${i}`), ...Array.from({ length: selects }, (_, i) => `S${i}`)],
    outputs: ["Y"],
    create: () => (now) => {
      const possible = new Set<Input>();
      for (let n = 0; n < 2 ** selects; n++) {
        const matches = Array.from({ length: selects }, (_, i) => now[count + i]!).every((s, i) => s === "X" || s === ((n >> i) & 1));
        if (matches) possible.add(now[Math.min(n, count - 1)]!);
      }
      return [possible.size === 1 ? [...possible][0]! : "X"];
    },
  };
}

/** The versions of a flip-flop with set and clear: the end of its name, and the inputs that this adds. */
export const SET_CLEAR: readonly [suffix: string, inputs: readonly string[]][] = [
  ["", []],
  ["_aset", ["SET"]],
  ["_aclr", ["CLR"]],
  ["_aset_aclr", ["SET", "CLR"]],
  ["_sset", ["S_SET"]],
  ["_sclr", ["S_CLR"]],
  ["_sset_sclr", ["S_SET", "S_CLR"]],
];
const withSetClear = (kind: string, inputs: string[], next: (q: Input, before: readonly Input[]) => Input) =>
  SET_CLEAR.map(([suffix, extra]): [string, Behavior] => [kind + suffix, flipFlop([...inputs, ...extra], next)]);
const enabled = (q: Input, d: Input, en: Input) => tryAll([q, d, en], ([q0, d0, e]) => (e ? d0! : q0!));

/**
 * Two cross-coupled gates. `read` turns the inputs into set and reset. While both are on, NOR
 * gates put both outputs at 0, and NAND gates at 1.
 */
function srLatch(inputs: string[], both: 0 | 1, read: (values: readonly Input[]) => [set: Input, reset: Input]): Behavior {
  return {
    inputs,
    outputs: ["Q", "QN"],
    stores: true,
    create: (timing) => {
      let q: Input = 0;
      let bothOn = false;
      const check = isTimed(timing) && inputs.includes("EN") ? latchTiming(timing, inputs) : undefined;
      const next = (old: Input, s: Input, r: Input): Input => {
        // Releasing both at once is a race, so nobody can say which side wins.
        if (s === 0 && r === 0) return bothOn ? "X" : old;
        if (r === 0) return s === 1 || old === 1 ? 1 : "X";
        if (s === 0) return r === 1 || old === 0 ? 0 : "X";
        return "X";
      };
      return (now, _before, m) => {
        const [s, r] = read(now);
        const old = q;
        const bothNow = s === 1 && r === 1;
        q = next(q, s, r);
        bothOn = bothNow;
        if (check) {
          // What S and R would do if EN were still 1.
          const [s1, r1] = read(now.map((v, i) => (inputs[i] === "EN" ? 1 : v)));
          q = check(old, q, next(q, s1, r1), false, now, m);
        }
        return bothNow ? [both, both] : [q, not(q)];
      };
    },
  };
}

export const BEHAVIORS: Readonly<Record<string, Behavior>> = {
  buffer: gate(1, ([a]) => a!),
  not: gate(1, ([a]) => not(a!)),
  ...Object.fromEntries(
    [2, 3, 4].flatMap((n) => [
      [`and${n}`, gate(n, and)],
      [`or${n}`, gate(n, or)],
      [`nand${n}`, gate(n, (v) => not(and(v)))],
      [`nor${n}`, gate(n, (v) => not(or(v)))],
      [`xor${n}`, gate(n, xor)],
      [`xnor${n}`, gate(n, (v) => not(xor(v)))],
    ]),
  ),
  mux2: {
    inputs: ["D0", "D1", "S"],
    outputs: ["Y"],
    create: () => (now) => [tryAll(now, ([d0, d1, s]) => (s ? d1! : d0!))],
  },
  mux3: multiplexer(3),
  mux4: multiplexer(4),
  sr_latch: srLatch(["S", "R"], 0, ([s, r]) => [s!, r!]),
  sr_latch_en: srLatch(["S", "EN", "R"], 0, ([s, en, r]) => [and([s!, en!]), and([r!, en!])]),
  sr_latch_n: srLatch(["S_N", "R_N"], 1, ([s, r]) => [not(s!), not(r!)]),
  d_latch: latch(["D", "EN"]),
  d_latch_set: latch(["D", "EN", "SET"]),
  d_latch_clr: latch(["D", "EN", "CLR"]),
  d_latch_set_clr: latch(["D", "EN", "SET", "CLR"]),
  ...Object.fromEntries([
    ...withSetClear("dff", ["D", "CLK"], (_q, [d]) => d!),
    ...withSetClear("jkff", ["J", "K", "CLK"], (q, [j, k]) => tryAll([q, j!, k!], ([q0, j0, k0]) => ((q0 ? !k0 : j0) ? 1 : 0))),
    ...withSetClear("tff", ["T", "CLK"], (q, [t]) => xor([q, t!])),
  ]),
  ...Object.fromEntries(
    [["", []], ["_aclr", ["CLR"]], ["_sclr", ["S_CLR"]]].map(([suffix, extra]) => [`dff_en${suffix}`, flipFlop(["D", "CLK", "EN", ...extra!], (q, [d, , en]) => enabled(q, d!, en!))]),
  ),
};

const GATE_RULES: Record<(typeof SIZED_GATES)[number], (inputs: readonly Input[]) => Input> = {
  and, nand: (v) => not(and(v)), or, nor: (v) => not(or(v)), xor, xnor: (v) => not(xor(v)),
};
/** Kinds whose number of pins is a setting. */
const SIZED: Readonly<Record<string, (size: number) => Behavior>> = {
  mux_n: multiplexer,
  ...Object.fromEntries(SIZED_GATES.map((g) => [`${g}_n`, (size: number): Behavior => ({ ...gate(0, GATE_RULES[g]), inputs: gateInputs(size) })])),
  ...Object.fromEntries(REGISTERS.map(([suffix, extra]) => [`register${suffix}`, (size: number) => register(size, extra)])),
};

/** What a gate, MUX or storage part does. Other kinds have no behavior here. */
export function behaviorOf(kind: string, params: Readonly<Record<string, ParamValue>> = {}): Behavior | undefined {
  const behavior = Object.hasOwn(SIZED, kind) ? SIZED[kind]!(sizeOf(kind, params)!) : Object.hasOwn(BEHAVIORS, kind) ? BEHAVIORS[kind] : undefined;
  const inverted = behavior && invertedPins(behavior.inputs, params);
  return inverted?.length ? invert(behavior!, inverted) : behavior;
}

/** The same part with an inverter inside some of its inputs. */
function invert(behavior: Behavior, pins: readonly string[]): Behavior {
  const flip = behavior.inputs.map((name) => pins.includes(name));
  const read = (values: readonly Input[]) => values.map((v, i) => (flip[i] ? not(v) : v));
  return {
    ...behavior,
    create: (timing) => {
      const evaluate = behavior.create(timing);
      return (now, before, m) => evaluate(read(now), read(before), m);
    },
  };
}

/** Every other built-in kind, with its pins. The simulator handles these itself. */
export const SPECIAL_PINS: Readonly<Record<string, readonly string[]>> = {
  vdd: ["Y"],
  gnd: ["Y"],
  toggle: ["Y"],
  pulse: ["Y"],
  nmos: ["G", "D", "S"],
  pmos: ["G", "D", "S"],
  lamp: ["A"],
  wave_probe: ["A"],
  pin_in: ["P"],
  pin_out: ["P"],
  pin_inout: ["P"],
};

export function pinsOfKind(kind: string, params: Readonly<Record<string, ParamValue>> = {}): readonly string[] | undefined {
  const behavior = behaviorOf(kind, params);
  if (behavior) return [...behavior.inputs, ...behavior.outputs];
  // The highest bit comes first, as in a written number.
  if (kind === "bus_decoder" || kind === "bus_probe") {
    const bits = sizeOf(kind, params)!;
    return Array.from({ length: bits }, (_, i) => `D${bits - 1 - i}`);
  }
  return Object.hasOwn(SPECIAL_PINS, kind) ? SPECIAL_PINS[kind] : undefined;
}
