/** Checks what the waveform viewer gets to draw. */
import { describe, expect, test } from "vitest";
import { busPieces, Trace, type Value } from "../src/index.ts";

describe("drawing a recording", () => {
  const record = (...changes: [number, Value][]) => {
    const trace = new Trace(1000);
    for (const [t, v] of changes) trace.record(t, v);
    return trace;
  };

  test("gives the values in a window, cut to its edges", () => {
    const trace = record([0, 0], [10, 1], [20, 0]);
    expect(trace.pieces(5, 25, 1)).toEqual([{ from: 5, to: 10, value: 0 }, { from: 10, to: 20, value: 1 }, { from: 20, to: 25, value: 0 }]);
    expect(trace.pieces(12, 15, 1)).toEqual([{ from: 12, to: 15, value: 1 }]);
    expect(record([10, 1]).pieces(0, 5, 1)).toEqual([]);
    expect(record().pieces(0, 5, 1)).toEqual([]);
  });

  test("a change too short to see still shows", () => {
    expect(record([0, 0], [10, 1], [11, 0]).pieces(0, 100, 5)).toEqual([{ from: 0, to: 10, value: 0 }, { from: 10, to: 15, value: "busy" }, { from: 15, to: 100, value: 0 }]);
  });

  test("a bus has a new value when any of its wires changes", () => {
    const [high, low] = [record([0, 0], [20, 1]), record([5, 1], [10, 0], [20, 1], [40, 0], [41, 1])];
    // It starts where both wires have a value.
    expect(busPieces([high, low], 0, 60, 2)).toEqual([
      { from: 5, to: 10, value: [0, 1] }, { from: 10, to: 20, value: [0, 0] }, { from: 20, to: 40, value: [1, 1] }, { from: 40, to: 42, value: "busy" }, { from: 42, to: 60, value: [1, 1] },
    ]);
    expect(busPieces([high, record()], 0, 60, 2)).toEqual([]);
  });

  test("a fast clock becomes one block, and the pieces never leave a hole", () => {
    const clock = record(...Array.from({ length: 900 }, (_, i): [number, Value] => [i, i % 2 === 0 ? 0 : 1]));
    expect(clock.pieces(0, 899, 10)).toHaveLength(1);
    const mixed = record([0, "X"], [3, 0], [4, 1], [4.5, 0], [30, "Z"], [31, 1], [80, 0]);
    for (const step of [0.1, 1, 2, 7, 40]) {
      const pieces = mixed.pieces(1, 90, step);
      expect([pieces[0]!.from, pieces.at(-1)!.to]).toEqual([1, 90]);
      pieces.slice(1).forEach((p, i) => expect(p.from).toBe(pieces[i]!.to));
    }
  });
});
