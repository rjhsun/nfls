/**
 * Setup and hold time. A storage part needs its inputs to be still for a while before the moment
 * it stores them (setup) and after it (hold). If they aren't, its output is undecided, which shows
 * as X. After a random time it settles to 0 or 1, and nobody can say which.
 *
 * None of this happens in an ideal part, which is the default.
 */
import type { ParamDef, ParamValue } from "../model/types.ts";
import type { Input } from "./logic.ts";

/** All in ns. */
export interface Timing {
  setup: number;
  hold: number;
  /** How long an output stays undecided on average. */
  settle: number;
}

const time = (name: keyof Timing, start: number, min: number): ParamDef => ({ name, type: "integer", default: start, min, max: 1_000_000, unit: "ns", unless: "ideal" });
/**
 * The settings of every part with setup and hold times. The hold time starts at the delay of one
 * part, which is the longest that a plain shift register works with.
 */
export const TIMING: ParamDef[] = [{ name: "ideal", type: "switch", default: 1, min: 0, max: 1 }, time("setup", 5, 0), time("hold", 1, 0), time("settle", 20, 1)];

export const IDEAL: Timing = { setup: 0, hold: 0, settle: 1 };

export function timingOf(params: Readonly<Record<string, ParamValue>>): Timing {
  if (params.ideal !== 0) return IDEAL;
  const read = (name: keyof Timing) => (typeof params[name] === "number" ? params[name] : (TIMING.find((d) => d.name === name)!.default as number));
  return { setup: read("setup"), hold: read("hold"), settle: read("settle") };
}

export interface Violation {
  rule: "setup" | "hold";
  /** Which inputs changed too close to the moment of storing. */
  inputs: number[];
  /** How many ns before or after that moment. */
  distance: number;
  limit: number;
}

/** What a storage part can ask of the simulator while it is evaluated. */
export interface Moment {
  /** In ns. */
  time: number;
  /** A number from 0 up to 1. */
  random(): number;
  /** Has the part evaluated again at a later moment, even if no input changes. */
  wakeAt(time: number): void;
  violated(violation: Violation): void;
  /** Every output has settled again. */
  settled(): void;
}

/** Keeps track of stored bits that are undecided. */
export class Undecided {
  private readonly until = new Map<number, number>();
  private readonly settle: number;

  constructor(settle: number) {
    this.settle = settle;
  }

  has(bit: number): boolean {
    return this.until.has(bit);
  }

  /** Makes a bit undecided. Long times are less likely than short ones, as in a real flip-flop. */
  start(bit: number, m: Moment): void {
    const wait = Math.min(-Math.log(1 - m.random()) * this.settle, 20 * this.settle);
    const end = m.time + Math.max(1, Math.round(wait));
    this.until.set(bit, end);
    m.wakeAt(end);
  }

  /** Something else decided the bit. */
  stop(bit: number, m: Moment): void {
    if (this.until.delete(bit) && this.until.size === 0) m.settled();
  }

  /** Decides the bits whose time is over. */
  finish(m: Moment, decide: (bit: number, value: Input) => void): void {
    for (const [bit, end] of [...this.until]) {
      if (m.time < end) continue;
      decide(bit, m.random() < 0.5 ? 0 : 1);
      this.stop(bit, m);
    }
  }
}
