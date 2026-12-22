/** Numbers with a unit, written the way people write them: 25M, 25 MHz, 1.5us. */

/** Powers of ten. "u" and both ways to type "µ" mean the same. */
const PREFIXES: Readonly<Record<string, number>> = { p: -12, n: -9, u: -6, "\u00b5": -6, "\u03bc": -6, m: -3, "": 0, k: 3, K: 3, M: 6, G: 9 };
const SHOWN = ["p", "n", "\u00b5", "m", "", "k", "M", "G"];

/** Units whose values are saved in something other than the plain unit, such as a delay in ns. */
const SAVED_IN: Readonly<Record<string, { base: string; exponent: number }>> = { Hz: { base: "Hz", exponent: 0 }, ns: { base: "s", exponent: -9 } };

const EXAMPLES: Readonly<Record<string, string>> = { Hz: "25M or 2.5 kHz", ns: "500 or 1.5 us" };
/** Shows how to write a value with this unit. */
export const quantityExample = (unit?: string): string | undefined => (unit ? EXAMPLES[unit] : undefined);

/** Multiplies by a power of ten by moving the decimal point, which adds no rounding error. */
function scale(value: string | number, by: number): number {
  const [digits, exponent = "0"] = String(value).toLowerCase().split("e");
  return Number(`${digits}e${Number(exponent) + by}`);
}

/**
 * Reads what someone typed. The result is in `unit`, and so is a number without a prefix or a
 * unit. Prefixes count for the plain unit, so 5u in a field in ns is 5 microseconds.
 */
export function parseQuantity(text: string, unit?: string): number | undefined {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(\S*)$/i.exec(text.trim());
  if (!match) return undefined;
  const [, digits, rest] = match as unknown as [string, string, string];
  if (rest === "") return Number(digits);
  const saved = unit === undefined ? undefined : SAVED_IN[unit];
  if (!saved) return rest === unit ? Number(digits) : undefined;
  const { base, exponent } = saved;
  const prefix = rest.toLowerCase().endsWith(base.toLowerCase()) ? rest.slice(0, -base.length) : rest;
  // Nobody needs millihertz here, and people do type 25mhz.
  if (base === "Hz" && prefix === "m") return scale(digits, PREFIXES.M!);
  return Object.hasOwn(PREFIXES, prefix) ? scale(digits, PREFIXES[prefix]! - exponent) : undefined;
}

/** Writes a value with its unit and the prefix that keeps it short, such as 25 MHz. */
export function formatQuantity(value: number, unit?: string): string {
  if (!unit) return String(value);
  const saved = SAVED_IN[unit];
  if (!saved || value === 0) return `${value} ${unit}`;
  const size = Math.floor(Math.log10(Math.abs(value)) + 1e-9) + saved.exponent;
  const prefix = SHOWN[Math.min(Math.max(Math.floor(size / 3) + 4, 0), SHOWN.length - 1)]!;
  const short = `${scale(value, saved.exponent - PREFIXES[prefix]!)} ${prefix}${saved.base}`;
  // Moving the point can round off the last digit of a long number, and then it is shown as it is.
  return parseQuantity(short, unit) === value ? short : `${value} ${unit}`;
}
