/** How the built-in parts are arranged and named in the parts list. */
import { BUILTIN_LIBRARY, splitRef } from "../src/index.ts";

/** One basic part that comes in several versions. Its name is also the name of the plain version. */
export interface Family {
  label: string;
  versions: [kind: string, label: string][];
}
export type Entry = string | Family;

const gate = (kind: string): Family => ({ label: kind.toUpperCase(), versions: [...[2, 3, 4].map((n): Family["versions"][number] => [kind + n, `${kind.toUpperCase()}${n}`]), [`${kind}_n`, `${kind.toUpperCase()}, any size`]] });
const flipFlop = (kind: string, label: string, more: Family["versions"] = []): Family => ({
  label,
  versions: [
    [kind, "Plain"], [`${kind}_aset`, "Async set"], [`${kind}_aclr`, "Async clear"], [`${kind}_aset_aclr`, "Async set + clear"],
    [`${kind}_sset`, "Sync set"], [`${kind}_sclr`, "Sync clear"], [`${kind}_sset_sclr`, "Sync set + clear"], ...more,
  ],
});

const enabled = (kind: string): Family["versions"] => [[`${kind}_en`, "Enable"], [`${kind}_en_aclr`, "Enable, async clear"], [`${kind}_en_sclr`, "Enable, sync clear"]];

export const CATEGORIES: { folder: string; label: string; entries: Entry[] }[] = [
  { folder: "power", label: "Power", entries: ["vdd", "gnd"] },
  { folder: "sources", label: "Sources", entries: ["toggle", "pulse"] },
  { folder: "probes", label: "Probes", entries: ["lamp", "wave_probe", "bus_probe", "bus_decoder"] },
  { folder: "gates", label: "Gates", entries: ["not", "buffer", ...["and", "nand", "or", "nor", "xor", "xnor"].map(gate)] },
  { folder: "transistors", label: "Transistors", entries: ["nmos", "pmos"] },
  { folder: "muxes", label: "Multiplexers", entries: ["mux2", "mux3", "mux4", "mux_n"] },
  {
    folder: "storage", label: "Latches & flip-flops", entries: [
      { label: "SR latch", versions: [["sr_latch", "Plain"], ["sr_latch_en", "Enable"], ["sr_latch_n", "Active low"]] },
      { label: "D latch", versions: [["d_latch", "Plain"], ["d_latch_set", "Set"], ["d_latch_clr", "Clear"], ["d_latch_set_clr", "Set + clear"]] },
      flipFlop("dff", "D flip-flop", enabled("dff")),
      flipFlop("jkff", "JK flip-flop"),
      flipFlop("tff", "T flip-flop"),
      flipFlop("register", "Register", enabled("register")),
    ],
  },
  { folder: "pins", label: "Pins", entries: ["pin_in", "pin_out", "pin_inout"] },
];

/** What people call the parts. Others are just their name in capitals. */
const LABELS: Record<string, string> = {
  not: "INV", buffer: "BUF", bus_decoder: "Bus decoder", mux_n: "MUX, any size",
  toggle: "Toggle input", pulse: "Pulse input", lamp: "Lamp", wave_probe: "Waveform", bus_probe: "Bus probe", pin_in: "Input pin", pin_out: "Output pin", pin_inout: "Two-way pin",
};
for (const { label, versions } of CATEGORIES.flatMap((c) => c.entries).filter((e) => typeof e !== "string")) {
  for (const [kind, version] of versions) {
    LABELS[kind] = version === "Plain" ? label : version.startsWith(label) ? version : `${label}, ${version[0]!.toLowerCase()}${version.slice(1)}`;
  }
}

/** The name of a part on its own, away from the list. */
export function partLabel(of: string): string {
  const [library, name] = splitRef(of) ?? ["", of];
  return library === BUILTIN_LIBRARY ? (LABELS[name] ?? name.toUpperCase()) : name;
}
