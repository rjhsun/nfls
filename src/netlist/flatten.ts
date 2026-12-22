/** Expands a design with all its levels into one flat list of built-in parts and nets. */
import { behaviorOf, pinsOfKind } from "../engine/logic.ts";
import { isColor } from "../model/file.ts";
import { checkPins } from "../model/symbol.ts";
import { referenceIn, settingsOf, whyNoReference } from "../model/params.ts";
import type { Component, Instance, ParamValue, Problem } from "../model/types.ts";
import { connect, type Connectivity } from "./connect.ts";
import { formatQuantity } from "../model/quantity.ts";
import { UnionFind } from "./union-find.ts";

export interface FlatDevice {
  /** The part's id, after the ids of the components it is inside, such as "U1/M2". */
  path: string;
  kind: string;
  /** One net for each pin, in the order that pinsOfKind gives. */
  nets: number[];
  /** Every parameter the kind has, with defaults filled in. */
  params: Record<string, ParamValue>;
}

/** One schematic as it appears in the design. A component used twice has two scopes. */
export interface Scope {
  component: Component;
  connectivity: Connectivity;
  /** Turns a net number of this schematic into a net number of the whole design. */
  nets: number[];
}

export interface Netlist {
  netNames: string[];
  devices: FlatDevice[];
  /** Nets that reach a pin of some component, which are worth warning about even if nothing uses them yet. */
  outputNets: Set<number>;
  /** By path. The design itself is "". */
  scopes: Map<string, Scope>;
  problems: Problem[];
}

/** Stops runaway designs, such as ten levels that each contain ten copies of the next. */
const MAX_PARTS = 200_000;
const MAX_NETS = 1_000_000;

export function flatten(top: Component, find: (ref: string) => Component | undefined, topRef = ""): Netlist {
  const uf = new UnionFind();
  const devices: FlatDevice[] = [];
  const scopes = new Map<string, Scope>();
  const problems: Problem[] = [];
  const checked = new Map<Component, Connectivity>();
  const names: { node: number; name: string; depth: number }[] = [];
  const outputs: number[] = [];
  const reported = new Set<string>();
  let parts = 0;
  let nets = 0;

  /** Each component is analyzed once, and its problems are reported once, however often it is used. */
  function analyze(component: Component): Connectivity {
    let result = checked.get(component);
    if (!result) {
      result = connect(component, find);
      checked.set(component, result);
      problems.push(...result.problems, ...(component === top ? [] : checkPins(component)));
    }
    return result;
  }

  /** `values` are those of the component's own parameters. */
  function expand(component: Component, path: string, inside: string[], values: Record<string, ParamValue>): Map<string, number> {
    const firstUse = !checked.has(component);
    const connectivity = analyze(component);
    if ((nets += connectivity.netNames.length) > MAX_NETS) return new Map();
    const nodes = connectivity.netNames.map(() => uf.add());
    scopes.set(path, { component, connectivity, nets: nodes });
    const prefix = path && `${path}/`;
    connectivity.netNames.forEach((name, i) => {
      if (name) names.push({ node: nodes[i]!, name: prefix + name, depth: inside.length });
    });

    const ports = new Map<string, number>();
    for (const inst of component.schematic?.instances ?? []) {
      const part = find(inst.of);
      const pinNets = connectivity.pinNets.get(inst.id);
      if (!part || !pinNets) continue;
      if (++parts > MAX_PARTS) return ports;
      const where = `${component.name}: ${inst.id}`;
      const at = (pin: string) => {
        const net = pinNets.get(pin);
        return net === undefined ? uf.add() : nodes[net]!;
      };

      // Whether a value is right can depend on the parameters, which differ from copy to copy.
      const params = readParams(inst, part, component, values, (message) => {
        if (!reported.has(`${where} ${message}`)) problems.push({ severity: "error", where, message });
        reported.add(`${where} ${message}`);
      });

      if (part.builtin) {
        const { kind } = part.builtin;
        const pins = pinsOfKind(kind, inst.params);
        if (!pins) {
          if (firstUse) problems.push({ severity: "error", where, message: `"${kind}" is not a kind of built-in part` });
          continue;
        }
        if (kind.startsWith("pin_")) {
          const name = String(params.name).trim();
          if (name && !ports.has(name)) ports.set(name, at("P"));
          if (kind !== "pin_in") outputs.push(at("P"));
        } else {
          devices.push({ path: prefix + inst.id, kind, nets: pins.map(at), params });
        }
      } else if (inside.includes(inst.of)) {
        if (firstUse) problems.push({ severity: "error", where, message: `"${inst.of}" contains itself, so this copy is left out` });
      } else {
        const inner = expand(part, prefix + inst.id, [...inside, inst.of], params);
        for (const [pin, node] of inner) {
          const net = pinNets.get(pin);
          if (net !== undefined) uf.join(nodes[net]!, node);
        }
      }
    }
    return ports;
  }

  expand(top, "", [topRef], Object.fromEntries((top.params ?? []).map((p) => [p.name, p.default])));
  if (parts > MAX_PARTS || nets > MAX_NETS) {
    problems.push({ severity: "error", where: top.name, message: `this design is too large to simulate. The limit is ${MAX_PARTS} parts and ${MAX_NETS} wires` });
  }

  const groups = uf.groups();
  const net = (node: number) => groups.of[node]!;
  for (const d of devices) d.nets = d.nets.map(net);
  for (const s of scopes.values()) s.nets = s.nets.map(net);
  const netNames = new Array<string>(groups.count).fill("");
  // A net that spans several levels gets its name from the highest one.
  names.sort((a, b) => a.depth - b.depth);
  for (const n of names) netNames[net(n.node)] ||= n.name;
  return { netNames, devices, outputNets: new Set(outputs.map(net)), scopes, problems };
}

const SOURCES = new Set(["vdd", "gnd", "toggle", "pulse"]);

/**
 * Adds a toggle input to every input pin of the design itself that nothing else drives, so that a
 * component can be tried on its own. The toggle has the path of the pin.
 */
export function driveInputs(netlist: Netlist): Netlist {
  const top = netlist.scopes.get("")!;
  const driven = new Set(
    netlist.devices.flatMap((d) => (SOURCES.has(d.kind) ? d.nets : d.nets.slice(behaviorOf(d.kind, d.params)?.inputs.length ?? d.nets.length))),
  );
  const devices = [...netlist.devices];
  for (const inst of top.component.schematic?.instances ?? []) {
    const local = inst.of === "builtin/pin_in" ? top.connectivity.pinNets.get(inst.id)?.get("P") : undefined;
    const net = local === undefined ? undefined : top.nets[local]!;
    if (net === undefined || driven.has(net)) continue;
    driven.add(net);
    devices.push({ path: inst.id, kind: "toggle", nets: [net], params: { initial: 0 } });
  }
  return { ...netlist, devices };
}

/** The settings of a placed part, with defaults filled in. `values` are the parameters of `around`, the component it is in. */
function readParams(inst: Instance, part: Component, around: Component, values: Record<string, ParamValue>, report: (message: string) => void): Record<string, ParamValue> {
  const result: Record<string, ParamValue> = {};
  const settings = settingsOf(part);
  for (const def of settings) {
    let value = inst.params[def.name];
    result[def.name] = def.default;
    if (value === undefined) continue;
    if (def.type === "text") {
      result[def.name] = String(value);
      continue;
    }
    if (def.type === "color") {
      if (isColor(value)) result[def.name] = value;
      else report(`${def.name} should be a color such as #1b66c9, so ${def.default} is used`);
      continue;
    }
    if (def.type === "choice") {
      if (def.options?.includes(String(value))) result[def.name] = value;
      else report(`${def.name} should be one of: ${def.options?.join(", ")}. ${def.default} is used`);
      continue;
    }
    const show = (v: ParamValue | undefined) => (typeof v === "number" ? formatQuantity(v, def.unit) : String(v));
    const name = referenceIn(value);
    if (name !== undefined) {
      const problem = whyNoReference(def, name, around.params ?? [], part.builtin?.kind);
      if (problem) {
        report(`${problem}, so ${def.name} is ${show(def.default)}`);
        continue;
      }
      value = values[name]!;
    }
    if (typeof value !== "number") report(`${def.name} should be a number, so ${show(def.default)} is used`);
    else if ((def.type === "integer" || def.type === "switch") && !Number.isInteger(value)) report(`${def.name} should be a whole number, so ${show(def.default)} is used`);
    else if (value < (def.min ?? -Infinity)) report(`${def.name} can't be less than ${show(def.min)}, so ${show(def.default)} is used`);
    else if (value > (def.max ?? Infinity)) report(`${def.name} can't be more than ${show(def.max)}, so ${show(def.default)} is used`);
    else result[def.name] = value;
  }
  for (const name of Object.keys(inst.params)) {
    if (!settings.some((d) => d.name === name)) report(`there is no setting called "${name}"`);
  }
  return result;
}
