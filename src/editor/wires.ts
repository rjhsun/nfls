/** Drawing and reshaping wires. Everything here works on plain points and knows nothing about parts. */
import { onPath, onSegment, pointKey, samePoint, simplify } from "../model/geometry.ts";
import type { Point, Wire } from "../model/types.ts";

/** A rectangle: left, top, right, bottom. */
export type Box = [x1: number, y1: number, x2: number, y2: number];

/**
 * Rewrites wires in a standard form without changing what is connected: every wire runs from one
 * pin, junction or loose end to the next, and nothing overlaps. Editing relies on this, because it
 * means that wires only touch other things at their ends.
 */
export function tidyWires(wires: readonly Wire[], pins: readonly Point[]): Wire[] {
  const paths = wires.map((w) => simplify(w.points)).filter((p) => p.length > 1);
  const pinKeys = new Set(pins.map(pointKey));

  // Every place where touching means connecting, by row and by column.
  const contacts = new Map<string, Point>();
  for (const p of [...paths.flat(), ...pins]) contacts.set(pointKey(p), p);
  const rows = new Map<number, number[]>();
  const columns = new Map<number, number[]>();
  const file = (index: Map<number, number[]>, at: number, v: number) => (index.get(at)?.push(v) ?? index.set(at, [v]));
  for (const [x, y] of contacts.values()) {
    file(rows, y, x);
    file(columns, x, y);
  }
  for (const list of [...rows.values(), ...columns.values()]) list.sort((a, b) => a - b);

  // Cut every wire at every contact. Pieces that lie on top of each other become one.
  const neighbors = new Map<string, Map<string, Point>>();
  const link = (a: Point, b: Point) => {
    const k = pointKey(a);
    if (!neighbors.has(k)) neighbors.set(k, new Map());
    neighbors.get(k)!.set(pointKey(b), b);
  };
  const cut = (a: Point, b: Point) => {
    const horizontal = a[1] === b[1];
    const axis = horizontal ? 0 : 1;
    const [low, high] = [Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])];
    const stops = (horizontal ? rows.get(a[1]) : columns.get(a[0]))!.filter((v) => v >= low && v <= high);
    if (a[axis] > b[axis]) stops.reverse();
    for (let i = 1; i < stops.length; i++) {
      const [p, q] = [stops[i - 1]!, stops[i]!].map((v): Point => (horizontal ? [v, a[1]] : [a[0], v])) as [Point, Point];
      link(p, q);
      link(q, p);
    }
  };
  for (const path of paths) for (let i = 1; i < path.length; i++) cut(path[i - 1]!, path[i]!);

  // Join the pieces again wherever exactly two meet and there is no pin.
  const isStop = (k: string) => neighbors.get(k)!.size !== 2 || pinKeys.has(k);
  const result: Wire[] = [];
  const take = (from: string, to: string) => {
    neighbors.get(from)!.delete(to);
    neighbors.get(to)!.delete(from);
  };
  const stops = new Set([...neighbors.keys()].filter(isStop));
  const walk = (start: string) => {
    for (;;) {
      const next = neighbors.get(start)!.values().next().value;
      if (!next) return;
      const points = [contacts.get(start)!, next];
      let at = pointKey(next);
      take(start, at);
      while (!stops.has(at)) {
        const onward = neighbors.get(at)!.values().next().value;
        if (!onward) break;
        points.push(onward);
        take(at, pointKey(onward));
        at = pointKey(onward);
      }
      result.push({ points: simplify(points) });
    }
  };
  for (const k of stops) walk(k);
  // What is left are closed loops without any stop on them.
  for (const k of neighbors.keys()) walk(k);
  return result;
}

/** What a new or changed wire should stay clear of. */
export interface Surroundings {
  wires: readonly Wire[];
  pins: readonly Point[];
  /** Bodies of parts. Running through one is legal but ugly. */
  boxes: readonly Box[];
}

/** How bad a path is. Accidental connections count most, then crossing parts, then corners. */
function cost(path: readonly Point[], around: Surroundings): number {
  const p = simplify(path);
  if (p.length < 2) return 0;
  const [start, end] = [p[0]!, p.at(-1)!];
  const isEnd = (q: Point) => samePoint(q, start) || samePoint(q, end);
  let touches = around.pins.filter((pin) => !isEnd(pin) && onPath(pin, p)).length;
  for (const { points } of around.wires) {
    touches += points.filter((q) => !isEnd(q) && onPath(q, p)).length;
    touches += p.filter((q) => !isEnd(q) && onPath(q, points)).length;
  }
  let through = 0;
  let length = 0;
  for (let i = 1; i < p.length; i++) {
    const [[ax, ay], [bx, by]] = [p[i - 1]!, p[i]!];
    length += Math.abs(ax - bx) + Math.abs(ay - by);
    for (const [x1, y1, x2, y2] of around.boxes) {
      if (Math.max(ax, bx) > x1 && Math.min(ax, bx) < x2 && Math.max(ay, by) > y1 && Math.min(ay, by) < y2) through++;
    }
  }
  return touches * 1000 + through * 100 + p.length * 4 + length * 0.1;
}

/** The best of several paths. Earlier ones win ties. */
function pick(paths: Point[][], around: Surroundings): Point[] {
  let best = paths[0]!;
  let lowest = Infinity;
  for (const path of paths) {
    const c = cost(path, around);
    if (c < lowest) [best, lowest] = [path, c];
  }
  return simplify(best);
}

/** The numbers strictly between a and b, from the middle outwards. */
function between(a: number, b: number): number[] {
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  const middle = (low + high) / 2;
  const all = Array.from({ length: Math.max(0, high - low - 1) }, (_, i) => low + 1 + i);
  return all.sort((p, q) => Math.abs(p - middle) - Math.abs(q - middle)).slice(0, 40);
}

/** Ways around whatever is on the straight line between two points, closest first. */
function detours(from: Point, to: Point): Point[][] {
  const horizontal = from[1] === to[1];
  return [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((by) =>
    horizontal ? [from, [from[0], from[1] + by], [to[0], to[1] + by], to] : [from, [from[0] + by, from[1]], [to[0] + by, to[1]], to],
  );
}

export type Direction = "horizontal" | "vertical";

/** Leaves out everything already connected to these points, since touching that again does no harm. */
function withoutOwn(around: Surroundings, from: readonly Point[]): Surroundings {
  const reached = new Set(from.map(pointKey));
  const own = new Set<Wire>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of around.wires) {
      if (own.has(w)) continue;
      const ends = [w.points[0]!, w.points.at(-1)!];
      if (!ends.some((p) => reached.has(pointKey(p))) && !from.some((p) => onPath(p, w.points))) continue;
      own.add(w);
      ends.forEach((p) => reached.add(pointKey(p)));
      grew = true;
    }
  }
  return { ...around, wires: around.wires.filter((w) => !own.has(w)), pins: around.pins.filter((p) => !reached.has(pointKey(p))) };
}

/** Ways around the parts at both ends, such as from an output to an input of the same part. */
function loops([ax, ay]: Point, [bx, by]: Point, boxes: readonly Box[]): Point[][] {
  const near = boxes.filter(([x1, y1, x2, y2]) => [[ax, ay], [bx, by]].some(([x, y]) => x! >= x1 - 2 && x! <= x2 + 2 && y! >= y1 - 2 && y! <= y2 + 2));
  const meets = ([ax, ay]: Point, [bx, by]: Point) =>
    near.some(([x1, y1, x2, y2]) => Math.max(ax, bx) >= x1 && Math.min(ax, bx) <= x2 && Math.max(ay, by) >= y1 && Math.min(ay, by) <= y2);
  const ways: Point[][] = [];
  for (const [x1, y1, x2, y2] of near) {
    for (const far of [1, 2]) {
      for (const [da, db] of [[1, -1], [-1, 1], [1, 1], [-1, -1]] as const) {
        // The name of a part is above it, so a wire there stays farther away.
        for (const y of [Math.ceil(y2) + far, Math.floor(y1) - far - 1]) ways.push([[ax + da, ay], [ax + da, y], [bx + db, y], [bx + db, by]]);
        for (const x of [Math.ceil(x2) + far, Math.floor(x1) - far]) ways.push([[ax, ay + da], [x, ay + da], [x, by + db], [bx, by + db]]);
      }
    }
  }
  return ways.filter((way) => !way.some((p, i) => meets(p, way[i - 1] ?? p))).map((way) => [[ax, ay], ...way, [bx, by]]);
}

/** Finds a path between two points. The directions say how it should leave and arrive, if that matters. */
export function routeWire(from: Point, to: Point, surroundings: Surroundings, leave?: Direction, arrive?: Direction): Point[] {
  const around = withoutOwn(surroundings, [from, to]);
  const [[ax, ay], [bx, by]] = [from, to];
  const best = (paths: Point[][]) => {
    const path = pick(paths, around);
    return cost(path, around) < 100 ? path : pick([path, ...loops(from, to, around.boxes)], around);
  };
  if (ax === bx || ay === by) return best([[from, to], ...detours(from, to)]);
  const across: Point[] = [from, [bx, ay], to];
  const down: Point[] = [from, [ax, by], to];
  const stepAcross = between(ax, bx).map((x): Point[] => [from, [x, ay], [x, by], to]);
  const stepDown = between(ay, by).map((y): Point[] => [from, [ax, y], [bx, y], to]);
  const first = leave ?? (Math.abs(bx - ax) >= Math.abs(by - ay) ? "horizontal" : "vertical");
  const straight = first === "horizontal" ? [across, down] : [down, across];
  const steps = first === "horizontal" ? [...stepAcross, ...stepDown] : [...stepDown, ...stepAcross];
  // Between two pins that face each other, a step in the middle looks better than one corner.
  if (leave && leave === arrive) {
    const same = leave === "horizontal" ? stepAcross : stepDown;
    const clear = same.find((p) => cost(p, around) < 100);
    if (clear) return simplify(clear);
  }
  return best([...straight, ...steps]);
}

/** Moves one end of a wire, keeping the rest in place as far as possible. */
export function stretchWire(points: readonly Point[], end: "first" | "last", to: Point, around: Surroundings): Point[] {
  const p = end === "first" ? [...points] : [...points].reverse();
  // Moving the other end may have shrunk the wire to a single point.
  if (p.length === 1) p.push(p[0]!);
  const [start, next] = [p[0]!, p[1]!];
  const horizontal = start[1] === next[1];
  const paths: Point[][] = [];
  // In a wire that doubles back, the second piece can lie along the first.
  if (p.length > 2 && (horizontal ? p[2]![0] === next[0] : p[2]![1] === next[1])) {
    // Slide the first piece sideways, which keeps the shape.
    paths.push([to, horizontal ? [next[0], to[1]] : [to[0], next[1]], ...p.slice(2)]);
  }
  const rest = p.slice(1);
  if (onSegment(next, to, next) && (horizontal ? to[1] === next[1] : to[0] === next[0])) paths.unshift([to, ...rest]);
  if (horizontal) for (const x of between(to[0], next[0])) paths.push([to, [x, to[1]], [x, next[1]], ...rest]);
  else for (const y of between(to[1], next[1])) paths.push([to, [to[0], y], [next[0], y], ...rest]);
  paths.push([to, [next[0], to[1]], ...rest], [to, [to[0], next[1]], ...rest]);
  if (p.length === 2 && (to[0] === next[0] || to[1] === next[1])) paths.push(...detours(to, next));
  let best = pick(paths, around);
  // Keeping the shape would connect it to something else, so this looks for a new way.
  if (cost(best, around) >= 1000) best = pick([best, routeWire(to, p.at(-1)!, around)], around);
  return end === "first" ? best : best.reverse();
}
