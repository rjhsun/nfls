/** Runs the open schematic: keeps the simulation in step with the clock on the wall. */
import { driveInputs, flatten, isProbe, Simulator, type Component, type Find, type Instance, type Netlist, type Problem, type Scope, type Trace } from "../src/index.ts";

/** At normal speed, the fastest pulse input goes through this many periods each second. */
const PERIODS_PER_SECOND = 2;
/** Normal speed in ns per second for a circuit without pulse inputs. A delay of 1 ns then takes 50 ms. With slower gates, the slowest one takes that long. */
const WITHOUT_PULSE = 20;
/** How much of each frame may be spent computing, in ms. The rest is for drawing. */
const BUDGET = 10;

export function prepareRun(component: Component, find: Find, ref: string): { netlist: Netlist; problems: Problem[] } {
  const netlist = driveInputs(flatten(component, find, ref));
  return { netlist, problems: netlist.problems };
}

export class Run {
  readonly sim: Simulator;
  /** Which schematic is on screen: "" for the one that was started, or the path of a part inside it. */
  path = "";
  /** Doubles or halves the speed for every whole step up or down from 0. */
  speed = 0;
  /** True while the computer can't keep up with the chosen speed. */
  behind = false;

  /** How long one period of the fastest pulse input takes, in ns, if there is one. */
  readonly period: number | undefined;
  /** Normal speed, in ns per second. */
  readonly normal: number;
  /** The waveform and bus probes in the whole design, with what they recorded. The highest bit comes first. */
  readonly probes: { path: string; params: Instance["params"]; traces: Trace[] }[];

  private readonly netlist: Netlist;
  private readonly inputs = new Map<number, string>();
  private readonly onFrame: () => void;
  private target = 0;
  private last = performance.now();
  private frame = 0;

  constructor(netlist: Netlist, onFrame: () => void) {
    this.netlist = netlist;
    this.onFrame = onFrame;
    this.sim = new Simulator(netlist);
    const frequencies = netlist.devices.filter((d) => d.kind === "pulse").map((d) => Number(d.params.frequency));
    this.period = frequencies.length ? 1e9 / Math.max(...frequencies) : undefined;
    this.normal = this.period ? this.period * PERIODS_PER_SECOND : WITHOUT_PULSE * this.sim.slowest;
    this.probes = netlist.devices.filter((d) => isProbe(`builtin/${d.kind}`)).map(({ path, params, nets }) => ({ path, params, traces: nets.map((n) => this.sim.history.get(n)!) }));
    for (const d of netlist.devices) if (d.kind === "toggle") this.inputs.set(d.nets[0]!, d.path);
    this.frame = requestAnimationFrame(this.step);
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
  }

  private step = (now: number): void => {
    this.frame = requestAnimationFrame(this.step);
    // After a pause, such as when the page was hidden, carry on instead of catching up.
    const passed = Math.min(Math.max(now - this.last, 0), 100) / 1000;
    this.last = now;
    this.target += passed * this.normal * 2 ** this.speed;
    const until = performance.now() + BUDGET;
    let done = false;
    while (!done && performance.now() < until) done = this.sim.advanceTo(this.target, 2000);
    this.behind = !done;
    if (!done) this.target = this.sim.time;
    this.onFrame();
  };

  get scope(): Scope {
    return this.netlist.scopes.get(this.path)!;
  }
  /** The path of a part on screen. */
  pathOf(id: string): string {
    return this.path ? `${this.path}/${id}` : id;
  }
  /** Shows what is inside a part. Returns false if there is nothing to show. */
  enter(path: string): boolean {
    if (!this.netlist.scopes.has(path)) return false;
    this.path = path;
    return true;
  }

  /** The toggle input that a part on screen controls, if it is one. */
  toggleOf(id: string): string | undefined {
    const inst = this.scope.component.schematic!.instances.find((i) => i.id === id);
    if (inst?.of === "builtin/toggle") return this.pathOf(id);
    // The input pins of the schematic that was started can be switched too, so that it can be tried on its own.
    if (inst?.of === "builtin/pin_in" && this.path === "") {
      const net = this.netOf(id, "P");
      return net === undefined ? undefined : this.inputs.get(net);
    }
    return undefined;
  }

  toggle(path: string): void {
    this.sim.toggle(path);
  }

  netOf(id: string, pin: string): number | undefined {
    const { connectivity, nets } = this.scope;
    const local = connectivity.pinNets.get(id)?.get(pin);
    return local === undefined ? undefined : nets[local];
  }
}
