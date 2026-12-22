/** Which clock edge a storage part listens to, and whether its enable, set and clear work at 1 or at 0. */
import type { ParamDef, ParamValue, Shape, SymbolView } from "./types.ts";

type Params = Readonly<Record<string, ParamValue>>;

/** Each setting with the pins it is about, and its choices. The second choice inverts the pin. */
const LEVELS: readonly { name: string; pins: readonly string[]; options: readonly [string, string] }[] = [
  { name: "edge", pins: ["CLK"], options: ["Rising", "Falling"] },
  { name: "enable", pins: ["EN"], options: ["Active high", "Active low"] },
  { name: "set", pins: ["SET", "S_SET"], options: ["Active high", "Active low"] },
  { name: "clear", pins: ["CLR", "S_CLR"], options: ["Active high", "Active low"] },
];

/** The settings of a part with these pins. */
export function levelSettings(pins: readonly string[]): ParamDef[] {
  return LEVELS.filter((l) => l.pins.some((p) => pins.includes(p))).map(({ name, options }) => ({ name, type: "choice", default: options[0], options: [...options] }));
}

/** The pins that work the other way around: at a falling edge, or at 0. */
export function invertedPins(pins: readonly string[], params: Params = {}): string[] {
  return LEVELS.filter((l) => params[l.name] === l.options[1]).flatMap((l) => l.pins.filter((p) => pins.includes(p)));
}

/** Puts a bubble on some of the pins, between the line of the pin and the body. */
export function withBubbles({ shapes, pins }: SymbolView, inverted: readonly string[]): SymbolView {
  const at = pins.filter((p) => inverted.includes(p.name));
  return {
    pins,
    shapes: shapes.flatMap((shape): Shape[] => {
      const pin = shape.type === "line" && shape.points.length === 2 && at.find((p) => shape.points.some(([x, y]) => x === p.x && y === p.y));
      if (!pin || shape.type !== "line") return [shape];
      const [ex, ey] = shape.points.find(([x, y]) => x !== pin.x || y !== pin.y)!;
      const [dx, dy] = [Math.sign(pin.x - ex), Math.sign(pin.y - ey)];
      return [
        { type: "line", points: [[pin.x, pin.y], [ex + dx / 2, ey + dy / 2]] },
        { type: "circle", x: ex + dx / 4, y: ey + dy / 4, r: 0.25 },
      ];
    }),
  };
}

/** Changes the description of a part to match its inverted pins. */
export function describeInverted(text: string, inverted: readonly string[]): string {
  if (inverted.includes("CLK")) text = text.replaceAll("CLK rises", "CLK falls");
  if (inverted.includes("EN")) text = text.replace(/EN is ([01])/g, (_, v) => `EN is ${1 - Number(v)}`);
  for (const pin of ["SET", "CLR"]) {
    if (inverted.some((p) => p.endsWith(pin))) text = text.replace(`and ${pin} makes`, `and a 0 on ${pin} makes`).replace(`. ${pin} makes`, `. A 0 on ${pin} makes`);
  }
  return text;
}
