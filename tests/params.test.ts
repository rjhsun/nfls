import { describe, expect, it } from "vitest";
import { flatten, parseComponent, replaceReferences, SchematicDocument, serializeComponent, type Component, type ParamDef } from "../src/index.ts";
import { circuit, libraries, type Parts } from "./helpers.ts";

const time = (name: string, value: number): ParamDef => ({ name, type: "integer", default: value, min: 0, unit: "ns" });
const inverter = (params: ParamDef[], delay: string | number = "=td"): Component => ({
  ...circuit("inv", { A: ["pin_in", { P: "a" }, { name: "A" }], Y: ["pin_out", { P: "y" }, { name: "Y" }], G: ["not", { A: "a", Y: "y" }, { delay }] }),
  params,
});
/** The netlist of a circuit that uses some components, and the messages about it. */
function flat(parts: Parts, ...mine: Component[]) {
  const libs = libraries(...mine);
  const { devices, problems } = flatten(circuit("top", parts, libs), (ref) => libs.find(ref));
  return { delays: Object.fromEntries(devices.filter((d) => "delay" in d.params).map((d) => [d.path, d.params.delay])), problems: problems.map((p) => `${p.where}: ${p.message}`) };
}

describe("parameters of a component", () => {
  it("reach the parts inside, with a value for each copy", () => {
    const { delays, problems } = flat({ U1: ["my/inv", { A: "a", Y: "b" }], U2: ["my/inv", { A: "b", Y: "c" }, { td: 7 }] }, inverter([time("td", 3)]));
    expect(delays).toEqual({ "U1/G": 3, "U2/G": 7 });
    expect(problems).toEqual([]);
  });

  it("pass through several levels", () => {
    const libs = libraries(inverter([time("td", 3)]));
    const pair: Component = {
      ...circuit("pair", { A: ["pin_in", { P: "a" }, { name: "A" }], Y: ["pin_out", { P: "y" }, { name: "Y" }], U1: ["my/inv", { A: "a", Y: "m" }, { td: "=slow" }], U2: ["my/inv", { A: "m", Y: "y" }] }, libs),
      params: [time("slow", 20)],
    };
    expect(flat({ P: ["my/pair", { A: "a", Y: "b" }, { slow: 50 }], Q: ["my/pair", { A: "b", Y: "c" }] }, inverter([time("td", 3)]), pair).delays).toEqual({
      "P/U1/G": 50, "P/U2/G": 3, "Q/U1/G": 20, "Q/U2/G": 3,
    });
  });

  it("have their defaults when the component runs on its own", () => {
    const libs = libraries();
    expect(flatten(inverter([time("td", 9)]), (ref) => libs.find(ref)).devices[0]!.params.delay).toBe(9);
  });

  it("are checked where they are used", () => {
    const use = (inv: Component, params = {}) => flat({ U1: ["my/inv", { A: "a", Y: "b" }], U2: ["my/inv", { A: "b", Y: "c" }, params] }, inv);
    expect(use(inverter([]))).toEqual({ delays: { "U1/G": 1, "U2/G": 1 }, problems: ['inv: G: there is no parameter called "td", so delay is 1 ns'] });
    expect(use(inverter([{ name: "td", type: "number", default: 5, unit: "Hz" }])).problems).toEqual(['inv: G: "td" is in Hz, which doesn\'t fit here, so delay is 1 ns']);
    // Only the second copy has a bad value.
    const second = use(inverter([time("td", 3)]), { td: 0 });
    expect(second.delays).toEqual({ "U1/G": 3, "U2/G": 1 });
    expect(second.problems).toEqual(["inv: G: delay can't be less than 1 ns, so 1 ns is used"]);
    expect(use(inverter([time("td", 3)]), { old: 4 }).problems).toEqual(['top: U2: there is no setting called "old"']);
  });

  it("can't decide the number of pins", () => {
    const wide: Component = { ...circuit("wide", { G: ["and_n", {}, { inputs: "=n" }] }), params: [{ name: "n", type: "integer", default: 3 }] };
    const libs = libraries();
    expect(flatten(wide, (ref) => libs.find(ref)).problems.map((p) => p.message)).toContain("the number of pins can't come from a parameter, so inputs is 5");
  });

  it("are saved in the file", () => {
    const inv = inverter([time("td", 3), { name: "f", type: "number", default: 2.5, min: 1, max: 9, unit: "Hz" }]);
    const text = serializeComponent(inv);
    expect(text).toContain('  "params": [\n    { "name": "td", "type": "integer", "default": 3, "min": 0, "unit": "ns" },');
    const read = parseComponent(text);
    expect(read.ok && read.component).toEqual(inv);
    expect(serializeComponent(inverter([]))).not.toMatch(/^ {2}"params"/m);
  });

  it("are refused in a file if they make no sense", () => {
    const problems = (...params: unknown[]) => {
      const r = parseComponent(JSON.stringify({ ...inverter([]), params }));
      return r.ok ? [] : r.problems.map((p) => p.where);
    };
    expect(problems({ name: "2x", type: "number", default: 1 })).toEqual(["params[0].name"]);
    expect(problems({ name: "constructor", type: "number", default: 1 })).toEqual(["params[0].name"]);
    expect(problems({ name: "a", type: "choice", default: 1 })).toEqual(["params[0].type"]);
    expect(problems({ name: "a", type: "number", default: "b" })).toEqual(["params[0].default"]);
    expect(problems({ name: "a", type: "number", default: 1 }, { name: "a", type: "number", default: 1 })).toEqual(["params[1].name"]);
  });

  it("can be renamed and removed, and undone", () => {
    const libs = libraries();
    const doc = new SchematicDocument(inverter([time("td", 3)]), (ref) => libs.find(ref), "my");
    const delay = () => doc.schematic.instances.find((i) => i.id === "G")!.params.delay;
    doc.editParams([time("slow", 3)], replaceReferences(doc.schematic, "td", "=slow"));
    expect(delay()).toBe("=slow");
    doc.editParams([], replaceReferences(doc.schematic, "slow", 3));
    expect([delay(), doc.component.params, doc.changed]).toEqual([3, undefined, true]);
    doc.undo();
    doc.undo();
    expect([delay(), doc.component.params?.[0]!.name, doc.changed]).toEqual(["=td", "td", false]);
  });
});
