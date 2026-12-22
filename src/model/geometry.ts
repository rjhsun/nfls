/** Small geometry helpers for points and wires on the grid. */
import type { Point } from "./types.ts";

export const samePoint = (a: Point, b: Point): boolean => a[0] === b[0] && a[1] === b[1];
export const pointKey = (p: Point): string => `${p[0]},${p[1]}`;

/** True if p is on the straight line from a to b, including its ends. */
export function onSegment(p: Point, a: Point, b: Point): boolean {
  return (
    (a[0] === b[0] && p[0] === a[0] && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1])) ||
    (a[1] === b[1] && p[1] === a[1] && p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]))
  );
}

export const onPath = (p: Point, path: readonly Point[]): boolean => path.some((q, i) => i > 0 && onSegment(p, path[i - 1]!, q));

/** The point of a path closest to p. */
export function nearestOnPath(p: Point, path: readonly Point[]): Point {
  let best: Point = path[0]!;
  let distance = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const clamp = (v: number, k: 0 | 1) => Math.max(Math.min(a[k], b[k]), Math.min(Math.max(a[k], b[k]), v));
    const q: Point = [clamp(p[0], 0), clamp(p[1], 1)];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < distance) [best, distance] = [q, d];
  }
  return best;
}

/** Drops repeated points and points in the middle of a straight run. */
export function simplify(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const [a, b] = [out.at(-2), out.at(-1)];
    if (b && b[0] === p[0] && b[1] === p[1]) continue;
    const straight = a && b && ((a[0] === b[0] && b[0] === p[0]) || (a[1] === b[1] && b[1] === p[1]));
    const onward = straight && Math.sign(b[0] - a[0]) === Math.sign(p[0] - b[0]) && Math.sign(b[1] - a[1]) === Math.sign(p[1] - b[1]);
    if (onward) out.pop();
    out.push(p);
  }
  return out;
}
