/** The component file format. One component is one .json file. */

export const FORMAT_VERSION = 1;

export type PinDir = "in" | "out" | "inout";
export type Rotation = 0 | 90 | 180 | 270;
export type Point = [x: number, y: number];
export type ParamValue = number | string;

/** Pins sit on whole grid units, because wires attach to them. */
export interface SymbolPin {
  name: string;
  dir: PinDir;
  x: number;
  y: number;
}

/** Shapes are only drawn, so they may use fractions of a grid unit. y points down. */
export type Shape =
  | { type: "line"; points: Point[] }
  | { type: "rect"; x: number; y: number; w: number; h: number; /** The radius of rounded corners. */ corner?: number }
  | { type: "circle"; x: number; y: number; r: number }
  /** Drawn clockwise on screen from `start` to `end`, in degrees, where 0 points right. */
  | { type: "arc"; x: number; y: number; r: number; start: number; end: number }
  | { type: "text"; x: number; y: number; text: string; size?: number; align?: "left" | "center" | "right" };

export interface SymbolView {
  shapes: Shape[];
  pins: SymbolPin[];
}

export interface Instance {
  /** Unique within the schematic, such as "U1". */
  id: string;
  /** "library/component", such as "builtin/nand2". */
  of: string;
  x: number;
  y: number;
  rot: Rotation;
  mirror: boolean;
  /** Settings that differ from the default. "=name" takes the value of a parameter of the component around it. */
  params: Record<string, ParamValue>;
}

export interface Wire {
  points: Point[];
}

/** Names the wire or pin at this position. Equal names within a schematic connect. */
export interface NetLabel {
  net: string;
  x: number;
  y: number;
}

export interface SchematicView {
  instances: Instance[];
  wires: Wire[];
  labels: NetLabel[];
}

export interface ParamDef {
  name: string;
  /** A color is written "#rrggbb". A choice is one of `options`. A switch is 1 for on and 0 for off. */
  type: "number" | "integer" | "text" | "color" | "choice" | "switch";
  default: ParamValue;
  options?: string[];
  min?: number;
  max?: number;
  unit?: string;
  /** The name of a switch. While that one is on, this setting does nothing and isn't shown. */
  unless?: string;
}

/** Built-in parts have a behavior written in code instead of a schematic. */
export interface BuiltinInfo {
  kind: string;
  params: ParamDef[];
}

export interface Component {
  format: typeof FORMAT_VERSION;
  name: string;
  description?: string;
  symbol: SymbolView;
  schematic?: SchematicView;
  /** What can be set on each placed copy, for the parts in the schematic to use. Only numbers. */
  params?: ParamDef[];
  builtin?: BuiltinInfo;
}

export interface Problem {
  severity: "error" | "warning";
  /** Where it is, such as "schematic.wires[2]" or "adder: U3". */
  where: string;
  message: string;
}
