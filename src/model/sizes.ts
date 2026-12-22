/** Built-in parts whose number of pins is a setting. */
import type { ParamDef, ParamValue } from "./types.ts";

export type SizeDef = ParamDef & { type: "integer"; default: number; min: number; max: number };

const bits = (count: number): SizeDef => ({ name: "bits", type: "integer", default: count, min: 1, max: 64 });
const inputs = (count: number): SizeDef => ({ name: "inputs", type: "integer", default: count, min: 2, max: 64 });

export const SIZED_GATES = ["and", "nand", "or", "nor", "xor", "xnor"] as const;
/** The versions of a register: the end of the name, and the inputs besides the data and CLK. */
export const REGISTERS: readonly [suffix: string, inputs: readonly string[]][] = [
  ["", []],
  ["_aset", ["SET"]],
  ["_aclr", ["CLR"]],
  ["_aset_aclr", ["SET", "CLR"]],
  ["_sset", ["S_SET"]],
  ["_sclr", ["S_CLR"]],
  ["_sset_sclr", ["S_SET", "S_CLR"]],
  ["_en", ["EN"]],
  ["_en_aclr", ["EN", "CLR"]],
  ["_en_sclr", ["EN", "S_CLR"]],
];

export const SIZES: Readonly<Record<string, SizeDef>> = {
  bus_decoder: bits(4),
  bus_probe: bits(4),
  mux_n: inputs(8),
  ...Object.fromEntries(SIZED_GATES.map((g) => [`${g}_n`, inputs(5)])),
  ...Object.fromEntries(REGISTERS.map(([suffix]) => [`register${suffix}`, bits(4)])),
};

/** How big a part is, or undefined if its kind has only one size. A size that can't be used counts as the default. */
export function sizeOf(kind: string, params: Readonly<Record<string, ParamValue>> = {}): number | undefined {
  const def = Object.hasOwn(SIZES, kind) ? SIZES[kind] : undefined;
  if (!def) return undefined;
  const wanted = params[def.name];
  return typeof wanted === "number" && Number.isInteger(wanted) && wanted >= def.min && wanted <= def.max ? wanted : def.default;
}

/** How many select inputs a multiplexer needs. */
export const selectCount = (inputs: number): number => Math.ceil(Math.log2(inputs));
