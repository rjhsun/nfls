/** Placing symbols on the grid, and making a default symbol for a component. */
import type { Component, Instance, Point, Problem, SymbolPin, SymbolView } from "./types.ts";

/**
 * Moves a point from symbol coordinates to schematic coordinates.
 * Mirroring (left to right) comes first, then clockwise rotation, then the move to x, y.
 */
export function place(at: Pick<Instance, "x" | "y" | "rot" | "mirror">, [px, py]: Point): Point {
  const x = at.mirror ? -px : px;
  switch (at.rot) {
    case 0:
      return [at.x + x, at.y + py];
    case 90:
      return [at.x - py, at.y + x];
    case 180:
      return [at.x - x, at.y - py];
    case 270:
      return [at.x + py, at.y - x];
  }
}

/** The pins that a component's schematic declares, top to bottom, then left to right. */
export function schematicPins(component: Component): Pick<SymbolPin, "name" | "dir">[] {
  const dirs = { "builtin/pin_in": "in", "builtin/pin_out": "out", "builtin/pin_inout": "inout" } as const;
  const pins = new Map<string, Pick<SymbolPin, "name" | "dir">>();
  const instances = [...(component.schematic?.instances ?? [])].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const inst of instances) {
    const dir = dirs[inst.of as keyof typeof dirs];
    const name = String(inst.params.name ?? "").trim();
    if (dir && name && !pins.has(name)) pins.set(name, { name, dir });
  }
  return [...pins.values()];
}

/** A plain box with inputs on the left and outputs on the right. Two-way pins go below the inputs. */
export function generateSymbol(name: string, pins: Pick<SymbolPin, "name" | "dir">[]): SymbolView {
  const left = [...pins.filter((p) => p.dir === "in"), ...pins.filter((p) => p.dir === "inout")];
  const right = pins.filter((p) => p.dir === "out");
  const longest = (list: typeof left) => Math.max(0, ...list.map((p) => p.name.length));
  // At text size 1, a letter is a little over half a grid unit wide.
  const width = Math.max(4, Math.ceil(0.6 * Math.max(longest(left) + longest(right) + 2, name.length)));
  const height = 2 * Math.max(1, left.length, right.length);
  const symbol: SymbolView = {
    shapes: [
      { type: "rect", x: 0, y: 0, w: width, h: height },
      { type: "text", x: width / 2, y: -0.7, text: name, align: "center" },
    ],
    pins: [],
  };
  const add = (pin: Pick<SymbolPin, "name" | "dir">, x: number, edge: number, y: number, align: "left" | "right") => {
    symbol.pins.push({ name: pin.name, dir: pin.dir, x, y });
    symbol.shapes.push({ type: "line", points: [[x, y], [edge, y]] });
    symbol.shapes.push({ type: "text", x: edge + (align === "left" ? 0.3 : -0.3), y, text: pin.name, align });
  };
  left.forEach((p, i) => add(p, -1, 0, 2 * i + 1, "left"));
  right.forEach((p, i) => add(p, width + 1, width, 2 * i + 1, "right"));
  return symbol;
}

/** Compares a component's symbol pins with the pins in its schematic. */
export function checkPins(component: Component): Problem[] {
  if (!component.schematic) return [];
  const problems: Problem[] = [];
  const report = (message: string) => problems.push({ severity: "warning", where: component.name, message });
  const inSchematic = new Map(schematicPins(component).map((p) => [p.name, p]));
  for (const pin of component.symbol.pins) {
    const match = inSchematic.get(pin.name);
    if (!match) report(`the symbol has a pin "${pin.name}" that the schematic doesn't have`);
    else if (match.dir !== pin.dir) report(`pin "${pin.name}" is "${pin.dir}" in the symbol but "${match.dir}" in the schematic`);
    inSchematic.delete(pin.name);
  }
  for (const name of inSchematic.keys()) report(`the schematic has a pin "${name}" that the symbol doesn't have`);
  return problems;
}
