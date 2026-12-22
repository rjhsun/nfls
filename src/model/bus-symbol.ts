/** The symbol of a bus decoder. */
import type { Shape, SymbolView } from "./types.ts";

/** The screen that shows the number. */
export const busWindow = (left: number, width: number): Shape => ({ type: "rect", x: left + 0.35, y: -4.15, w: width - 0.7, h: 1.9, corner: 0.4 });

/** Pins are one grid unit apart, with the highest bit on the left. D0 stays in place when the width changes, so that its wires stay connected. */
export function busSymbol(bits: number): SymbolView {
  const x = (bit: number) => 1 - bit;
  const order = Array.from({ length: bits }, (_, i) => bits - 1 - i);
  // Room for a short number even with one or two pins.
  const width = Math.max(bits + 1, 4);
  const left = (x(0) + x(bits - 1) - width) / 2;
  const shapes: Shape[] = [{ type: "rect", x: left, y: -5, w: width, h: 4 }, busWindow(left, width)];
  for (const b of order) {
    shapes.push({ type: "line", points: [[x(b), 0], [x(b), -1]] }, { type: "text", x: x(b), y: -1.6, text: String(b), size: 0.6, align: "center" });
  }
  return { shapes, pins: order.map((b) => ({ name: `D${b}`, dir: "in", x: x(b), y: 0 })) };
}
