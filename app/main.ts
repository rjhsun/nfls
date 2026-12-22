/** Puts the page together: open documents, libraries, menus and keys. */
import {
  checkPins, componentFile, connect, flatten, isGenerated, isValidName, LibrarySet, loadLibrary, parseComponent, SchematicDocument, selectionSize, serializeComponent, shift, splitRef, wouldContainItself,
  type Component, type Library, type LibraryEntry, type Problem, type Warning,
} from "../src/index.ts";
import * as dialogs from "./dialogs.ts";
import { escape } from "./draw.ts";
import { EXAMPLES, EXAMPLES_LIBRARY } from "./examples.ts";
import guideText from "./guide.html?raw";
import { PartsList, Properties, refill } from "./panels.ts";
import { prepareRun, Run } from "./run.ts";
import { Sheet } from "./sheet.ts";
import { SymbolPanel } from "./symbol-panel.ts";
import { SymbolSheet } from "./symbol-sheet.ts";
import * as storage from "./storage.ts";
import { followSystem, setTheme, theme, type Theme } from "./theme.ts";
import { Waves } from "./waves.ts";

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

// ---- What is open

const libraries = new LibrarySet();
/** Libraries that come with the program. They can't be changed. */
const addOurs = (name: string, files: Record<string, unknown>) =>
  libraries.add(loadLibrary(name, Object.entries(files).map(([path, data]) => ({ path: path.replace(`../library/${name}/`, ""), text: "", data }))).library);
addOurs("builtin", import.meta.glob("../library/builtin/**/*.json", { import: "default", eager: true }));
let examples: Promise<unknown> | undefined;
/** The examples are a large part of the site, so they are only loaded when they are needed. Returns false if that failed. */
const loadExamples = () =>
  guard("Couldn't load the examples", async () => {
    try {
      await (examples ??= import("./example-files.ts").then((m) => addOurs(EXAMPLES_LIBRARY, m.default)));
      return true;
    } catch {
      examples = undefined;
      throw new Error("Check the internet connection or reload the page.");
    }
  });
/** Circuits can use parts of the examples. */
const loadExamplesFor = async (texts: string[]) => void (texts.some((t) => t.includes(`"${EXAMPLES_LIBRARY}/`)) && (await loadExamples()));
const isOurs = (library: string) => library === "builtin" || library === EXAMPLES_LIBRARY;
/** The folder of each open library. Missing where the browser can't write to folders. */
const folders = new Map<string, FileSystemDirectoryHandle>();
/** Folders from last time that need the user's permission again. */
const closedFolders = new Map<string, FileSystemDirectoryHandle>();
let docs: SchematicDocument[] = [];

/** Open documents count as they are now, even if they have not been saved. */
const find = (ref: string): Component | undefined => docs.find((d) => d.ref === ref)?.component ?? libraries.find(ref);
const ownLibraries = () => [...libraries.libraries.values()].filter((l) => !isOurs(l.name));

const say = (text: string) => ($("#status").textContent = text);

const sheet = new Sheet($<SVGSVGElement>("#sheet"), find, {
  status: say,
  change: () => refresh(),
  mouse: ([x, y]) => ($("#xy").textContent = `x ${x}  y ${y}`),
  open: (ref) => void openRef(ref),
  label: async (done) => {
    const name = await dialogs.askText("Net label", "Name", "", (t) => (t ? undefined : "A label needs a name."));
    if (name) done(name);
  },
  enter: (path) => look(path),
});

const symbolSheet = new SymbolSheet($<SVGSVGElement>("#symbol"), {
  status: say,
  change: () => refresh(),
  mouse: ([x, y]) => ($("#xy").textContent = `x ${x}  y ${y}`),
  text: async (done) => {
    const text = await dialogs.askText("Text", "Text", "", (t) => (t ? undefined : "Type some text first."));
    if (text) done(text);
  },
  pinsMoved: () => {
    const users = usersNow();
    if (users) say(`${users} A pin moved, so check its wires there.`);
  },
});
/** Documents that were last seen in the symbol view. */
const inSymbolView = new WeakSet<SchematicDocument>();
const symbolView = () => symbolSheet.visible;

/** Says which components use the one that is open, as they are now, or gives "". */
function usersNow(): string {
  const ref = sheet.doc?.ref;
  if (ref === undefined) return "";
  const uses = (c: Component) => c.schematic?.instances.some((i) => i.of === ref);
  const stored = ownLibraries().flatMap((l) => [...l.entries.values()].filter((e) => !docs.some((d) => d.ref === `${l.name}/${e.component.name}`)).map((e) => e.component));
  const users = [...docs.map((d) => d.component), ...stored].filter(uses).map((c) => c.name);
  return users.length ? `${users.join(", ")} ${users.length === 1 ? "uses" : "use"} this component.` : "";
}

function setView(symbol: boolean): void {
  const { doc } = sheet;
  if (!doc) return;
  if (symbol) stop();
  sheet.cancel();
  symbolSheet.cancel();
  symbol ? inSymbolView.add(doc) : inSymbolView.delete(doc);
  sheet.visible = !symbol;
  symbolSheet.visible = symbol;
  $("#sheet").classList.toggle("hide", symbol);
  $("#symbol").classList.toggle("hide", !symbol);
  document.body.classList.toggle("in-symbol", symbol);
  $<HTMLElement>("#props").hidden = symbol;
  $<HTMLElement>("#symbol-props").hidden = !symbol;
  if (symbol) symbolSheet.show(doc);
  else sheet.draw();
  say("Ready");
  refresh();
}

let draggedPart = false;
const parts = new PartsList($("#pal"), () => [...libraries.libraries.values()].filter((l) => l.name !== EXAMPLES_LIBRARY), startPlacing, reopen);
const properties = new Properties($("#props"), sheet, find, say, (ref) => void openRef(ref), usersNow);
const symbolPanel = new SymbolPanel($("#symbol-props"), symbolSheet, say);

const waves = new Waves($("#waves"), () => showWaves(false), (run, time) => sheet.showMoment(run, time));

function showWaves(on: boolean): void {
  waves.hidden = !on;
  refresh();
  say(on ? "Waveforms are shown for every waveform and bus probe." : "Waveforms are hidden. Choose View > Waveforms to show them.");
}

/** Says so if one of these parts can't be placed here. */
function isBlocked(parts: string[]): boolean {
  const self = sheet.doc?.ref;
  const bad = self && parts.find((of) => wouldContainItself(of, self, find));
  if (bad) say(`${splitRef(bad)![1]} can't be placed here. It would put this component inside itself.`);
  return Boolean(bad);
}

function startPlacing(of: string, dragged: boolean): void {
  if (sheet.run) return void say(LOCKED);
  if (symbolView()) return void say(IN_SYMBOL);
  if (isBlocked([of])) return;
  sheet.startPlacing(of);
  draggedPart = dragged;
}
window.addEventListener("pointerup", (e) => {
  // A part dragged from the list is placed where it is let go. After a plain click it follows the mouse.
  if (draggedPart && sheet.isPlacing && document.elementFromPoint(e.clientX, e.clientY)?.closest("#sheet")) sheet.drop();
  draggedPart = false;
});

// ---- Documents

function show(doc: SchematicDocument): void {
  stop();
  // These take room away from the sheet, so they come first, and then the circuit is fitted into the rest.
  waves.show(doc, !inSymbolView.has(doc));
  showNote(doc);
  sheet.show(doc);
  setView(inSymbolView.has(doc));
}

function newDocument(): void {
  const taken = new Set(docs.map((d) => d.name));
  let i = 1;
  while (taken.has(`untitled${i}`)) i++;
  const doc = SchematicDocument.blank(`untitled${i}`, find);
  docs.push(doc);
  show(doc);
}

function fromLibrary({ component, category }: LibraryEntry, library: string): SchematicDocument {
  const doc = new SchematicDocument(component, find, library);
  doc.category = category;
  doc.stored = componentFile(component, library);
  return doc;
}

/** An untouched blank sheet makes room for what is opened. */
function dropBlank(): void {
  docs = docs.filter((d) => d.ref !== undefined || d.changed || d.schematic.instances.length + d.schematic.wires.length > 0);
}

async function openRef(ref: string): Promise<void> {
  const open = docs.find((d) => d.ref === ref);
  if (open) return show(open);
  const [library, name] = splitRef(ref) ?? ["", ""];
  if (library === EXAMPLES_LIBRARY && !(await loadExamples())) return;
  const entry = libraries.libraries.get(library)?.entries.get(name);
  if (!entry) return void say(`${ref} can't be found. Open its library first.`);
  if (entry.component.builtin) return void say("This part is built in and has no schematic.");
  const doc = fromLibrary(entry, library);
  dropBlank();
  docs.push(doc);
  show(doc);
}

async function openSchematic(): Promise<void> {
  const groups = ownLibraries().filter((l) => l.entries.size > 0).map((l) => ({ heading: l.name, items: [...l.entries.keys()].sort().map((name) => ({ ref: `${l.name}/${name}`, label: name })) }));
  // Where a browser saves by downloading, the user gets separate files, and opens those again here.
  const loose = !storage.canWriteFolders;
  if (groups.length === 0) return loose ? openFiles() : dialogs.message("Open schematic", ["No open library has a schematic. Choose File > Open library folder first."]);
  if (loose) groups.push({ heading: "On this computer", items: [{ ref: "files", label: "Open files..." }] });
  const ref = await dialogs.askComponent("Open schematic", groups);
  if (ref === "files") await openFiles();
  else if (ref) await openRef(ref);
}

async function openFiles(): Promise<void> {
  await guard("Couldn't open the files", async () => {
    const folder = await storage.pickReadOnly(false);
    const name = folder && (await addLibrary(folder));
    if (name && libraries.find(`${name}/${folder.files[0]?.path.slice(0, -5)}`)) await openRef(`${name}/${folder.files[0]!.path.slice(0, -5)}`);
  });
}

async function openExample(): Promise<void> {
  const ref = await dialogs.askComponent("Open example", EXAMPLES.map(({ heading, items }) => ({ heading, items: items.map(([name, title]) => ({ ref: `${EXAMPLES_LIBRARY}/${name}`, label: title })) })));
  if (ref) await openRef(ref);
}

async function closeDocument(doc: SchematicDocument): Promise<void> {
  if (doc === sheet.doc) stop();
  if (doc.changed) {
    const answer = await dialogs.ask("Save changes?", `${doc.name} has unsaved changes.`, [["save", "Save"], ["drop", "Don't save"], ["", "Cancel"]]);
    if (answer === "" || (answer === "save" && !(await save(doc)))) return;
  }
  const index = docs.indexOf(doc);
  docs.splice(index, 1);
  if (docs.length === 0) return newDocument();
  if (sheet.doc === doc) show(docs[Math.min(index, docs.length - 1)]!);
  else refresh();
}

// ---- Libraries

async function guard<T>(what: string, f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f();
  } catch (e) {
    await dialogs.message(what, [(e as Error).message || String(e)]);
    return undefined;
  }
}

/** Opens a folder as a library and returns its name. */
async function addLibrary(folder: storage.Folder): Promise<string | undefined> {
  const { name, handle } = folder;
  const open = folders.get(name);
  if (isOurs(name)) {
    await dialogs.message("Can't open this folder", [`No Frills Logic Simulator uses the name "${name}" for its own parts. Rename the folder first.`]);
    return undefined;
  }
  if (open && handle && !(await open.isSameEntry(handle))) {
    await dialogs.message("Can't open this folder", [`A library called "${name}" is already open. Rename one of the folders first.`]);
    return undefined;
  }
  await loadExamplesFor(folder.files.map((f) => f.text));
  const { library, problems } = loadLibrary(name, folder.files);
  // Without a folder, files can come in one at a time.
  if (!handle) library.entries = new Map([...(libraries.libraries.get(name)?.entries ?? []), ...library.entries]);
  libraries.add(library);
  // Documents without changes follow their files.
  const shown = docs.indexOf(sheet.doc!);
  docs = docs.map((d) => {
    const entry = d.library === name && !d.changed ? library.entries.get(d.name) : undefined;
    return entry && componentFile(entry.component, name) !== d.stored ? fromLibrary(entry, name) : d;
  });
  if (docs[shown] !== sheet.doc) show(docs[shown]!);
  closedFolders.delete(name);
  if (handle) {
    folders.set(name, handle);
    await storage.rememberFolder(handle).catch(() => {});
  }
  parts.update([...closedFolders.keys()]);
  parts.showLibrary(name);
  sheet.draw();
  refresh();
  say(`Opened ${name} with ${library.entries.size} component${library.entries.size === 1 ? "" : "s"}.`);
  if (problems.length) await dialogs.message(`Some files in ${name} couldn't be read`, problems.map(describe));
  return name;
}

const describe = (p: Problem) => `${p.where}: ${p.message}`;

async function openLibrary(): Promise<string | undefined> {
  return guard("Couldn't open the folder", async () => {
    const folder = await storage.pickFolder();
    return folder && addLibrary(folder);
  });
}

async function reopen(name: string): Promise<void> {
  const handle = closedFolders.get(name);
  if (!handle) return;
  await guard("Couldn't open the folder", async () => {
    if (await storage.askPermission(handle)) await addLibrary(await storage.readFolder(handle));
  });
}

async function closeLibrary(library: Library): Promise<void> {
  const open = docs.filter((d) => d.library === library.name);
  for (const doc of open) await closeDocument(doc);
  if (docs.some((d) => d.library === library.name)) return;
  libraries.libraries.delete(library.name);
  folders.delete(library.name);
  await storage.forgetFolder(library.name).catch(() => {});
  parts.update();
  sheet.draw();
  refresh();
  say(`Closed ${library.name}. The folder is unchanged.`);
}

/** Saves a document. Returns false if the user cancelled or it failed. */
async function save(doc: SchematicDocument, as = false): Promise<boolean> {
  let target = { name: doc.name, library: doc.library ?? "" };
  // A folder from last time only needs the user's permission again.
  const closed = closedFolders.has(target.library) ? target.library : ownLibraries().length === 0 ? [...closedFolders.keys()][0] : undefined;
  if (closed !== undefined) await reopen(closed);
  if (as || !libraries.libraries.has(target.library) || isOurs(target.library)) {
    // Browsers that can't write to folders keep saved components here, and download each file.
    if (!storage.canWriteFolders && ownLibraries().length === 0) libraries.add({ name: storage.LOOSE, entries: new Map() });
    const names = () => ownLibraries().map((l) => l.name);
    const start = { name: target.name, library: names().includes(target.library) ? target.library : (names()[0] ?? "") };
    const choice = await dialogs.askSave(start, names, openLibrary, ({ name, library }) => {
      if (!isValidName(name)) return "Use only letters, digits, _ and - in the name.";
      if (!library) return "Open a folder to save it in first.";
      const ref = `${library}/${name}`;
      if (ref === doc.ref) return undefined;
      const clash = [...libraries.libraries.get(library)!.entries.keys()].find((n) => n.toLowerCase() === name.toLowerCase());
      if (clash) return `${library} already has a component called ${clash}.`;
      if (doc.schematic.instances.some((i) => wouldContainItself(i.of, ref, find))) return "This would make the component contain itself.";
      return undefined;
    });
    if (!choice) return false;
    target = choice;
  }
  const { name, library } = target;
  const entries = libraries.libraries.get(library)!.entries;
  const moved = `${library}/${name}` !== doc.ref;
  const category = moved && library !== doc.library ? "" : doc.category;
  const from = doc.component;
  const component = doc.asNamed(name);
  const text = componentFile(component, library);
  const file = `${name}.json`;
  const done = await guard("Couldn't save", async () => {
    const folder = folders.get(library);
    if (!folder) {
      storage.download(file, text);
      return true;
    }
    if (!(await storage.askPermission(folder))) throw new Error(`The browser needs permission to write to ${library}. Save again and allow it.`);
    // Someone may have changed the file since it was opened, for example in another window.
    const now = await storage.readFile(folder, category, file);
    const known = entries.get(name);
    const expected = (moved ? undefined : doc.stored) ?? (known && componentFile(known.component, library));
    if (now !== undefined && now !== text && !(expected && contentsOf(now, library, name) === expected)) {
      const answer = await dialogs.ask("Replace the file?", `${file} in ${library} was changed outside this window. Saving overwrites those changes.`, [["", "Cancel"], ["replace", "Replace it"]]);
      if (answer !== "replace") return false;
    }
    await storage.writeFile(folder, category, file, text);
    return true;
  });
  if (!done) return false;
  doc.markSaved(component, library, category, from);
  doc.stored = text;
  entries.set(name, { component, category });
  parts.update();
  if (moved) parts.showLibrary(library);
  symbolSheet.refresh();
  sheet.changed();
  say(folders.has(library) ? `Saved ${name} in ${library}.` : `Downloaded ${file}. Choose File > Open schematic to open it later.`);
  return true;
}

/** What a file contains, laid out the way this program does it, so that it can be compared. */
function contentsOf(text: string, library: string, name: string): string | undefined {
  const entry = loadLibrary(library, [{ path: `${name}.json`, text }]).library.entries.get(name);
  return entry && componentFile(entry.component, library);
}

// ---- Running

const LOCKED = "The simulation is running. Press Stop to change the circuit.";
const IN_SYMBOL = "This is the symbol. Switch to the schematic at the top right to change the circuit.";
const speed = () => Number($<HTMLInputElement>("#speed").value);

async function start(): Promise<void> {
  const { doc } = sheet;
  if (!doc || sheet.run) return;
  if (symbolView()) setView(false);
  sheet.cancel();
  if (doc.schematic.instances.length === 0) return void say("Place some parts first.");
  const prepared = await guard("Couldn't start", async () => prepareRun(doc.component, find, doc.ref ?? ""));
  if (!prepared) return;
  const { netlist, problems } = prepared;
  const errors = problems.filter((p) => p.severity === "error");
  if (errors.length) {
    const list = errors.slice(0, 5).map(describe).join(" ") + (errors.length > 5 ? ` And ${errors.length - 5} more.` : "");
    if ((await dialogs.ask("There are problems in this circuit", list, [["", "Cancel"], ["start", "Run anyway"]])) !== "start") return;
  }
  if (sheet.run || sheet.doc !== doc) return;
  const run = await guard("Couldn't start", async () => new Run(netlist, whileRunning));
  if (!run) return;
  run.speed = speed();
  waves.record(doc, run);
  sheet.showRun(run);
  say("Running. Click an input to switch it. Double-click a component to look inside.");
  refresh();
}

function stop(): void {
  if (!sheet.run) return;
  sheet.run.stop();
  sheet.run.path = "";
  sheet.showRun(undefined);
  seen.clear();
  showWarnings();
  say("Stopped.");
  refresh();
}

/** Shows another level of the running design. */
function look(path: string): void {
  if (!sheet.run?.enter(path)) return;
  sheet.showRun(sheet.run);
  refresh();
}

/** Every mistake since the start, so that one that comes and goes can still be read. */
const seen = new Map<string, Warning & { lastSeen: number }>();
let wasBehind = false;

function whileRunning(): void {
  const { run } = sheet;
  if (!run) return;
  sheet.repaint();
  waves.draw();
  const now = performance.now();
  for (const [key, warning] of run.sim.warnings) seen.set(key, { ...warning, lastSeen: warning.active ? now : (seen.get(key)?.lastSeen ?? now) });
  showWarnings();
  if (run.behind !== wasBehind) {
    wasBehind = run.behind;
    say(run.behind ? "Running at the top speed of this computer." : "Running.");
  }
}

function showWarnings(): void {
  // New ones go at the end, so that the list doesn't jump around while it is being read.
  // One that comes and goes with a clock counts as still happening, so that it doesn't flicker.
  const isOver = (lastSeen: number) => performance.now() - lastSeen > 1500;
  // Every wire of a wide register can have the same mistake, which is worth saying once.
  const byText = new Map<string, Warning & { lastSeen: number }>();
  for (const w of seen.values()) if (!(byText.get(w.message)!?.lastSeen >= w.lastSeen)) byText.set(w.message, w);
  const items = [...byText.values()].slice(0, 50);
  const list = $<HTMLElement>("#warnings");
  list.hidden = items.length === 0;
  if (list.children.length > items.length) list.innerHTML = "";
  // Only what is new or different changes, because a screen reader reads that out.
  items.forEach((w, i) => {
    const li = list.children[i] ?? list.appendChild(document.createElement("li"));
    const html = `<button data-warning="${escape(w.devices[0] ?? "")}">${escape(w.message)}</button>`;
    if (li.innerHTML !== html) li.innerHTML = html;
    const kind = `${w.kind === "short" || w.kind === "conflict" ? "err" : "warn"}${isOver(w.lastSeen) ? " over" : ""}`;
    if (li.className !== kind) li.className = kind;
  });
}
$("#warnings").addEventListener("click", (e) => {
  const device = (e.target as HTMLElement).dataset.warning;
  // Shows the schematic that the part is in.
  if (device !== undefined) look(device.split("/").slice(0, -1).join("/"));
});
$("#levels").addEventListener("click", (e) => {
  const { level } = (e.target as HTMLElement).dataset;
  if (level !== undefined) look(level);
});

function showLevels(): void {
  const { run, doc } = sheet;
  const el = $<HTMLElement>("#levels");
  el.hidden = !run || run.path === "";
  if (!run || !doc || el.hidden) return;
  const parts = run.path.split("/");
  el.innerHTML = [`<button data-level="">${escape(doc.name)}</button>`, ...parts.map((p, i) => `<button data-level="${escape(parts.slice(0, i + 1).join("/"))}">${escape(p)}</button>`)].join("<span>›</span>");
}

function setValues(on: boolean): void {
  sheet.showValues = on;
  storage.writeSetting(storage.VALUES, on ? "1" : "0");
  sheet.repaint();
  refresh();
  say(on ? "Wire values are shown. Blue is 1 and gray is 0." : "Wire values are hidden.");
}

/** Draws again what has its colors built in: the probes and the waveforms. */
function recolor(): void {
  sheet.draw();
  refresh();
}
function chooseTheme(choice: Theme): void {
  setTheme(choice);
  recolor();
}
followSystem(recolor);

// ---- Help

const closedNotes = new WeakSet<SchematicDocument>();
$("#guide").innerHTML = guideText;
$("#guide-examples").innerHTML = EXAMPLES.map(({ heading, items }) => `<p class="none">${heading}</p>${items.map(([name, title]) => `<button data-example="${name}">${title}</button>`).join("")}`).join("");
$("#guide-examples").addEventListener("click", (e) => {
  const { example } = (e.target as HTMLElement).dataset;
  if (example) void openRef(`${EXAMPLES_LIBRARY}/${example}`);
});
$("#note").addEventListener("click", (e) => {
  if ((e.target as HTMLElement).dataset.closeNote === undefined) return;
  closedNotes.add(sheet.doc!);
  refresh();
});

function showGuide(): void {
  const guide = $<HTMLElement>("#guide");
  guide.hidden = !guide.hidden;
}

/** Says what to try in an example. */
function showNote(doc: SchematicDocument): void {
  const note = $<HTMLElement>("#note");
  note.hidden = doc.library !== EXAMPLES_LIBRARY || closedNotes.has(doc) || symbolView();
  if (!note.hidden) note.querySelector("p")!.textContent = doc.component.description ?? "";
}

// ---- Commands

interface Command {
  label: string;
  key?: string;
  run: () => void;
  enabled?: () => boolean;
  /** Changes the circuit or the symbol, so it is off while the simulation runs. */
  edits?: boolean;
  /** Only works in this view. */
  only?: "schematic" | "symbol";
  /** For something that is on or off: whether it is on. */
  checked?: () => boolean;
}
const selected = () => (symbolView() ? symbolSheet.hasSelection : selectionSize(sheet.selection) > 0);
const view = () => (symbolView() ? symbolSheet : sheet);
const COMMANDS = {
  new: { label: "New schematic", run: newDocument },
  open: { label: "Open schematic...", key: "Ctrl+O", run: openSchematic },
  example: { label: "Open example...", run: openExample },
  library: { label: "Open library folder...", run: openLibrary },
  save: { label: "Save", key: "Ctrl+S", run: () => sheet.doc && save(sheet.doc) },
  saveAs: { label: "Save as...", key: "Ctrl+Shift+S", run: () => sheet.doc && save(sheet.doc, true) },
  undo: { label: "Undo", key: "Ctrl+Z", run: () => travel(() => sheet.undo()), enabled: () => sheet.doc?.canUndo ?? false, edits: true },
  redo: { label: "Redo", key: "Ctrl+Y", run: () => travel(() => sheet.redo()), enabled: () => sheet.doc?.canRedo ?? false, edits: true },
  cut: { label: "Cut", key: "Ctrl+X", run: () => sheet.copy() && sheet.delete(), enabled: selected, edits: true, only: "schematic" },
  copy: { label: "Copy", key: "Ctrl+C", run: () => sheet.copy() && say("Copied. Ctrl+V places the copy."), enabled: selected, only: "schematic" },
  paste: { label: "Paste", key: "Ctrl+V", run: () => isBlocked(sheet.clipboard?.instances.map((i) => i.of) ?? []) || sheet.paste(), edits: true, only: "schematic" },
  delete: { label: "Delete", key: "Del", run: () => view().delete(), enabled: selected, edits: true },
  all: { label: "Select all", key: "Ctrl+A", run: () => view().selectAll(), edits: true },
  rotate: { label: "Rotate", key: "R", run: () => sheet.turn({ rot: 90 }), edits: true, only: "schematic" },
  mirror: { label: "Mirror", key: "M", run: () => sheet.turn({ mirror: true }), edits: true, only: "schematic" },
  select: { label: "Select", key: "Esc", run: () => view().setTool("select") },
  wire: { label: "Wire", key: "W", run: () => sheet.setTool("wire"), edits: true, only: "schematic" },
  label: { label: "Net label", key: "L", run: () => sheet.setTool("label"), edits: true, only: "schematic" },
  line: { label: "Line", run: () => symbolSheet.setTool("line"), only: "symbol" },
  rect: { label: "Box", run: () => symbolSheet.setTool("rect"), only: "symbol" },
  circle: { label: "Circle", run: () => symbolSheet.setTool("circle"), only: "symbol" },
  arc: { label: "Arc", run: () => symbolSheet.setTool("arc"), only: "symbol" },
  text: { label: "Text", run: () => symbolSheet.setTool("text"), only: "symbol" },
  schematicView: { label: "Schematic view", run: () => symbolView() && setView(false) },
  symbolView: { label: "Symbol view", run: () => symbolView() || setView(true) },
  zoomIn: { label: "Zoom in", key: "+", run: () => view().zoomBy(1.25) },
  zoomOut: { label: "Zoom out", key: "-", run: () => view().zoomBy(0.8) },
  fit: { label: "Fit to window", key: "F", run: () => view().fit() },
  grid: { label: "Grid", run: () => { sheet.showGrid = symbolSheet.showGrid = !sheet.showGrid; view().draw(); refresh(); }, checked: () => sheet.showGrid },
  values: { label: "Wire values", run: () => setValues(!sheet.showValues), checked: () => sheet.showValues },
  waves: { label: "Waveforms", run: () => showWaves(waves.hidden), checked: () => !waves.hidden },
  light: { label: "Light mode", run: () => chooseTheme("light"), checked: () => theme() === "light" },
  dark: { label: "Dark mode", run: () => chooseTheme("dark"), checked: () => theme() === "dark" },
  system: { label: "System default (light or dark)", run: () => chooseTheme("system"), checked: () => theme() === "system" },
  run: { label: "Run or stop", key: "F5", run: () => (sheet.run ? stop() : void start()) },
  problems: { label: "Check for problems", run: showProblems },
  guide: { label: "Getting started", key: "F1", run: () => showGuide() },
  keys: { label: "Keys and mouse", run: dialogs.showKeys },
} satisfies Record<string, Command>;
type CommandName = keyof typeof COMMANDS;
const command = (name: string): Command | undefined => (Object.hasOwn(COMMANDS, name) ? COMMANDS[name as CommandName] : undefined);
const fits = (c: Command) => c.only === undefined || c.only === (symbolView() ? "symbol" : "schematic");
const isEnabled = (c: Command) => fits(c) && !(c.edits && sheet.run) && (c.enabled?.() ?? true);

/** Undoes or redoes, and shows the view where something changed. */
function travel(step: () => void): void {
  const { doc } = sheet;
  if (!doc) return;
  const before = doc.component;
  step();
  symbolSheet.refresh();
  const { schematic, symbol, params } = doc.component;
  // A new pin changes both, and then the schematic is where it was made.
  if ((schematic !== before.schematic || params !== before.params) && symbolView()) setView(false);
  else if (schematic === before.schematic && symbol !== before.symbol && !symbolView()) setView(true);
  else refresh();
}

const MENUS: Record<string, (CommandName | "-")[]> = {
  File: ["new", "open", "example", "-", "library", "-", "save", "saveAs"],
  Edit: ["undo", "redo", "-", "cut", "copy", "paste", "delete", "all", "-", "rotate", "mirror"],
  View: ["schematicView", "symbolView", "-", "zoomIn", "zoomOut", "fit", "grid", "values", "waves", "-", "problems", "-", "light", "dark", "system"],
  Place: ["wire", "label", "line", "rect", "circle", "arc", "text"],
  Simulate: ["run"],
  Help: ["guide", "example", "keys"],
};
const TOOLBAR: CommandName[][] = [["select", "wire", "label", "rotate", "mirror", "line", "rect", "circle", "arc", "text", "delete"], ["undo", "redo"], ["zoomIn", "zoomOut", "fit"]];
const ICONS: Partial<Record<CommandName, string>> = {
  select: "M4 2v11l3-3 2 4 2-1-2-4h4z", wire: "M2 12h6V4h6M1 11h2v2H1zM13 3h2v2h-2z", label: "M2 13h12M4 10V3h3l3 3.500L7 10z",
  rotate: "M13 8a5 5 0 1 1-2-4M11 1v3.500H7.500", mirror: "M8 1v14M6 4L2 12h4zM10 4l4 8h-4z", delete: "M3 3l10 10M13 3L3 13",
  undo: "M4 7h6a3 3 0 0 1 0 6H6M7 4L4 7l3 3", redo: "M12 7H6a3 3 0 0 0 0 6h4M9 4l3 3-3 3",
  line: "M3 13L13 3", rect: "M2 4h12v8H2z", circle: "M8 2.500a5.500 5.500 0 1 0 .01 0", arc: "M3 13A10 10 0 0 1 13 3", text: "M3 4V3h10v1M8 3v10M6 13h4",
  zoomIn: "M7 2a5 5 0 1 0 .01 0M11 11l4 4M7 5v4M5 7h4", zoomOut: "M7 2a5 5 0 1 0 .01 0M11 11l4 4M5 7h4", fit: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4",
};

function buildMenus(): void {
  const item = (name: CommandName | "-") => {
    if (name === "-") return "<hr>";
    const { label, key, checked } = command(name)!;
    return `<button data-cmd="${name}"${checked ? ` role="menuitemcheckbox" aria-checked="${checked()}"` : ""}><span>${label}</span><kbd>${key ?? ""}</kbd></button>`;
  };
  const closing = ownLibraries().map((l) => `<button data-close-library="${escape(l.name)}"><span>Close library ${escape(l.name)}</span></button>`).join("");
  const inView = (c: CommandName | "-") => c === "-" || fits(command(c)!);
  const menus = Object.entries(MENUS)
    .map(([title, items]) => `<div class="menu"><button class="mbtn" aria-haspopup="true">${title}</button><div class="drop">${items.filter(inView).map(item).join("")}${title === "File" && closing ? `<hr>${closing}` : ""}</div></div>`)
    .join("");
  refill($("#menus"), menus);
}
$("#tools").innerHTML = TOOLBAR.map((group) =>
  group.map((name) => {
    const { label, key } = command(name)!;
    return `<button data-cmd="${name}" title="${label}${key ? ` (${key})` : ""}" aria-label="${label}"><svg class="ico" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${ICONS[name]}"/></svg></button>`;
  }).join(""),
).join("<i></i>") + `<i></i><button class="go" id="go" data-cmd="run" title="Run or stop (F5)">Run</button>
  <label class="speed" title="Simulation speed"><span>Slow</span><input type="range" id="speed" min="-5" max="8" step="1" value="0" aria-label="Speed"><span>Fast</span></label>`;
$("#speed").addEventListener("input", () => {
  if (sheet.run) sheet.run.speed = speed();
});

const closeMenus = () => document.querySelectorAll(".menu.open").forEach((m) => m.classList.remove("open"));
$("#menus").addEventListener("pointerover", (e) => {
  const menu = (e.target as HTMLElement).closest(".menu");
  if (menu && document.querySelector(".menu.open") && !menu.classList.contains("open")) {
    closeMenus();
    menu.classList.add("open");
  }
});
document.addEventListener("pointerdown", (e) => {
  if (!(e.target as HTMLElement).closest(".menu")) closeMenus();
});
document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const heading = target.closest(".mbtn");
  if (heading) {
    const menu = heading.parentElement!;
    const open = menu.classList.contains("open");
    closeMenus();
    menu.classList.toggle("open", !open);
    return;
  }
  const library = target.closest<HTMLElement>("[data-close-library]")?.dataset.closeLibrary;
  const button = target.closest<HTMLElement>("[data-cmd]");
  if (!button && library === undefined) return;
  closeMenus();
  if (library !== undefined) void closeLibrary(libraries.libraries.get(library)!);
  else {
    button!.blur();
    command(button!.dataset.cmd!)?.run();
  }
});

// ---- Keys

const KEYS: Record<string, CommandName> = {
  w: "wire", l: "label", r: "rotate", m: "mirror", f: "fit", "+": "zoomIn", "=": "zoomIn", "-": "zoomOut", delete: "delete", backspace: "delete",
  "ctrl+z": "undo", "ctrl+y": "redo", "ctrl+shift+z": "redo", "ctrl+x": "cut", "ctrl+c": "copy", "ctrl+v": "paste", "ctrl+a": "all",
  "ctrl+s": "save", "ctrl+shift+s": "saveAs", "ctrl+o": "open", f5: "run", f1: "guide",
};
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  const target = e.target as HTMLElement;
  const typing = target.matches("input, select, textarea");
  const ctrl = e.ctrlKey || e.metaKey;
  const name = KEYS[`${ctrl ? "ctrl+" : ""}${ctrl && e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`];
  // Saving works while a field is being edited, and takes the new value with it.
  if (typing && target.id !== "speed" && !(name === "save" || name === "saveAs" || name === "open" || name === "run" || name === "guide")) return;
  if (typing && target.id !== "speed") target.blur();
  if (e.key === "Escape") {
    closeMenus();
    return view().escape();
  }
  if (e.altKey) return;
  const arrow = ARROWS[e.key];
  if (arrow && !target.closest("button, input")) {
    e.preventDefault();
    // With nothing selected, or while running, the arrows move the view.
    if (sheet.run || !selected()) return view().scroll(-40 * arrow[0], -40 * arrow[1]);
    return symbolView() ? symbolSheet.move(...arrow) : sheet.move(shift(...arrow));
  }
  const cmd = name && command(name);
  if (!cmd) return;
  e.preventDefault();
  if (e.repeat && name === "run") return;
  if (cmd.edits && sheet.run) say(LOCKED);
  else if (!fits(cmd)) say(IN_SYMBOL);
  else if (isEnabled(cmd)) cmd.run();
});

// ---- Keeping the page up to date

function problemsOf(doc: SchematicDocument): Problem[] {
  const { problems } = flatten(doc.component, find, doc.ref ?? "");
  return isGenerated(doc.name, doc.component.symbol) ? problems : [...problems, ...checkPins(doc.component)];
}

async function showProblems(): Promise<void> {
  if (!sheet.doc) return;
  const list = problemsOf(sheet.doc).map(describe);
  await dialogs.message("Problems", list.length ? list : ["No problems found."]);
}
$("#problems").addEventListener("click", () => void showProblems());

$("#tabs").addEventListener("click", (e) => {
  const { tab, close } = (e.target as HTMLElement).dataset;
  if (tab !== undefined && docs[Number(tab)] !== sheet.doc) show(docs[Number(tab)]!);
  if (close !== undefined) void closeDocument(docs[Number(close)]!);
});

let lastShown: SchematicDocument | undefined;
let draftTimer: ReturnType<typeof setTimeout> | undefined;
let restored = false;

function refresh(): void {
  const { doc } = sheet;
  if (!doc) return;
  document.title = `${doc.changed ? "• " : ""}${doc.name} - No Frills Logic Simulator`;
  const tabs = docs
    .map((d, i) => `<span class="tab${d === doc ? " on" : ""}"><button data-tab="${i}" title="${escape(d.ref ?? "Not saved yet")}">${escape(d.name)}${d.changed ? " •" : ""}</button><button class="x" data-close="${i}" aria-label="Close ${escape(d.name)}">×</button></span>`)
    .join("");
  refill($("#tabs"), tabs);
  const shown = $("#tabs .on");
  if (doc !== lastShown) shown.scrollIntoView({ block: "nearest", inline: "nearest" });
  lastShown = doc;
  buildMenus();
  document.querySelectorAll<HTMLButtonElement>("[data-cmd]").forEach((b) => {
    const name = b.dataset.cmd!;
    const cmd = command(name);
    b.disabled = cmd !== undefined && !isEnabled(cmd);
    if (b.closest("#tools") && cmd) {
      b.hidden = !fits(cmd);
      b.setAttribute("aria-pressed", String(view().tool === name));
    }
    if (b.closest("#views")) b.setAttribute("aria-pressed", String(symbolView() === (name === "symbolView")));
  });
  properties.update();
  if (symbolView()) symbolPanel.update();
  $("#go").textContent = sheet.run ? "Stop" : "Run";
  document.body.classList.toggle("running", sheet.run !== undefined);
  showLevels();
  waves.show(doc, !symbolView());
  showNote(doc);
  const { instances, wires } = doc.schematic;
  const hint = $<HTMLElement>("#hint");
  const { shapes, pins } = doc.component.symbol;
  hint.hidden = symbolView() ? shapes.length + pins.length > 0 || symbolSheet.tool !== "select" : instances.length + wires.length > 0 || sheet.isPlacing;
  const hintText = symbolView()
    ? "Place pins in the schematic to get a box here, or draw a shape."
    : 'Choose a part on the left and click here to place it.<br><button data-cmd="guide">Read the guide</button> or <button data-cmd="example">open an example</button>';
  if (hint.dataset.shown !== hintText) hint.innerHTML = hint.dataset.shown = hintText;
  // Only what is wrong in this schematic is worth checking after every change.
  const count = connect(doc.component, find).problems.length;
  const button = $<HTMLElement>("#problems");
  button.hidden = count === 0;
  button.textContent = `${count} problem${count === 1 ? "" : "s"}`;

  clearTimeout(draftTimer);
  if (restored) draftTimer = setTimeout(keepDrafts, 400);
}

/** Keeps unsaved work in the browser, so that closing the page doesn't lose it. */
function keepDrafts(): void {
  // Before the old ones have been read, there is nothing to keep yet.
  if (!restored) return;
  const drafts = docs.filter((d) => d.changed).map((d): storage.Draft => ({ ...(d.library !== undefined && { library: d.library }), category: d.category, text: serializeComponent(d.component), stored: d.stored }));
  if (!storage.saveDrafts(drafts)) say("The browser couldn't back up unsaved work. Save soon.");
}
window.addEventListener("pagehide", keepDrafts);

// ---- Start

async function begin(): Promise<void> {
  symbolSheet.visible = false;
  sheet.showValues = storage.readSetting(storage.VALUES) === "1";
  newDocument();
  const remembered = await storage.rememberedFolders().catch(() => []);
  for (const { handle, allowed } of remembered) {
    if (allowed) {
      // A folder that has been moved or deleted since then is not worth an error message at the start.
      const folder = await storage.readFolder(handle).catch(() => undefined);
      if (folder) await addLibrary(folder);
      else await storage.forgetFolder(handle.name).catch(() => {});
    } else closedFolders.set(handle.name, handle);
  }
  parts.update([...closedFolders.keys()]);

  const drafts = await storage.adoptDrafts();
  await loadExamplesFor(drafts.map((d) => d.text));
  const back: SchematicDocument[] = [];
  for (const draft of drafts) {
    const result = parseComponent(draft.text);
    if (!result.ok) continue;
    const doc = new SchematicDocument(result.component, find, draft.library);
    doc.category = String(draft.category ?? "");
    doc.stored = draft.stored;
    doc.markUnsaved();
    back.push(doc);
  }
  const news: string[] = [];
  if (back.length > 0) {
    dropBlank();
    docs.push(...back);
    show(back[0]!);
    news.push("Unsaved work from last time is back.");
  }
  if (closedFolders.size > 0) news.push(`Choose ${[...closedFolders.keys()].join(" and ")} in the list on the left to open it again.`);
  if (news.length) say(news.join(" "));
  restored = true;
  refresh();
}
void begin();
