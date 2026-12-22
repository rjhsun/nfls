/** Reads the wires of a bus as one number. */
import type { Value } from "./logic.ts";

export const RADIXES = ["Hexadecimal", "Decimal", "Signed decimal", "Binary"] as const;
export type Radix = (typeof RADIXES)[number];

/** One digit for a group of wires. It is Z if none of them is driven, and X if any of them can't be read. */
function digit(bits: readonly Value[], known: (n: bigint) => string): string {
  if (bits.every((b) => b === "Z")) return "Z";
  if (bits.some((b) => b === "X" || b === "Z")) return "X";
  return known(bits.reduce((n, b) => 2n * n + BigInt(b), 0n));
}

/** The value of a bus as text. The highest bit comes first. */
export function readBus(bits: readonly Value[], radix: Radix): string {
  switch (radix) {
    case "Binary":
      return bits.join("");
    case "Hexadecimal": {
      // Digits are counted from the lowest bit, so the first one may have fewer than four.
      const digits: string[] = [];
      for (let end = bits.length; end > 0; end -= 4) digits.unshift(digit(bits.slice(Math.max(0, end - 4), end), (n) => n.toString(16).toUpperCase()));
      return digits.join("");
    }
    case "Decimal":
      return digit(bits, String);
    case "Signed decimal":
      return digit(bits, (n) => String(bits[0] === 1 ? n - 2n ** BigInt(bits.length) : n));
  }
}
