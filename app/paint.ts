/** Shows the state of a running simulation on a schematic that has already been drawn. */
import { onPath, placedPins, readBus, type Radix, type Find, type Instance, type Value, type WarningKind } from "../src/index.ts";
import type { Run } from "./run.ts";

/** Brings the picture up to date with the simulation. */
export type Painter = (showValues: boolean) => void;

const VALUE_CLASS = new Map<Value, string>([[0, " s0"], [1, " s1"], ["X", " sx"], ["Z", " sz"]]);
const SERIOUS: WarningKind[] = ["short", "conflict"];

/** Adds to `updates` what keeps a part of the page up to date. It only touches the page when something changed, because that is the slow part. */
function follow<A>(updates: ((a: A) => void)[], shown: string | null, read: (a: A) => string, write: (now: string) => void): void {
  updates.push((a) => {
    const now = read(a);
    if (now !== shown) write((shown = now));
  });
}

/** Reads a bus decoder's number, from the values that `at` gives for its nets. */
function busReader(run: Run, inst: Instance, find: Find, at: (net: number) => Value): () => string {
  const nets = placedPins([inst], find).map((p) => run.netOf(inst.id, p.pin));
  return () => readBus(nets.map((n) => (n === undefined ? "Z" : at(n))), (inst.params.radix ?? "Hexadecimal") as Radix);
}
const lampClass = (value: Value) => (value === 1 ? " lit" : value === 0 ? "" : " unknown");
const parts = (scene: SVGGElement) => [...scene.querySelectorAll<SVGElement>("[data-part-id]")];

/** Shows lamps and bus decoders as they were at a moment of a run that is over. Without a time, they are blank again. */
export function paintPast(scene: SVGGElement, run: Run, find: Find): (time: number | undefined) => void {
  const updates: ((time: number | undefined) => void)[] = [];
  let moment = 0;
  const at = (net: number) => run.sim.history.get(net)?.at(moment) ?? "Z";
  parts(scene).forEach((el, i) => {
    const inst = run.scope.component.schematic!.instances[i]!;
    if (inst.of === "builtin/lamp") {
      const net = run.netOf(inst.id, "A");
      follow(updates, "part", (time) => `part${time === undefined ? "" : lampClass(net === undefined ? "Z" : at(net))}`, (now) => el.setAttribute("class", now));
    } else if (inst.of === "builtin/bus_decoder") {
      const read = busReader(run, inst, find, at);
      const text = el.querySelector(".val")!;
      follow(updates, "", (time) => (time === undefined ? "" : read()), (now) => (text.textContent = now));
    }
  });
  return (time) => {
    moment = time ?? 0;
    updates.forEach((update) => update(time));
  };
}

export function paint(scene: SVGGElement, run: Run, find: Find): Painter {
  const { sim, scope } = run;
  const { instances, wires } = scope.component.schematic!;
  const { wireNets, junctions } = scope.connectivity;
  const all = (selector: string) => [...scene.querySelectorAll<SVGElement>(selector)];
  const updates: ((showValues: boolean) => void)[] = [];

  const classOf = (el: Element, base: string, extra: (showValues: boolean) => string) => follow(updates, "", (showValues: boolean) => base + extra(showValues), (now) => el.setAttribute("class", now));
  const textOf = (el: Element, value: () => string) => follow(updates, el.textContent, value, (now) => (el.textContent = now));

  let wrong = new Map<number, string>();
  let inside = new Map<string, string>();
  const prefix = run.path && `${run.path}/`;
  updates.push(() => {
    wrong = new Map();
    inside = new Map();
    for (const w of sim.activeWarnings()) {
      const mark = SERIOUS.includes(w.kind) ? " err" : " warn";
      const add = <K>(map: Map<K, string>, key: K) => map.get(key) !== " err" && map.set(key, mark);
      w.nets.forEach((n) => add(wrong, n));
      // A mistake deeper inside shows on the part that contains it.
      for (const path of w.devices) {
        if (!path.startsWith(prefix)) continue;
        const [part, ...deeper] = path.slice(prefix.length).split("/");
        if (deeper.length > 0) add(inside, part!);
      }
    }
  });
  const netClass = (net: number) => (showValues: boolean) => wrong.get(net) ?? (showValues ? VALUE_CLASS.get(sim.values[net]!)! : "");

  all("[data-wire]").forEach((el, i) => classOf(el, "wire", netClass(scope.nets[wireNets[i]!]!)));
  all("[data-dot]").forEach((el, i) => {
    const wire = wires.findIndex((w) => onPath(junctions[i]!, w.points));
    if (wire >= 0) classOf(el, "dot", netClass(scope.nets[wireNets[wire]!]!));
  });
  // A pin without a wire has nothing else that could show a mistake.
  const pins = placedPins(instances, find);
  all("[data-pin]").forEach((el, i) => {
    const { part, pin } = pins[i]!;
    const net = run.netOf(part, pin);
    if (net !== undefined) classOf(el, el.getAttribute("class")!, () => wrong.get(net) ?? "");
  });

  parts(scene).forEach((el, i) => {
    const inst = instances[i]!;
    const kind = inst.of.startsWith("builtin/") ? inst.of.slice("builtin/".length) : "";
    const path = run.pathOf(inst.id);
    const pin = { lamp: "A", toggle: "Y", pin_in: "P", pin_out: "P", pin_inout: "P" }[kind];
    const net = pin === undefined ? undefined : run.netOf(inst.id, pin);
    const value = () => (net === undefined ? "Z" : sim.values[net]!);
    const switchable = run.toggleOf(inst.id) !== undefined ? " switch" : "";
    classOf(el, `part${switchable}`, (showValues) => {
      const lit = kind === "lamp" ? lampClass(value()) : "";
      return `${lit}${showValues && sim.isOn(path) ? " on" : ""}${inside.get(inst.id) ?? ""}`;
    });
    const text = el.querySelector(".val");
    if (text && pin) textOf(text, () => String(value()));
    if (text && kind === "bus_decoder") textOf(text, busReader(run, inst, find, (net) => sim.values[net]!));
  });

  return (showValues) => updates.forEach((update) => update(showValues));
}
