/** The symbols of a bus decoder and a bus probe. They have the same size, screen and pins. */
import type { Point, Shape, SymbolView } from "./types.ts";

const TOP = -5;
const BOTTOM = -1;

/** The screen inside the body. */
const screenOf = (left: number, width: number) => ({ type: "rect", x: left + 0.35, y: -4.15, w: width - 0.7, h: 1.9, corner: 0.4 }) as const;

/** Pins are one grid unit apart, with the highest bit on the left. D0 stays in place when the width changes, so that its wires stay connected. */
function withPins(bits: number, body: (left: number, width: number) => Shape[]): SymbolView {
  const x = (bit: number) => 1 - bit;
  const order = Array.from({ length: bits }, (_, i) => bits - 1 - i);
  // Room for a short number even with one or two pins.
  const width = Math.max(bits + 1, 4);
  const left = (x(0) + x(bits - 1) - width) / 2;
  const shapes = [...body(left, width), screenOf(left, width)];
  for (const b of order) {
    shapes.push({ type: "line", points: [[x(b), 0], [x(b), BOTTOM]] }, { type: "text", x: x(b), y: -1.6, text: String(b), size: 0.7, align: "center" });
  }
  return { shapes, pins: order.map((b) => ({ name: `D${b}`, dir: "in", x: x(b), y: 0 })) };
}

export const busSymbol = (bits: number): SymbolView => withPins(bits, (x, w) => [{ type: "rect", x, y: TOP, w, h: BOTTOM - TOP }]);

/** A tag like the waveform probe's, with two lines on its screen that cross, which is how data sheets draw a bus. */
export function busProbeSymbol(bits: number): SymbolView {
  return withPins(bits, (left, width) => {
    const right = left + width;
    const cut = 0.8;
    const screen = screenOf(left, width);
    const [from, to, middle] = [screen.x + 0.3, screen.x + screen.w - 0.3, screen.y + screen.h / 2];
    const crossings = Math.max(1, Math.round((to - from) / 3));
    const step = (to - from) / crossings;
    const wave = (side: number): Shape => {
      const points: Point[] = [[from, middle + side * 0.45]];
      for (let i = 0; i < crossings; i++, side = -side) {
        const x = from + (i + 0.5) * step;
        points.push([x - 0.3, middle + side * 0.45], [x + 0.3, middle - side * 0.45]);
      }
      return { type: "line", points: [...points, [to, middle + side * 0.45]] };
    };
    return [
      { type: "line", points: [[left, TOP], [right, TOP], [right, BOTTOM - cut], [right - cut, BOTTOM], [left + cut, BOTTOM], [left, BOTTOM - cut], [left, TOP]] },
      wave(1), wave(-1),
    ];
  });
}
