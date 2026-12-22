/** Libraries: folders of component files. Reading the folder itself is left to the caller. */
import { isValidLibraryName, OWN_LIBRARY, parseComponent, readComponent, serializeComponent } from "./file.ts";
import type { Component, Problem } from "./types.ts";

export const BUILTIN_LIBRARY = "builtin";

export interface LibraryFile {
  /** Path inside the library folder, with "/" between folders, such as "gates/nand2.json". */
  path: string;
  text: string;
  /** What is in it, for files that come with the program. The text is not looked at then. */
  data?: unknown;
}

export interface LibraryEntry {
  component: Component;
  /** The folder inside the library, such as "gates", or "" for the top. */
  category: string;
}

export interface Library {
  name: string;
  /** By component name. Names are unique in a library, so moving a file between folders breaks nothing. */
  entries: Map<string, LibraryEntry>;
}

/** Changes which library name the parts of a schematic refer to. */
function renameLibrary(component: Component, from: string, to: string): Component {
  if (!component.schematic) return component;
  const instances = component.schematic.instances.map((i) =>
    i.of.startsWith(`${from}/`) ? { ...i, of: `${to}/${i.of.slice(from.length + 1)}` } : i,
  );
  return { ...component, schematic: { ...component.schematic, instances } };
}

/** The text of a component file, for a component that is stored in the given library. */
export function componentFile(component: Component, library: string): string {
  return serializeComponent(library === BUILTIN_LIBRARY ? component : renameLibrary(component, library, OWN_LIBRARY));
}

/** True for JSON that clearly isn't ours, such as package.json, so that it is skipped quietly. */
function isOtherJson(text: string): boolean {
  try {
    const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return typeof data !== "object" || data === null || !("format" in data || "symbol" in data || "schematic" in data);
  } catch {
    return false;
  }
}

/** Reads a library. Bad files are reported and skipped, and the rest still load. */
export function loadLibrary(name: string, files: LibraryFile[]): { library: Library; problems: Problem[] } {
  const library: Library = { name, entries: new Map() };
  const problems: Problem[] = [];
  const report = (where: string, message: string) => problems.push({ severity: "error", where, message });
  const seen = new Map<string, string>();

  if (!isValidLibraryName(name)) report(name, `"${name}" can't be used as a library name`);
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith(".json")) continue;
    const slash = file.path.lastIndexOf("/");
    const fileName = file.path.slice(slash + 1, -".json".length);
    if (file.data === undefined && isOtherJson(file.text)) continue;
    const result = file.data === undefined ? parseComponent(file.text) : readComponent(file.data);
    if (!result.ok) {
      for (const p of result.problems) problems.push({ ...p, where: `${file.path}: ${p.where}` });
      continue;
    }
    const { component } = result;
    if (component.name !== fileName) {
      report(file.path, `the component inside is called "${component.name}", which doesn't match the file name`);
      continue;
    }
    if (component.builtin && name !== BUILTIN_LIBRARY) {
      report(file.path, "only the built-in library can contain built-in parts");
      continue;
    }
    // Windows and macOS treat names that differ only in capitals as the same file.
    const other = seen.get(component.name.toLowerCase());
    if (other !== undefined) {
      report(file.path, `there is already a component with this name in this library (${other})`);
      continue;
    }
    seen.set(component.name.toLowerCase(), file.path);
    library.entries.set(component.name, { component: renameLibrary(component, OWN_LIBRARY, name), category: slash < 0 ? "" : file.path.slice(0, slash) });
  }
  return { library, problems };
}

/** The libraries that are open. */
export class LibrarySet {
  readonly libraries = new Map<string, Library>();

  add(library: Library): void {
    this.libraries.set(library.name, library);
  }

  /** Finds a component by its "library/component" reference. */
  find(ref: string): Component | undefined {
    const [lib = "", name = ""] = ref.split("/");
    return this.libraries.get(lib)?.entries.get(name)?.component;
  }
}
