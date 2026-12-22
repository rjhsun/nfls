import { describe, expect, it } from "vitest";
import { describeInverted, invertedPins, pinsOfKind, symbolOf } from "../src/index.ts";
import { Bench, libraries, type Parts } from "./helpers.ts";

const libs = libraries();
const kinds = [...libs.libraries.get("builtin")!.entries.values()]
  .map((e) => e.component)
  .filter((c) => c.builtin!.params.some((p) => ["edge", "enable", "set", "clear"].includes(p.name)));

/** The part with a toggle on every input. */
function bench(kind: string, params: Record<string, string>, extra: Record<string, number> = {}) {
  const symbol = libs.find(`builtin/${kind}`)!.symbol;
  const inverted = invertedPins(symbol.pins.map((p) => p.name), params);
  const inputs = symbol.pins.filter((p) => p.dir === "in").map((p) => p.name);
  const parts: Parts = { U: [kind, Object.fromEntries(symbol.pins.map((p) => [p.name, p.name])), { ...params, ...extra }] };
  for (const i of inputs) parts[`T${i}`] = ["toggle", { Y: i }, { initial: inverted.includes(i) ? 1 : 0 }];
  return { b: new Bench(parts, libs, () => 0.3), inputs, outputs: symbol.pins.filter((p) => p.dir === "out").map((p) => p.name), inverted };
}

describe("clock edge and active levels", () => {
  it("are settings of every clocked or enabled part", () => {
    expect(kinds.length).toBe(39);
    for (const c of kinds) {
      const pins = c.symbol.pins.map((p) => p.name);
      const names = c.builtin!.params.map((p) => p.name);
      expect(names.includes("edge"), c.name).toBe(pins.includes("CLK"));
      expect(names.includes("enable"), c.name).toBe(pins.includes("EN"));
      expect(names.includes("set"), c.name).toBe(pins.some((p) => p.endsWith("SET")));
      expect(names.includes("clear"), c.name).toBe(pins.some((p) => p.endsWith("CLR")));
    }
  });

  it("make a part act like the normal one with inverted inputs", () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (const c of kinds) {
      const settings = c.builtin!.params.filter((p) => ["edge", "enable", "set", "clear"].includes(p.name));
      for (const extra of [{ ideal: 1 }, { ideal: 0, setup: 5, hold: 3, settle: 4 }] as Record<string, number>[]) {
        const normal = bench(c.name, {}, extra);
        const other = bench(c.name, Object.fromEntries(settings.map((p) => [p.name, p.options![1]!])), extra);
        expect(other.inverted.length).toBe(settings.length);
        for (let step = 0; step < 60; step++) {
          const pin = normal.inputs[Math.floor(random() * normal.inputs.length)]!;
          const wait = 1 + Math.floor(random() * 12);
          for (const { b } of [normal, other]) {
            b.sim.toggle(`T${pin}`);
            b.run(wait);
          }
          expect(other.outputs.map((o) => other.b.get(o)), `${c.name} step ${step}`).toEqual(normal.outputs.map((o) => normal.b.get(o)));
        }
      }
    }
  });

  it("can be mixed", () => {
    const { b } = bench("dff_aset_aclr", { edge: "Falling", clear: "Active low" });
    b.set({ TD: 1 }).set({ TCLK: 0 });
    expect(b.get("Q")).toBe(1);
    b.set({ TD: 0 }).set({ TCLK: 1 });
    expect(b.get("Q")).toBe(1);
    b.set({ TCLR: 0 });
    expect(b.get("Q")).toBe(0);
    b.set({ TCLR: 1, TSET: 1 });
    expect(b.get("Q")).toBe(1);
  });

  it("say in warnings which edge it was", () => {
    const { b } = bench("dff", { edge: "Falling" }, { ideal: 0 });
    b.set({ TD: 1 }, 2).set({ TCLK: 0 }, 5);
    expect(b.sim.activeWarnings().map((w) => w.message).join()).toContain("before CLK fell");
  });

  it("put bubbles on the symbol and leave the pins where they are", () => {
    const find = (ref: string) => libs.find(ref);
    for (const c of kinds) {
      const params = Object.fromEntries(c.builtin!.params.filter((p) => p.type === "choice").map((p) => [p.name, p.options![1]!]));
      const of = `builtin/${c.name}`;
      const [plain, inverted] = [symbolOf({ of, params: {} }, find)!, symbolOf({ of, params }, find)!];
      const circles = (s: typeof plain) => s.shapes.filter((x) => x.type === "circle").length;
      expect(inverted.pins).toEqual(plain.pins);
      expect(circles(inverted) - circles(plain), c.name).toBe(Object.keys(params).length);
      expect(symbolOf({ of, params }, find)).toBe(inverted);
      expect(pinsOfKind(c.builtin!.kind, params)).toEqual(pinsOfKind(c.builtin!.kind));
    }
  });

  it("change the description", () => {
    const text = (kind: string) => libs.find(`builtin/${kind}`)!.description!;
    expect(describeInverted(text("dff_en_aclr"), ["CLK", "EN", "CLR"])).toBe("Q takes the value of D when CLK falls, if EN is 0. A 0 on CLR makes Q 0 at once, without waiting for CLK.");
    expect(describeInverted(text("d_latch_set_clr"), ["EN", "SET", "CLR"])).toBe(
      "Q follows D while EN is 0, and holds while EN is 1. A 0 on SET makes Q 1 and a 0 on CLR makes Q 0 in either case. CLR wins if both are on.",
    );
    for (const c of kinds) {
      const all = invertedPins(c.symbol.pins.map((p) => p.name), Object.fromEntries(c.builtin!.params.filter((p) => p.type === "choice").map((p) => [p.name, p.options![1]!])));
      const changed = describeInverted(c.description!, all);
      for (const pin of all) expect(changed, c.name).not.toBe(describeInverted(c.description!, all.filter((p) => p !== pin)));
    }
  });
});
