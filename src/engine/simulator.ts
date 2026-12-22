/**
 * The time domain simulator. It knows nothing about schematics or the screen: it takes a flat
 * netlist and moves time forward.
 *
 * Time is a whole number of nanoseconds. Gates and storage take 1 ns from input to output, unless
 * a gate has a longer delay of its own.
 * A transistor takes 1 ns to switch on or off, and passes signals instantly while it is on.
 * Work is only done where something changes, so quiet stretches of time cost nothing.
 *
 * Nets that are joined through transistors are solved together, as a "group". Nets driven by
 * VDD, GND, a toggle or a pulse always keep the value of that source, so groups end there.
 */
import { invertedPins } from "../model/levels.ts";
import type { FlatDevice, Netlist } from "../netlist/flatten.ts";
import { UnionFind } from "../netlist/union-find.ts";
import { EventHeap } from "./heap.ts";
import { asInput, behaviorOf, type Evaluate, type Input, type Value } from "./logic.ts";
import { type Moment, timingOf, type Violation } from "./timing.ts";
import { Trace } from "./trace.ts";

export const GATE_DELAY = 1;
/**
 * How long a wire keeps its value after everything driving it switches off. Pass-gate circuits
 * rely on this for the moment when one switch is already off and the other isn't on yet. A slower
 * gate can make that moment longer, so its extra delay is added, here and to WARNING_DELAY.
 */
export const FLOAT_DELAY = 10;
/** A mistake must last this long to be reported, so that switching glitches are not. */
export const WARNING_DELAY = 5;

export type WarningKind = "short" | "conflict" | "floating" | "weak" | "timing";

export interface Warning {
  kind: WarningKind;
  /** The nets involved, for highlighting. */
  nets: number[];
  /** Paths of the parts involved: what fights over the wire, or what reads it. */
  devices: string[];
  message: string;
  /** When it was first reported, in ns. */
  time: number;
  /** False once the circuit has moved on and the mistake is no longer happening. */
  active: boolean;
}

export interface SimulatorOptions {
  /** The most changes to keep for each wire that is recorded. */
  traceLimit?: number;
  /** Gives numbers from 0 up to 1, for how undecided outputs settle. The default is Math.random. */
  random?: () => number;
}

const OFF = 0;
const ON = 1;
const MAYBE = 2;
type SwitchState = 0 | 1 | 2;

interface Transistor {
  path: string;
  pmos: boolean;
  /** The two ends of the channel. */
  a: number;
  b: number;
  group: number;
  state: SwitchState;
}

interface Driver {
  path: string;
  net: number;
  value: Input;
}

interface Part {
  path: string;
  inputs: number[];
  inputNames: readonly string[];
  /** The inputs that work at a falling edge or at 0. */
  inverted: readonly string[];
  drivers: number[];
  evaluate: Evaluate;
  /** From an input to the output, in ns. */
  delay: number;
  stores: boolean;
}

interface Pulse {
  driver: number;
  period: number;
  low: number;
  delay: number;
  /** Counts the edges so far. Even numbers rise. */
  edge: number;
}

interface Group {
  nets: number[];
  transistors: number[];
}

type Event =
  | { time: number; type: "pulse"; pulse: Pulse }
  | { time: number; type: "wake"; part: number }
  | { time: number; type: "drive"; driver: number }
  | { time: number; type: "float"; net: number; since: number }
  | { time: number; type: "warn"; key: string; since: number };

interface Pending {
  since: number;
  warning: Omit<Warning, "time" | "active">;
}

export class Simulator {
  /** The current time in ns. */
  time = 0;
  /** The longest delay of any gate in the circuit, in ns. */
  slowest = GATE_DELAY;
  /** The current value of every net. */
  readonly values: Value[];
  /** What each waveform probe has recorded, by the probe's path. */
  readonly traces = new Map<string, Trace>();
  /** The recorded nets: those with a waveform probe, a lamp or a bus decoder. */
  readonly history = new Map<number, Trace>();
  /** Every mistake seen so far, including ones that are over. */
  readonly warnings = new Map<string, Warning>();

  private readonly netNames: string[];
  private readonly drivers: Driver[] = [];
  private readonly parts: Part[] = [];
  private readonly transistors: Transistor[] = [];
  private readonly toggles = new Map<string, number>();
  private readonly transistorAt = new Map<string, number>();

  private readonly driversOf: number[][];
  private readonly partsReading: number[][];
  private readonly gatesReading: number[][];
  private readonly channelsAt: number[][];
  private readonly readersOf: string[][];
  /** Nets where a weak level matters. Inside a stack of transistors it is normal. */
  private readonly watchWeak: boolean[];
  private readonly isSource: boolean[];

  private readonly groups: Group[] = [];
  private readonly groupOf: number[];

  /** Values just before `changedAt`. */
  private readonly previous: Value[];
  private readonly changedAt: number[];
  private readonly floatingSince: number[];

  /** What the outputs of slower gates will change to, and when. */
  private readonly coming = new Map<number, { time: number; value: Input }>();
  private nextDrivers: { driver: number; value: Input }[] = [];
  private nextSwitches: { transistor: number; state: SwitchState }[] = [];
  private readonly events = new EventHeap<Event>();
  private readonly pending = new Map<string, Pending>();
  private readonly random: () => number;
  private readonly traceLimit: number;

  constructor(netlist: Netlist, options: SimulatorOptions = {}) {
    const count = netlist.netNames.length;
    const lists = <T>() => Array.from({ length: count }, (): T[] => []);
    this.netNames = netlist.netNames;
    this.random = options.random ?? Math.random;
    this.traceLimit = options.traceLimit ?? 200_000;
    this.values = new Array<Value>(count).fill("Z");
    this.previous = new Array<Value>(count).fill("Z");
    this.changedAt = new Array<number>(count).fill(-1);
    this.floatingSince = new Array<number>(count).fill(-1);
    this.driversOf = lists();
    this.partsReading = lists();
    this.gatesReading = lists();
    this.channelsAt = lists();
    this.readersOf = lists();
    this.isSource = new Array<boolean>(count).fill(false);
    this.watchWeak = Array.from({ length: count }, (_, n) => netlist.outputNets.has(n));

    for (const device of netlist.devices) this.addDevice(device);
    this.groupOf = this.makeGroups(count);
    this.start();
  }

  // ---- What a user of the simulator calls ----

  /**
   * Runs until `time` (rounded down to a whole ns), or until about `maxWork` things have been computed. Returns false if it
   * stopped early, in which case this.time tells how far it got.
   */
  advanceTo(time: number, maxWork = Infinity): boolean {
    const target = Math.floor(time);
    let work = 0;
    for (;;) {
      const next = this.nextTime();
      if (next > target) break;
      if (work >= maxWork) return false;
      work += this.step(next);
    }
    this.time = Math.max(this.time, target);
    return true;
  }

  /** Flips a toggle input, or sets it to a value. Returns the new value. It takes effect 1 ns later. */
  toggle(path: string, value?: 0 | 1): 0 | 1 {
    const driver = this.toggles.get(path);
    if (driver === undefined) throw new Error(`There is no toggle input called "${path}"`);
    const waiting = this.nextDrivers.findLast((d) => d.driver === driver)?.value;
    const next = value ?? ((waiting ?? this.drivers[driver]!.value) === 1 ? 0 : 1);
    this.nextDrivers.push({ driver, value: next });
    return next;
  }

  /** True if this is a transistor that is conducting. */
  isOn(path: string): boolean {
    const id = this.transistorAt.get(path);
    return id !== undefined && this.transistors[id]!.state === ON;
  }

  /** The mistakes that are happening now. */
  activeWarnings(): Warning[] {
    return [...this.warnings.values()].filter((w) => w.active);
  }

  // ---- Setting up ----

  private addDriver(path: string, net: number, value: Input): number {
    const id = this.drivers.push({ path, net, value }) - 1;
    this.driversOf[net]!.push(id);
    return id;
  }

  private addDevice(device: FlatDevice): void {
    const { path, kind, nets, params } = device;
    const net = nets[0]!;
    const behavior = behaviorOf(kind, params);
    if (behavior) {
      const delay = typeof params.delay === "number" ? params.delay : GATE_DELAY;
      this.slowest = Math.max(this.slowest, delay);
      const inputs = nets.slice(0, behavior.inputs.length);
      const outputs = nets.slice(behavior.inputs.length);
      const part = this.parts.push({
        path,
        inputs,
        inputNames: behavior.inputs,
        inverted: invertedPins(behavior.inputs, params),
        // Storage starts at 0.
        drivers: outputs.map((n, i) => this.addDriver(path, n, !behavior.stores ? "X" : behavior.outputs[i] === "QN" ? 1 : 0)),
        evaluate: behavior.create(timingOf(params)),
        delay,
        stores: behavior.stores ?? false,
      }) - 1;
      for (const n of new Set(inputs)) {
        this.partsReading[n]!.push(part);
        this.readersOf[n]!.push(path);
        this.watchWeak[n] = true;
      }
      return;
    }
    switch (kind) {
      case "nmos":
      case "pmos": {
        const [gate, a, b] = nets as [number, number, number];
        const id = this.transistors.push({ path, pmos: kind === "pmos", a, b, group: -1, state: MAYBE }) - 1;
        this.transistorAt.set(path, id);
        this.gatesReading[gate]!.push(id);
        this.readersOf[gate]!.push(path);
        this.watchWeak[gate] = true;
        this.channelsAt[a]!.push(id);
        if (b !== a) this.channelsAt[b]!.push(id);
        return;
      }
      case "vdd":
      case "gnd":
        this.isSource[net] = true;
        this.addDriver(path, net, kind === "vdd" ? 1 : 0);
        return;
      case "toggle":
        this.isSource[net] = true;
        this.toggles.set(path, this.addDriver(path, net, params.initial === 1 ? 1 : 0));
        return;
      case "pulse": {
        this.isSource[net] = true;
        const period = 1e9 / Number(params.frequency);
        const pulse: Pulse = {
          driver: this.addDriver(path, net, 0),
          period,
          // Both halves must last at least 1 ns to exist at all.
          low: Math.min(Math.max(period * (1 - Number(params.duty) / 100), 1), period - 1),
          delay: Number(params.delay),
          edge: 0,
        };
        this.events.push({ time: edgeTime(pulse), type: "pulse", pulse });
        return;
      }
      case "wave_probe": {
        this.traces.set(path, this.recordNet(net));
        this.watchWeak[net] = true;
        return;
      }
      case "lamp":
      case "bus_decoder":
      case "bus_probe":
        for (const n of nets) {
          this.recordNet(n);
          this.watchWeak[n] = true;
        }
        return;
      default:
        throw new Error(`The simulator doesn't know the part "${kind}"`);
    }
  }

  private recordNet(net: number): Trace {
    let trace = this.history.get(net);
    if (!trace) this.history.set(net, (trace = new Trace(this.traceLimit)));
    return trace;
  }

  private makeGroups(count: number): number[] {
    const uf = new UnionFind();
    for (let n = 0; n < count; n++) uf.add();
    for (const t of this.transistors) {
      if (!this.isSource[t.a] && !this.isSource[t.b]) uf.join(t.a, t.b);
    }
    // Each source net is a group of its own, which the transistors next to it don't belong to.
    const { count: groupCount, of } = uf.groups();
    for (let g = 0; g < groupCount; g++) this.groups.push({ nets: [], transistors: [] });
    of.forEach((g, n) => this.groups[g]!.nets.push(n));
    this.transistors.forEach((t, id) => {
      const inner = !this.isSource[t.a] ? t.a : !this.isSource[t.b] ? t.b : undefined;
      // A transistor between two sources has no net to solve, but can still short them.
      t.group = inner !== undefined ? of[inner]! : this.groups.push({ nets: [], transistors: [] }) - 1;
      this.groups[t.group]!.transistors.push(id);
    });
    return of;
  }

  /**
   * Lets the gates settle before time 0, while storage holds its 0. Otherwise storage could take in
   * the unknown values that gates have at first, and keep them.
   */
  private start(): void {
    this.time = -1000 * this.slowest;
    const changed = new Set<number>();
    this.solve(this.groups.keys(), changed);
    // At the start everything is computed once, whether or not it changed.
    for (let n = 0; n < this.values.length; n++) {
      this.previous[n] = this.values[n]!;
      this.changedAt[n] = -1;
      this.scheduleSwitches(n);
    }
    this.parts.forEach((_, p) => this.evaluatePart(p));
    // Not -1, which stands for "never" in changedAt and floatingSince.
    this.advanceTo(-2);
    this.time = 0;
    for (const [net, trace] of this.history) trace.record(0, this.values[net]!);
    this.parts.forEach((part, p) => part.stores && this.evaluatePart(p));
    // Mistakes count from here.
    this.warnings.clear();
    for (const [key, pending] of this.pending) this.warnLater(key, pending);
  }

  // ---- Moving time forward ----

  private nextTime(): number {
    const soon = this.nextDrivers.length > 0 || this.nextSwitches.length > 0 ? this.time + GATE_DELAY : Infinity;
    return Math.min(soon, this.events.peek()?.time ?? Infinity);
  }

  /** Handles everything that happens at one moment. Returns how much there was to do. */
  private step(time: number): number {
    const dirty = new Set<number>();
    const drive = (id: number, value: Input) => {
      const driver = this.drivers[id]!;
      if (driver.value === value) return;
      driver.value = value;
      dirty.add(this.groupOf[driver.net]!);
    };

    if (time >= this.time + GATE_DELAY) {
      const [drivers, switches] = [this.nextDrivers, this.nextSwitches];
      this.nextDrivers = [];
      this.nextSwitches = [];
      for (const d of drivers) drive(d.driver, d.value);
      for (const s of switches) {
        const t = this.transistors[s.transistor]!;
        if (t.state === s.state) continue;
        t.state = s.state;
        dirty.add(t.group);
      }
    }
    this.time = time;

    const changed = new Set<number>();
    const affected = new Set<number>();
    let handled = 0;
    while (this.events.peek() !== undefined && this.events.peek()!.time <= time) {
      const event = this.events.pop()!;
      handled++;
      if (event.type === "pulse") {
        const { pulse } = event;
        drive(pulse.driver, pulse.edge % 2 === 0 ? 1 : 0);
        pulse.edge++;
        this.events.push({ time: edgeTime(pulse), type: "pulse", pulse });
      } else if (event.type === "wake") {
        affected.add(event.part);
      } else if (event.type === "drive") {
        const next = this.coming.get(event.driver);
        // If the gate has changed its mind since then, this event means nothing.
        if (next?.time !== event.time) continue;
        this.coming.delete(event.driver);
        drive(event.driver, next.value);
      } else if (event.type === "float") {
        if (this.floatingSince[event.net] === event.since) dirty.add(this.groupOf[event.net]!);
      } else {
        const p = this.pending.get(event.key);
        if (p?.since === event.since) this.warnings.set(event.key, { ...p.warning, time: this.warnings.get(event.key)?.time ?? time, active: true });
      }
    }

    this.solve(dirty, changed);
    for (const net of changed) {
      if (time >= 0) this.history.get(net)?.record(time, this.values[net]!);
      for (const part of this.partsReading[net]!) affected.add(part);
      this.scheduleSwitches(net);
    }
    for (const part of affected) this.evaluatePart(part);
    return handled + dirty.size + affected.size;
  }

  private evaluatePart(id: number): void {
    const part = this.parts[id]!;
    if (part.stores && this.time < 0) return;
    const now = part.inputs.map((n) => asInput(this.values[n]!));
    const before = part.inputs.map((n) => asInput(this.changedAt[n] === this.time ? this.previous[n]! : this.values[n]!));
    const moment: Moment = {
      time: this.time,
      random: this.random,
      wakeAt: (time) => this.events.push({ time, type: "wake", part: id }),
      violated: (violation) => this.reportTiming(id, violation),
      settled: () => {
        const warning = this.warnings.get(`timing:${id}`);
        if (warning) warning.active = false;
      },
    };
    part.evaluate(now, before, moment).forEach((value, i) => {
      const driver = part.drivers[i]!;
      if (part.delay > GATE_DELAY) return this.driveLater(driver, asInput(value), part.delay);
      if (this.drivers[driver]!.value !== value) this.nextDrivers.push({ driver, value: asInput(value) });
    });
  }

  /**
   * The output of a slower gate changes only once its new value has lasted for the whole delay. So
   * a pulse that is shorter than the delay doesn't get through, as in a real gate.
   */
  private driveLater(driver: number, value: Input, delay: number): void {
    if (this.drivers[driver]!.value === value) this.coming.delete(driver);
    else if (this.coming.get(driver)?.value !== value) {
      const time = this.time + delay;
      this.coming.set(driver, { time, value });
      this.events.push({ time, type: "drive", driver });
    }
  }

  private scheduleSwitches(gate: number): void {
    const value = asInput(this.values[gate]!);
    for (const transistor of this.gatesReading[gate]!) {
      const { pmos, state: old } = this.transistors[transistor]!;
      const state = value === "X" ? MAYBE : (value === 1) !== pmos ? ON : OFF;
      if (state !== old) this.nextSwitches.push({ transistor, state });
    }
  }

  private setValue(net: number, value: Value, changed: Set<number>): void {
    if (this.values[net] === value) return;
    this.previous[net] = this.values[net]!;
    this.changedAt[net] = this.time;
    this.values[net] = value;
    changed.add(net);
  }

  // ---- Working out the value of nets ----

  /** Solves the given groups, sources first, because the other groups depend on them. */
  private solve(dirty: Iterable<number>, changed: Set<number>): void {
    const rest = new Set<number>();
    for (const g of dirty) {
      const net = this.groups[g]!.nets[0];
      if (net === undefined || !this.isSource[net]) {
        rest.add(g);
        continue;
      }
      const { value, fight } = this.combineDrivers(net);
      this.setValue(net, value, changed);
      this.watch("conflict", g, fight, () => this.describeConflict(net));
      for (const t of this.channelsAt[net]!) rest.add(this.transistors[t]!.group);
    }
    for (const g of rest) this.solveGroup(g, changed);
  }

  /** The result of everything wired directly to a net, without transistors. */
  private combineDrivers(net: number): { value: Value; fight: boolean } {
    const values = this.driversOf[net]!.map((d) => this.drivers[d]!.value);
    const fight = values.includes(0) && values.includes(1);
    const value = values.length === 0 ? "Z" : fight || values.includes("X") ? "X" : values[0]!;
    return { value, fight };
  }

  private solveGroup(g: number, changed: Set<number>): void {
    const { nets, transistors } = this.groups[g]!;
    if (transistors.length === 0) {
      // The common case: a wire with no transistor channels on it.
      const net = nets[0]!;
      const { value, fight } = this.combineDrivers(net);
      this.settle(net, value, changed);
      this.watch("conflict", g, fight, () => this.describeConflict(net));
      this.watch("weak", net, false);
      return;
    }

    const on = (t: Transistor) => t.state === ON;
    const possible = (t: Transistor) => t.state !== OFF;
    const surely1 = this.reach(g, (v) => v === 1, on);
    const surely0 = this.reach(g, (v) => v === 0, on);
    const maybe1 = this.reach(g, (v) => v === 1 || v === "X", possible);
    const maybe0 = this.reach(g, (v) => v === 0 || v === "X", possible);
    // PMOS passes a full 1 and NMOS passes a full 0. Anything else is a weak level.
    const strong1 = this.reach(g, (v) => v === 1, (t) => on(t) && t.pmos);
    const strong0 = this.reach(g, (v) => v === 0, (t) => on(t) && !t.pmos);

    const shorted: number[] = [];
    let fight: number | undefined;
    for (const net of nets) {
      const [s1, s0] = [surely1.has(net), surely0.has(net)];
      let value: Value = "X";
      if (!maybe1.has(net) && !maybe0.has(net)) value = "Z";
      else if (s1 && !maybe0.has(net)) value = 1;
      else if (s0 && !maybe1.has(net)) value = 0;
      if (s1 && s0) {
        if (this.combineDrivers(net).fight) fight ??= net;
        shorted.push(net);
      }
      this.settle(net, value, changed);
      const weak = (value === 1 && !strong1.has(net)) || (value === 0 && !strong0.has(net));
      this.watch("weak", net, weak && this.watchWeak[net]!, () => this.describeWeak(net, value));
    }

    for (const id of transistors) {
      const t = this.transistors[id]!;
      if (!on(t) || !this.isSource[t.a] || !this.isSource[t.b]) continue;
      const ends = [this.values[t.a], this.values[t.b]];
      if (ends.includes(0) && ends.includes(1)) shorted.push(t.a, t.b);
    }
    this.watch("conflict", g, fight !== undefined, () => this.describeConflict(fight!));
    this.watch("short", g, fight === undefined && shorted.length > 0, () => this.describeShort(g, shorted));
  }

  /** The nets of a group that a matching value gets to, through transistors that conduct. */
  private reach(g: number, matches: (v: Value) => boolean, conducts: (t: Transistor) => boolean): Set<number> {
    const { nets, transistors } = this.groups[g]!;
    const found = new Set<number>();
    for (const net of nets) {
      if (this.driversOf[net]!.some((d) => matches(this.drivers[d]!.value))) found.add(net);
    }
    for (const id of transistors) {
      const t = this.transistors[id]!;
      if (!conducts(t)) continue;
      if (this.isSource[t.a] && !this.isSource[t.b] && matches(this.values[t.a]!)) found.add(t.b);
      if (this.isSource[t.b] && !this.isSource[t.a] && matches(this.values[t.b]!)) found.add(t.a);
    }
    // A Set can grow while it is being looped over, so this visits every net it adds.
    for (const net of found) {
      for (const id of this.channelsAt[net]!) {
        const t = this.transistors[id]!;
        const other = t.a === net ? t.b : t.a;
        if (!this.isSource[other] && conducts(t)) found.add(other);
      }
    }
    return found;
  }

  /** Gives a net its solved value. A net that starts floating keeps its old value for a moment. */
  private settle(net: number, value: Value, changed: Set<number>): void {
    const floatDelay = FLOAT_DELAY + this.slowest - GATE_DELAY;
    if (value === "Z" && this.values[net] !== "Z") {
      if (this.floatingSince[net] === -1) {
        this.floatingSince[net] = this.time;
        this.events.push({ time: this.time + floatDelay, type: "float", net, since: this.time });
      }
      if (this.time < this.floatingSince[net]! + floatDelay) return;
    } else if (value !== "Z") {
      this.floatingSince[net] = -1;
    }
    this.setValue(net, value, changed);
    const floating = value === "Z" && this.readersOf[net]!.length > 0;
    this.watch("floating", net, floating, () => this.describeFloating(net));
  }

  // ---- Warnings ----

  /** Starts or ends a possible mistake. It is reported if it lasts for WARNING_DELAY, or longer in a circuit with slow gates. */
  private watch(kind: WarningKind, id: number, wrong: boolean, describe?: () => Omit<Warning, "time" | "active" | "kind">): void {
    const key = `${kind}:${id}`;
    const pending = this.pending.get(key);
    if (!wrong) {
      if (!pending) return;
      this.pending.delete(key);
      const warning = this.warnings.get(key);
      if (warning) warning.active = false;
    } else if (!pending) {
      const next = { since: this.time, warning: { kind, ...describe!() } };
      this.pending.set(key, next);
      this.warnLater(key, next);
    } else {
      // Still wrong, but maybe in a different way, such as a weak 0 instead of a weak 1.
      pending.warning = { kind, ...describe!() };
      const warning = this.warnings.get(key);
      if (warning?.active) Object.assign(warning, pending.warning);
    }
  }

  private warnLater(key: string, pending: Pending): void {
    pending.since = this.time;
    this.events.push({ time: this.time + WARNING_DELAY + this.slowest - GATE_DELAY, type: "warn", key, since: this.time });
  }

  /** Unlike other mistakes, this one happens at one moment, so it is reported at once. It is over when the output has settled. */
  private reportTiming(id: number, { rule, inputs, distance, limit }: Violation): void {
    const { path, inputs: nets, inputNames, inverted } = this.parts[id]!;
    const key = `timing:${id}`;
    // S_SET and S_CLR are written SET and CLR in the symbol.
    const names = list(inputs.map((i) => inputNames[i]!.replace(/^S_/, "")));
    const clock = inputNames.includes("CLK") ? "CLK" : "EN";
    const edge = (clock === "CLK") !== inverted.includes(clock) ? "rose" : "fell";
    const when = distance === 0 ? `at the moment when ${clock} ${edge}` : `${distance} ns ${rule === "setup" ? "before" : "after"} ${clock} ${edge}`;
    this.warnings.set(key, {
      kind: "timing",
      nets: [...new Set(inputs.map((i) => nets[i]!))],
      devices: [path],
      message: `${names} of ${path} changed ${when}. This breaks its ${rule} time of ${limit} ns. Its output is undecided for a while. It then settles to 0 or 1 at random.`,
      time: this.warnings.get(key)?.time ?? this.time,
      active: true,
    });
  }

  private nameOf(net: number): string {
    return this.netNames[net] ? `Wire "${this.netNames[net]}"` : "A wire";
  }

  private describeConflict(net: number) {
    const devices = [...new Set(this.driversOf[net]!.map((d) => this.drivers[d]!.path))];
    return {
      nets: [net],
      devices,
      message: `${this.nameOf(net)} is driven to 1 and 0 at the same time by ${list(devices)}. Only one output should drive a wire.`,
    };
  }

  private describeShort(g: number, nets: number[]) {
    const involved = new Set(nets);
    const devices = this.groups[g]!.transistors
      .map((id) => this.transistors[id]!)
      .filter((t) => t.state === ON && (involved.has(t.a) || involved.has(t.b)))
      .map((t) => t.path);
    return {
      nets: [...involved],
      devices,
      message: `Short circuit through ${list(devices)}. The transistors connect a 1 straight to a 0.`,
    };
  }

  private describeFloating(net: number) {
    const devices = [...new Set(this.readersOf[net]!)];
    return {
      nets: [net],
      devices,
      message: this.netNames[net]
        ? `${this.nameOf(net)} is an input of ${list(devices)}, but nothing drives it. Its value is unknown.`
        : `Nothing drives an input of ${list(devices)}. Its value is unknown.`,
    };
  }

  private describeWeak(net: number, value: Value) {
    const devices = this.channelsAt[net]!.map((id) => this.transistors[id]!).filter((t) => t.state === ON).map((t) => t.path);
    const [type, good, fix] = value === 1 ? ["NMOS", 0, "PMOS"] : ["PMOS", 1, "NMOS"];
    return {
      nets: [net],
      devices,
      message: `${this.nameOf(net)} gets a weak ${value} through ${type}. ${type} only passes a ${good} well. Use ${fix} to pass a ${value}.`,
    };
  }
}

/** Computed from the edge number each time, so that rounding errors don't build up. */
function edgeTime({ delay, period, low, edge }: Pulse): number {
  return Math.round(delay + Math.floor(edge / 2) * period + (edge % 2 === 0 ? low : period));
}

function list(paths: string[]): string {
  if (paths.length > 4) return `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more`;
  return paths.length < 2 ? (paths[0] ?? "nothing") : `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)}`;
}
