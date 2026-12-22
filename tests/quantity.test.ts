import { expect, test } from "vitest";
import { formatQuantity, parseQuantity } from "../src/index.ts";

test.each([
  ["25M", "Hz", 25_000_000], ["25 MHz", "Hz", 25_000_000], ["25000000", "Hz", 25_000_000], ["2.5k", "Hz", 2500], ["2.5K", "Hz", 2500], ["294.118khz", "Hz", 294_118], ["1e6", "Hz", 1_000_000],
  ["25mhz", "Hz", 25_000_000], ["2 mHz", "Hz", 2_000_000], ["0.5", "Hz", 0.5], ["10Hz", "Hz", 10], ["0.1G", "Hz", 100_000_000], ["-5", "Hz", -5],
  ["500", "ns", 500], ["500n", "ns", 500], ["1.5u", "ns", 1500], ["1.5 us", "ns", 1500], ["1.5\u00b5s", "ns", 1500], ["1.5\u03bcs", "ns", 1500], ["2ms", "ns", 2_000_000], ["1s", "ns", 1_000_000_000],
  ["30", "%", 30], ["30 %", "%", 30], ["12", undefined, 12],
])("%s in a field in %s is %d", (text, unit, value) => expect(parseQuantity(text, unit)).toBe(value));

test.each([["", "Hz"], ["M", "Hz"], ["25X", "Hz"], ["25 M Hz", "Hz"], ["25Ms", "Hz"], ["25MM", "Hz"], ["1.2.3", "Hz"], ["30k", "%"], ["5k", undefined], ["Infinity", "Hz"]])(
  "%s in a field in %s is a mistake", (text, unit) => expect(parseQuantity(text, unit)).toBeUndefined(),
);

test.each([
  [25_000_000, "Hz", "25 MHz"], [999, "Hz", "999 Hz"], [1000, "Hz", "1 kHz"], [294_118, "Hz", "294.118 kHz"], [0.001, "Hz", "0.001 Hz"], [100_000_000, "Hz", "100 MHz"],
  [0, "ns", "0 ns"], [500, "ns", "500 ns"], [1500, "ns", "1.5 \u00b5s"], [1_000_000_000_000, "ns", "1 ks"], [50, "%", "50 %"], [3, undefined, "3"],
])("%d in %s is written as %s", (value, unit, text) => expect(formatQuantity(value, unit)).toBe(text));

test("what is written can be read back exactly", () => {
  for (const v of [1, 7, 1 / 3, 1e6 / 3, 123_456.789, 33_333_333.333333332, 0.0015, 99_999_999.99]) expect(parseQuantity(formatQuantity(v, "Hz"), "Hz")).toBe(v);
  for (const v of [1, 999, 1001, 123_456_789, 999_999_999_999]) expect(parseQuantity(formatQuantity(v, "ns"), "ns")).toBe(v);
});
