import type { Value } from "./logic.ts";

/** A stretch of time in which a wire kept one value, or changed too often to draw. */
export interface TracePiece {
  from: number;
  to: number;
  value: Value | "busy";
}

/** The history of one wire, stored as the moments when it changed. */
export class Trace {
  readonly times: number[] = [];
  readonly values: Value[] = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = Math.max(2, limit);
  }

  /** Drops the oldest changes when there are too many, to save memory. */
  record(time: number, value: Value): void {
    if (this.values.at(-1) === value) return;
    if (this.times.length >= this.limit) {
      const drop = this.limit >> 1;
      this.times.splice(0, drop);
      this.values.splice(0, drop);
    }
    this.times.push(time);
    this.values.push(value);
  }

  /** The value at a moment, or undefined if that is before the recording starts. */
  at(time: number): Value | undefined {
    return this.values[this.indexAt(time)];
  }

  /** The number of the last change at or before a moment, or -1. */
  indexAt(time: number): number {
    let low = 0;
    let high = this.times.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.times[mid]! <= time) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  }

  /**
   * What to draw between two moments, when anything shorter than `step` is too small to see.
   * The work depends on how many steps fit, not on how often the wire changed.
   */
  pieces(from: number, to: number, step: number): TracePiece[] {
    const { times, values } = this;
    const out: TracePiece[] = [];
    let i = Math.max(0, this.indexAt(from));
    let t = Math.max(from, times[i] ?? to);
    while (t < to) {
      const end = Math.min(to, times[i + 1] ?? to);
      if (end - t >= step || end === to) {
        out.push({ from: t, to: end, value: values[i]! });
        t = end;
        i++;
        continue;
      }
      const next = Math.min(to, t + step);
      const last = out.at(-1);
      if (last?.value === "busy") last.to = next;
      else out.push({ from: t, to: next, value: "busy" });
      t = next;
      i = this.indexAt(next);
    }
    return out;
  }
}
