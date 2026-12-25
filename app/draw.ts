/** Turns symbols and schematics into SVG text. */
import {
  connect, instanceBounds, isPort, isProbe, lampColor, MISSING_BOX, place, placedPins, pointKey, splitRef, symbolBounds, symbolOf,
  type Component, type Find, type Instance, type Point, type SchematicView, type Selection, type Shape, type SymbolSelection, type SymbolView,
} from "../src/index.ts";

/** Pixels per grid unit when the zoom is 1. */
export const GRID = 10;

/** Names come from files that may have been made by someone else, so all text goes through here. */
export const escape = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const n = (v: number) => Math.round(v * GRID * 100) / 100;
const pathOf = (points: readonly Point[]) => `M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join("L")}`;

/** Where an arc starts and ends. */
const arcEnds = (s: Extract<Shape, { type: "arc" }>): [Point, Point] => {
  const at = (deg: number): Point => [s.x + s.r * Math.cos((deg * Math.PI) / 180), s.y + s.r * Math.sin((deg * Math.PI) / 180)];
  return [at(s.start), at(s.end)];
};
/** The rest of a path from one end of an arc to the other. */
const arcTo = (s: Extract<Shape, { type: "arc" }>, [x, y]: Point, back = false): string => {
  const sweep = (((s.end - s.start) % 360) + 360) % 360;
  return `A${n(s.r)} ${n(s.r)} 0 ${sweep > 180 ? 1 : 0} ${back ? 0 : 1} ${n(x)} ${n(y)}`;
};

const meets = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.02;

/** The areas that lines and arcs enclose, as paths. A line that is closed by itself makes one, and so do pieces that meet end to end. */
export function enclosed(shapes: readonly Shape[]): string[] {
  const closed: string[] = [];
  let pieces: { ends: [Point, Point]; path: (back: boolean) => string }[] = [];
  for (const s of shapes) {
    if (s.type === "arc") {
      const ends = arcEnds(s);
      pieces.push({ ends, path: (back) => arcTo(s, ends[back ? 0 : 1], back) });
    } else if (s.type === "line") {
      const ends: [Point, Point] = [s.points[0]!, s.points.at(-1)!];
      if (meets(...ends)) closed.push(pathOf(s.points));
      else pieces.push({ ends, path: (back) => pathOf(back ? s.points.toReversed() : s.points).replace("M", "L") });
    }
  }
  // Pins and other pieces with a free end don't enclose anything.
  for (let before = Infinity; pieces.length < before; ) {
    before = pieces.length;
    pieces = pieces.filter((p) => p.ends.every((end) => pieces.some((q) => q !== p && q.ends.some((e) => meets(e, end)))));
  }
  while (pieces.length > 0) {
    const [first] = pieces.splice(0, 1);
    const [start, second] = first!.ends;
    let end = second;
    let path = pathOf([start]) + first!.path(false);
    while (!meets(end, start)) {
      const i = pieces.findIndex((p) => p.ends.some((e) => meets(e, end)));
      if (i < 0) break;
      const [next] = pieces.splice(i, 1);
      const back = !meets(next!.ends[0], end);
      path += next!.path(back);
      end = next!.ends[back ? 0 : 1];
    }
    if (meets(end, start)) closed.push(path);
  }
  return closed;
}

const fills = new WeakMap<readonly Shape[], string>();
/** Hides the grid and the wires behind a symbol. It goes below the symbol's own lines. */
function drawFill(shapes: readonly Shape[]): string {
  if (!fills.has(shapes)) fills.set(shapes, enclosed(shapes).map((d) => `<path class="fill" d="${d}"/>`).join(""));
  return fills.get(shapes)!;
}

function drawShape(s: Exclude<Shape, { type: "text" }>, style: string): string {
  switch (s.type) {
    case "line":
      return `<path class="line" d="${pathOf(s.points)}"${style}/>`;
    case "rect":
      return `<rect class="body${s.corner ? " screen" : ""}" x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}"${s.corner ? ` rx="${n(s.corner)}"` : ""}${style}/>`;
    case "circle":
      return `<circle class="body" cx="${n(s.x)}" cy="${n(s.y)}" r="${n(s.r)}"${style}/>`;
    case "arc": {
      const [a, b] = arcEnds(s);
      return `<path class="line" d="${pathOf([a])}${arcTo(s, b)}"${style}/>`;
    }
  }
}

type Placement = Pick<Instance, "x" | "y" | "rot" | "mirror">;
const transformOf = (at: Placement) => `translate(${n(at.x)} ${n(at.y)}) rotate(${at.rot}) scale(${at.mirror ? -1 : 1} 1)`;

/** Text stays upright when its part is turned, so it is placed separately. */
function drawText(s: Extract<Shape, { type: "text" }>, at: Placement): string {
  const sideways = at.rot === 90 || at.rot === 270;
  // Text next to an edge moves inwards a little, because it is centered when its part is on its side.
  const inwards = !sideways ? 0 : s.align === "right" ? -0.5 : (s.align ?? "left") === "left" ? 0.5 : 0;
  const [x, y] = place(at, [s.x + inwards, s.y]);
  const size = (s.size ?? 1) * GRID;
  const flipped = (at.rot === 180) !== at.mirror;
  let anchor = { left: "start", center: "middle", right: "end" }[s.align ?? "left"];
  if (sideways) anchor = "middle";
  else if (flipped && anchor !== "middle") anchor = anchor === "start" ? "end" : "start";
  return `<text x="${n(x)}" y="${n(y) + size * 0.35}" font-size="${size}" text-anchor="${anchor}">${escape(s.text)}</text>`;
}

/** `color` is the color of a probe's lines. A lamp has the color of its light in `params`. */
function drawSymbol(component: Component, at: Placement, color?: string, params?: Instance["params"]): string {
  if (component.builtin?.kind === "lamp") {
    const { shapes } = component.symbol;
    const glow = shapes.map((s) => (s.type === "circle" ? `<circle class="glow" cx="${n(s.x)}" cy="${n(s.y)}" r="${n(s.r) + 5}"/>` : "")).join("");
    const bulb = glow + shapes.map((s) => (s.type === "text" ? "" : drawShape(s, ""))).join("");
    return `<g class="lamp" style="--lamp:${lampColor(params?.color)}" transform="${transformOf(at)}">${bulb}</g>`;
  }
  const style = color ? ` style="stroke:${escape(color)}"` : "";
  const { shapes } = component.symbol;
  const lines = shapes.map((s) => (s.type === "text" ? "" : drawShape(s, style))).join("");
  const texts = shapes.map((s) => (s.type === "text" ? drawText(s, at) : "")).join("");
  return `<g transform="${transformOf(at)}">${drawFill(shapes)}${lines}</g>${texts}`;
}

/** A symbol as the symbol view shows it, with its pins. */
export function drawSymbolView({ shapes, pins }: SymbolView, sel: SymbolSelection): string {
  const origin: Placement = { x: 0, y: 0, rot: 0, mirror: false };
  const group = (i: number, html: string) => `<g data-shape="${i}"${sel.shapes.has(i) ? ' class="sel"' : ""}>${html}</g>`;
  const lines = shapes.map((s, i) => (s.type === "text" ? "" : group(i, drawShape(s, ""))));
  const texts = shapes.map((s, i) => (s.type === "text" ? group(i, drawText(s, origin)) : ""));
  const named = new Set(shapes.map((s) => (s.type === "text" ? s.text : "")));
  const marks = pins.map((p) => {
    // A pin whose name isn't written in the symbol would otherwise be impossible to tell from the others.
    const name = named.has(p.name) ? "" : `<text class="pinname" x="${n(p.x)}" y="${n(p.y) - 4}">${escape(p.name)}</text>`;
    return `<g data-symbol-pin="${escape(p.name)}"${sel.pins.has(p.name) ? ' class="sel"' : ""}><rect class="spin" x="${n(p.x) - 2.2}" y="${n(p.y) - 2.2}" width="4.4" height="4.4"/>${name}</g>`;
  });
  return [drawFill(shapes), ...lines, ...texts, ...marks].join("");
}

/** A small picture for the parts list. */
export function thumbnail(component: Component, width: number, height: number): string {
  const [x1, y1, x2, y2] = symbolBounds(component.symbol);
  const top = component.symbol.shapes.some((s) => s.type === "text" && s.y < y1) ? 1.4 : 0.4;
  // A small part gets space around it, so that it doesn't look larger than the others.
  const [w, h] = [Math.max(n(x2 - x1 + 0.8), width / 0.8), Math.max(n(y2 - y1 + top + 0.4), height / 0.8)];
  const box = [(n(x1 + x2) - w) / 2, (n(y1 - top + y2 + 0.4) - h) / 2, w, h];
  return `<svg class="thumb" width="${width}" height="${height}" viewBox="${box.join(" ")}" aria-hidden="true">${drawSymbol(component, { x: 0, y: 0, rot: 0, mirror: false })}</svg>`;
}

/** Where parts show their value. */
const VALUE_AT: Record<string, Point> = {
  "builtin/toggle": [-1, 0], "builtin/pin_in": [-2.1, 0], "builtin/pin_out": [1.8, 0], "builtin/pin_inout": [2, 0],
  "builtin/bus_decoder": [0, -3.2],
};

function drawInstance(inst: Instance, find: Find, shownColor: (color: string) => string): string {
  const found = find(inst.of);
  const component = found && { ...found, symbol: symbolOf(inst, find)! };
  const [x1, y1, x2] = instanceBounds(inst, find);
  if (!component) {
    const [a, b, c, d] = MISSING_BOX;
    const name = splitRef(inst.of)?.[1] ?? inst.of;
    return `<rect class="missing" x="${n(inst.x + a)}" y="${n(inst.y + b)}" width="${n(c - a)}" height="${n(d - b)}"/><text class="nm" x="${n(inst.x)}" y="${n(inst.y) + 4}">?</text><text class="nm" x="${n(inst.x)}" y="${n(inst.y + d + 1.2)}">${escape(name)}</text>`;
  }
  const isPower = inst.of === "builtin/vdd" || inst.of === "builtin/gnd";
  const label = isPower ? "" : isPort(inst.of) ? String(inst.params.name ?? "") : inst.id;
  // A user's symbol usually has its own name above the box, so the part's name goes higher.
  const lift = component.symbol.shapes.some((s) => s.type === "text" && s.y < symbolBounds(component.symbol)[1]) && inst.rot === 0 ? 1.8 : 0.6;
  const color = isProbe(inst.of) && typeof inst.params.color === "string" ? shownColor(inst.params.color) : undefined;
  // The value of an input or output pin only shows while the simulation runs.
  const spot = VALUE_AT[inst.of];
  const isBus = inst.of === "builtin/bus_decoder" || inst.of === "builtin/bus_probe";
  const center = isBus ? (component.symbol.pins[0]!.x + component.symbol.pins.at(-1)!.x) / 2 : 0;
  const [vx, vy] = place(inst, spot ? [spot[0] + center, spot[1]] : [0, 0]);
  // The number in a bus decoder turns with it, so that a long one always fits.
  const [ex, ey] = place({ ...inst, x: 0, y: 0 }, [1, 0]);
  const turn = isBus && ex === 0 ? 90 * Math.sign(ey) : 0;
  const at = (x: number, y: number, drop: number) => (turn ? `transform="translate(${n(x)} ${n(y)}) rotate(${turn})" y="${drop}"` : `x="${n(x)}" y="${n(y) + drop}"`);
  let value = spot
    ? `<text class="val" ${at(vx, vy, isPort(inst.of) ? 3.6 : 4.5)}>${inst.of !== "builtin/toggle" ? "" : inst.params.initial === 1 ? 1 : 0}</text>`
    : "";
  if (isBus) {
    // Without this, 10 could be two, ten or sixteen.
    const radix = String(inst.params.radix ?? "Hexadecimal");
    const [tx, ty] = place(inst, [center, -4.57]);
    value += `<text class="radix" ${at(tx, ty, 2.5)}>${{ Hexadecimal: "HEX", Decimal: "DEC", "Signed decimal": "SIGNED", Binary: "BIN" }[radix] ?? ""}</text>`;
  }
  if (inst.of === "builtin/nmos" || inst.of === "builtin/pmos") {
    // Wires leave a transistor above and below, so its name goes on the side away from the gate.
    const [x, y] = place(inst, [0.7, 0]);
    const anchor = x > inst.x ? "start" : x < inst.x ? "end" : "middle";
    return `${drawSymbol(component, inst)}<text class="nm" style="text-anchor:${anchor}" x="${n(x)}" y="${n(y + (y - inst.y) * 0.8) + 3.6}">${escape(label)}</text>`;
  }
  const middle = (x1 + x2) / 2;
  // The name moves aside for a wire that arrives from above.
  const beside = component.symbol.pins.some((p) => {
    const [x, y] = place(inst, [p.x, p.y]);
    return y === y1 && Math.abs(x - middle) < 1.5;
  });
  return `${drawSymbol(component, inst, color, inst.params)}${value}${label ? `<text class="nm"${beside ? ' style="text-anchor:start"' : ""} x="${n(middle) + (beside ? 5 : 0)}" y="${n(y1 - lift) + (beside ? 7 : 0)}">${escape(label)}</text>` : ""}`;
}

/** `shownColor` turns the color picked for a probe into the one to draw it with. */
export function drawSchematic(s: SchematicView, sel: Selection, find: Find, shownColor: (color: string) => string): string {
  const connectivity = connect({ format: 1, name: "", symbol: { shapes: [], pins: [] }, schematic: s }, find);
  const wires = s.wires.map((w, i) => `<path data-wire class="wire${sel.wires.has(i) ? " sel" : ""}" d="${pathOf(w.points)}"/>`).join("");
  const dots = connectivity.junctions.map(([x, y]) => `<circle data-dot class="dot" cx="${n(x)}" cy="${n(y)}" r="2.6"/>`).join("");
  const parts = s.instances.map((i) => `<g data-part-id="${escape(i.id)}" class="part">${drawInstance(i, find, shownColor)}</g>`).join("");

  const placed = placedPins(s.instances, find);
  const used = new Map<string, number>();
  for (const p of [...placed.map((q) => q.at), ...s.wires.flatMap((w) => [w.points[0]!, w.points.at(-1)!])]) {
    used.set(pointKey(p), (used.get(pointKey(p)) ?? 0) + 1);
  }
  // A hollow pin has nothing connected to it yet.
  const pins = placed.map(({ at }) => {
    const open = used.get(pointKey(at)) === 1;
    const r = open ? 1.8 : 1.5;
    return `<rect data-pin class="pin${open ? " open" : ""}" x="${n(at[0]) - r}" y="${n(at[1]) - r}" width="${2 * r}" height="${2 * r}"/>`;
  });
  const loose = new Set(connectivity.problems.map((p) => p.where));
  const labels = s.labels.map((l, i) => {
    const run = labelRun(l, s.wires);
    const bad = loose.has(`: label "${l.net}"`) ? " loose" : "";
    const box = sel.labels.has(i) ? labelBox(l, s.wires) : undefined;
    const outline = box ? `<rect class="selbox" x="${n(box[0])}" y="${n(box[1])}" width="${n(box[2] - box[0])}" height="${n(box[3] - box[1])}"/>` : "";
    const [x, y] = [n(l.x), n(l.y)];
    const where = run === "right" ? `x="${x + 2}" y="${y - 3}"` : `transform="translate(${x - 2} ${run === "up" ? y - 2 : y + 2}) rotate(-90)"${run === "down" ? ' style="text-anchor:end"' : ""}`;
    return `<text class="net${bad}" ${where}>${escape(l.net)}</text>${outline}`;
  });
  const boxes = s.instances.filter((i) => sel.parts.has(i.id)).map((i) => {
    const [x1, y1, x2, y2] = instanceBounds(i, find);
    return `<rect class="selbox" x="${n(x1) - 3}" y="${n(y1) - 3}" width="${n(x2 - x1) + 6}" height="${n(y2 - y1) + 6}"/>`;
  });
  return wires + parts + dots + pins.join("") + labels.join("") + boxes.join("");
}

type Label = { net: string; x: number; y: number };

/**
 * Which way a net label's text goes from its point. On a vertical wire it is turned to read from
 * bottom to top, and stays beside the wire. Everywhere else it is level.
 */
export function labelRun({ x, y }: Label, wires: readonly { points: readonly Point[] }[]): "right" | "up" | "down" {
  let run: "right" | "up" | "down" = "right";
  for (const { points } of wires) {
    for (let i = 1; i < points.length; i++) {
      const [[ax, ay], [bx, by]] = [points[i - 1]!, points[i]!];
      const [top, bottom] = [Math.min(ay, by), Math.max(ay, by)];
      if (ay === by && y === ay && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)) return "right";
      if (ax !== bx || x !== ax || y < top || y > bottom) continue;
      if (y > top) run = "up";
      else if (run === "right") run = "down";
    }
  }
  return run;
}

/** The area a net label's text covers. */
export function labelBox(l: Label, wires: readonly { points: readonly Point[] }[]): [number, number, number, number] {
  const length = 0.4 + Math.max(1, l.net.length * 0.6);
  const run = labelRun(l, wires);
  if (run === "right") return [l.x, l.y - 1.3, l.x + length, l.y];
  return run === "up" ? [l.x - 1.1, l.y - length, l.x, l.y] : [l.x - 1.1, l.y, l.x, l.y + length];
}

export const drawWire = (points: readonly Point[]): string => (points.length > 1 ? `<path class="wire wip" d="${pathOf(points)}"/>` : "");
