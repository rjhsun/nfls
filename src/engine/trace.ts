import type { Value } from "./logic.ts";

/** A stretch of time in which a wire or a bus kept one value, or changed too often to draw. */
export interface TracePiece<V = Value> {
  from: number;
  to: number;
  value: V | "busy";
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

  /** What to draw between two moments. See `busPieces`. */
  pieces(from: number, to: number, step: number): TracePiece[] {
    return busPieces([this], from, to, step).map((p) => ({ ...p, value: p.value === "busy" ? "busy" : p.value[0]! }));
  }
}

/**
 * What to draw for several wires between two moments, when anything shorter than `step` is too small to see.
 * The work depends on how many steps fit, not on how often the wires changed.
 */
export function busPieces(traces: readonly Trace[], from: number, to: number, step: number): TracePiece<Value[]>[] {
  const out: TracePiece<Value[]>[] = [];
  // It starts where every wire has a value.
  let t = Math.max(from, ...traces.map((trace) => trace.times[0] ?? to));
  const at = traces.map((trace) => trace.indexAt(t));
  const next = (i: number) => traces[i]!.times[at[i]! + 1] ?? Infinity;
  while (t < to) {
    let end = to;
    traces.forEach((trace, i) => {
      if (next(i) <= t) at[i] = trace.indexAt(t);
      end = Math.min(end, next(i));
    });
    if (end - t >= step || end === to) {
      out.push({ from: t, to: end, value: traces.map((trace, i) => trace.values[at[i]!]!) });
      t = end;
      continue;
    }
    end = Math.min(to, t + step);
    const last = out.at(-1);
    if (last?.value === "busy") last.to = end;
    else out.push({ from: t, to: end, value: "busy" });
    t = end;
  }
  return out;
}
