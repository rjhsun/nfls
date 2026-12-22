import { expect, test } from "vitest";
import { labelRun } from "../app/draw.ts";
import type { Point } from "../src/index.ts";

const wire = (...points: Point[]) => ({ points });
test.each([
  ["on a level wire", [5, 0], [wire([0, 0], [9, 0])], "right"],
  ["at the bottom of an upright wire", [5, 9], [wire([5, 0], [5, 9])], "up"],
  ["at the top of an upright wire", [5, 0], [wire([5, 0], [5, 9])], "down"],
  ["in the middle of an upright wire", [5, 4], [wire([5, 9], [5, 0])], "up"],
  ["between two upright wires", [5, 4], [wire([5, 4], [5, 9]), wire([5, 4], [5, 0])], "up"],
  ["at a corner", [5, 0], [wire([0, 0], [5, 0], [5, 9])], "right"],
  ["on a pin without a wire", [5, 0], [wire([6, 0], [6, 9])], "right"],
] as const)("a net label %s", (_, [x, y], wires, run) => expect(labelRun({ net: "A", x, y }, wires)).toBe(run));
