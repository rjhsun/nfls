/** The parts list on the left and the properties below it. */
import {
  BUILTIN_LIBRARY, describeInverted, formatQuantity, invertedPins, isColor, isParamName, isPort, lampColor, PALETTE, parseQuantity, quantityExample, referenceIn, renamePart, replaceReferences,
  settingsOf, whyNoReference, type Find, type Library, type ParamDef, type SchematicView,
} from "../src/index.ts";
import { escape, thumbnail } from "./draw.ts";
import { CATEGORIES, partLabel, type Family } from "./parts.ts";
import type { Sheet } from "./sheet.ts";
import { shownColor } from "./theme.ts";

const PARAM_LABELS: Record<string, string> = { initial: "Starts at", frequency: "Frequency", duty: "Duty cycle", delay: "Delay", color: "Color", name: "Name", radix: "Radix", bits: "Width (bits)", inputs: "Inputs", ideal: "Ideal", setup: "Setup time", hold: "Hold time", settle: "Settling time", edge: "Clock edge", enable: "Enable", set: "Set", clear: "Clear" };

export class PartsList {
  private readonly el: HTMLElement;
  private readonly libraries: () => Library[];
  private category = "gates";
  private closed: string[] = [];
  /** Parts whose versions are listed, by label. */
  private readonly expanded = new Set<string>();

  constructor(el: HTMLElement, libraries: () => Library[], place: (of: string, dragged: boolean) => void, reopen: (name: string) => void) {
    this.el = el;
    this.libraries = libraries;
    el.innerHTML = `<div class="ptop"><input type="search" placeholder="Find a part" aria-label="Find a part"><select aria-label="Part category"></select></div><div class="plist"></div>`;
    this.input.addEventListener("input", () => this.list());
    this.select.addEventListener("change", () => {
      this.category = this.select.value;
      this.input.value = "";
      this.list();
    });
    const partOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-part]")?.dataset.part;
    el.addEventListener("pointerdown", (e) => {
      const part = partOf(e);
      if (!part || e.button !== 0) return;
      e.preventDefault();
      place(part, true);
    });
    el.addEventListener("click", (e) => {
      const name = (e.target as HTMLElement).dataset.reopen;
      if (name) return reopen(name);
      const family = (e.target as HTMLElement).closest<HTMLElement>("[data-family]")?.dataset.family;
      if (family) {
        if (!this.expanded.delete(family)) this.expanded.add(family);
        this.list();
        return this.el.querySelector<HTMLElement>(`[data-family="${family}"]`)!.focus();
      }
      // Pressing Enter on a part gives a click without a mouse press before it.
      const part = partOf(e);
      if (part && e.detail === 0) place(part, false);
    });
    this.update();
  }

  private get input() {
    return this.el.querySelector("input")!;
  }
  private get select() {
    return this.el.querySelector("select")!;
  }

  /** Shows a library, such as one that was just opened. */
  showLibrary(name: string): void {
    this.category = `lib:${name}`;
    this.update();
  }

  update(closed = this.closed): void {
    this.closed = closed;
    const own = [...this.libraries().filter((l) => l.name !== "builtin").map((l) => l.name), ...closed];
    const option = (value: string, label: string) => `<option value="${escape(value)}"${value === this.category ? " selected" : ""}>${escape(label)}</option>`;
    this.select.innerHTML =
      CATEGORIES.map((c) => option(c.folder, c.label)).join("") + (own.length ? `<hr>${own.map((n) => option(`lib:${n}`, n)).join("")}` : "");
    this.category = this.select.value;
    this.list();
  }

  private list(): void {
    const all = this.libraries().flatMap((l) => [...l.entries.values()].map((e) => ({ ...e, of: `${l.name}/${e.component.name}`, library: l.name })));
    const wanted = this.input.value.trim().toLowerCase();
    const cell = (e: (typeof all)[number]) =>
      `<button data-part="${escape(e.of)}" title="${escape(e.component.description ?? e.component.name)}">${thumbnail(e.component, 46, 32)}<span>${escape(partLabel(e.of))}</span></button>`;
    const grid = (list: typeof all) => `<div class="pgrid">${list.map(cell).join("")}</div>`;
    const part = (kind: string) => all.find((e) => e.of === `builtin/${kind}`)!;
    const family = ({ label, versions }: Family) => {
      const open = this.expanded.has(label);
      const rows = versions.map(([kind, name]) => {
        const { of, component } = part(kind);
        return `<button data-part="${of}" title="${escape(component.description)}">${thumbnail(component, 38, 30)}<span>${escape(name)}</span></button>`;
      });
      return `<button data-family="${escape(label)}" aria-expanded="${open}" title="${open ? "Hide" : "Show"} the versions of ${escape(label)}">${thumbnail(part(versions[0]![0]).component, 46, 32)}<span>${escape(label)}</span></button>
        ${open ? `<div class="versions">${rows.join("")}</div>` : ""}`;
    };
    const target = this.el.querySelector(".plist")!;
    if (wanted) {
      const fits = (e: (typeof all)[number]) => `${e.component.name} ${partLabel(e.of)} ${e.component.description ?? ""}`.toLowerCase().includes(wanted);
      const cells = CATEGORIES.flatMap((c) => c.entries).flatMap((entry) => {
        if (typeof entry === "string") return fits(part(entry)) ? [cell(part(entry))] : [];
        const found = entry.versions.map(([kind]) => part(kind)).filter(fits);
        // Many versions of the same thing are easier to find behind one button.
        return found.length > 3 ? [family(entry)] : found.map(cell);
      });
      cells.push(...all.filter((e) => e.library !== BUILTIN_LIBRARY && fits(e)).map(cell));
      target.innerHTML = cells.length ? `<div class="pgrid">${cells.join("")}</div>` : '<p class="none">No matching part</p>';
      return;
    }
    if (!this.category.startsWith("lib:")) {
      const { entries } = CATEGORIES.find((c) => c.folder === this.category)!;
      target.innerHTML = `<div class="pgrid">${entries.map((e) => (typeof e === "string" ? cell(part(e)) : family(e))).join("")}</div>`;
      return;
    }
    const name = this.category.slice(4);
    if (this.closed.includes(name)) {
      target.innerHTML = `<p class="none">This library was open last time.</p><p class="none"><button class="link" data-reopen="${escape(name)}">Reopen ${escape(name)}</button></p>`;
      return;
    }
    const mine = all.filter((e) => e.library === name).sort((a, b) => a.category.localeCompare(b.category) || a.component.name.localeCompare(b.component.name));
    const folders = [...new Set(mine.map((e) => e.category))];
    target.innerHTML = mine.length
      ? folders.map((f) => (f ? `<h3>${escape(f)}</h3>` : "") + grid(mine.filter((e) => e.category === f))).join("")
      : '<p class="none">Save a component in this library to see it here.</p>';
  }
}

/** Enter takes over what was typed in a field, and Escape puts the old value back. */
export function listenToKeys(el: HTMLElement, reset: () => void): void {
  el.addEventListener("keydown", (e) => {
    const field = e.target as HTMLInputElement;
    if (e.key === "Enter" && field.tagName === "INPUT") field.blur();
    if (e.key !== "Escape") return;
    // Otherwise the browser reports a change when the field goes away.
    if (field.type === "text") field.value = field.defaultValue;
    reset();
  });
}

/**
 * Replaces the contents, but keeps the elements when only words and values are different. The one
 * that is about to get the focus or a click is then still there.
 */
export function refill(el: HTMLElement, html: string): void {
  const fresh = document.createElement("div");
  fresh.innerHTML = html;
  const nodes = (root: Node) => {
    const all: Node[] = [];
    for (const walker = document.createTreeWalker(root); walker.nextNode(); ) all.push(walker.currentNode);
    return all;
  };
  const [old, now] = [nodes(el), nodes(fresh)];
  const kind = (n: Node | undefined) => n && n.nodeName + ((n as HTMLElement).dataset?.key ?? "");
  if (old.length !== now.length || now.some((n, i) => kind(n) !== kind(old[i]))) {
    const focused = el.querySelector<HTMLElement>("[data-key]:focus-within")?.dataset.key;
    el.innerHTML = html;
    // A switch that shows or hides other settings keeps the focus.
    if (focused) el.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"] input:is([type=checkbox], :checked)`)?.focus();
    return;
  }
  now.forEach((n, i) => {
    const o = old[i]!;
    if (!(n instanceof HTMLElement && o instanceof HTMLElement)) {
      if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
      return;
    }
    for (const name of o.getAttributeNames()) if (!n.hasAttribute(name)) o.removeAttribute(name);
    for (const name of n.getAttributeNames()) if (o.getAttribute(name) !== n.getAttribute(name)) o.setAttribute(name, n.getAttribute(name)!);
    if (n instanceof HTMLInputElement) (o as HTMLInputElement).checked = n.checked;
    if (n.matches("input, select")) (o as HTMLInputElement).value = (n as HTMLInputElement).value;
  });
}

export class Properties {
  private readonly el: HTMLElement;
  private readonly sheet: Sheet;
  private readonly find: Find;
  private readonly say: (text: string) => void;
  private readonly users: () => string;
  private shown = "";

  /** `users` says which other components use the one that is open, such as "a, b use this component.", or gives "". */
  constructor(el: HTMLElement, sheet: Sheet, find: Find, say: (text: string) => void, open: (ref: string) => void, users: () => string) {
    this.el = el;
    this.sheet = sheet;
    this.find = find;
    this.say = say;
    this.users = users;
    el.addEventListener("change", (e) => this.changed(e.target as HTMLInputElement));
    listenToKeys(el, () => {
      this.shown = "";
      this.update();
    });
    el.addEventListener("click", (e) => {
      const { open: ref, add, remove, drop } = (e.target as HTMLElement).dataset;
      if (ref) open(ref);
      if (add !== undefined) this.addParam();
      if (remove !== undefined) this.removeParam(Number(remove));
      if (drop !== undefined) this.dropSetting(drop);
    });
  }

  update(): void {
    const html = this.sheet.run ? '<p class="none">Press Stop to change the circuit.</p>' : this.contents();
    // Rebuilding would take the focus away from the field being edited.
    if (html === this.shown) return;
    this.shown = html;
    refill(this.el, html);
  }

  private contents(): string {
    const { doc, selection } = this.sheet;
    const { parts, wires, labels } = selection;
    const count = parts.size + wires.size + labels.size;
    if (!doc) return '<p class="none">Nothing selected</p>';
    if (count === 0) return this.ownParams(doc.component.params ?? []);
    if (count > 1) return `<p class="none">${count} items selected</p>`;
    if (wires.size) return '<p class="ptype"><b>Wire</b></p>';
    const field = (key: string, label: string, control: string) => `<label data-key="${escape(key)}"><span>${escape(label)}</span>${control}</label>`;
    // A group of buttons can't be inside a label.
    const colors = (key: string, name: string, control: string) => `<div class="field" data-key="${escape(key)}"><span>${escape(name)}</span><div class="colors" role="radiogroup" aria-label="${escape(name)}">${control}</div></div>`;
    const text = (value: unknown, wrong = false) => `<input autocomplete="off"${wrong ? ' class="wrong"' : ""} value="${escape(value)}">`;
    if (labels.size) {
      const label = doc.schematic.labels[[...labels][0]!];
      return label ? `<p class="ptype"><b>Net label</b><span>Wires with the same name are connected.</span></p>${field("net", "Name", text(label.net))}` : "";
    }
    const inst = doc.schematic.instances.find((i) => parts.has(i.id));
    if (!inst) return "";
    const component = this.find(inst.of);
    const own = !inst.of.startsWith("builtin/");
    const inverted = invertedPins(component?.symbol.pins.map((p) => p.name) ?? [], own ? {} : inst.params);
    const about = component ? describeInverted(component.description ?? (own ? inst.of : ""), inverted) : `${inst.of} can't be found. Open its library first.`;
    let html = `<p class="ptype"><b>${escape(partLabel(inst.of))}</b><span>${escape(about)}</span></p>`;
    const power = inst.of === "builtin/vdd" || inst.of === "builtin/gnd";
    if (!isPort(inst.of) && !power) html += field("id", "Name", text(inst.id));
    const settings = settingsOf(component);
    const isOn = (name: string) => (inst.params[name] ?? settings.find((d) => d.name === name)?.default) === 1;
    for (const def of settings) {
      if (def.unless && isOn(def.unless)) continue;
      if (def.type === "color") {
        const color = inst.params[def.name];
        html += colors(`param:${def.name}`, PARAM_LABELS[def.name] ?? def.name, swatches(isColor(color) ? color : String(def.default), component?.builtin?.kind === "lamp" ? lampColor : shownColor));
        continue;
      }
      html += field(`param:${def.name}`, own ? def.name : (PARAM_LABELS[def.name] ?? def.name), control(def, inst.params[def.name] ?? def.default, (v) => {
        const name = referenceIn(inst.params[def.name]);
        return text(v, name !== undefined && whyNoReference(def, name, doc.component.params ?? [], component?.builtin?.kind) !== undefined);
      }));
    }
    if (settings.some((d) => d.name === "ideal") && !isOn("ideal")) {
      const clock = component!.symbol.pins.some((p) => p.name === "CLK") ? "CLK" : "EN";
      const edge = `${clock} ${(clock === "CLK") !== inverted.includes(clock) ? "rises" : "falls"}`;
      html += `<p class="about">Keep the inputs still for the setup time before ${edge} and for the hold time after it. Otherwise the output is X and then settles to 0 or 1 at random. The settling time is the average wait.</p>`;
    }
    // What was set before a parameter was renamed or removed.
    for (const [name, value] of Object.entries(component ? inst.params : {})) {
      if (!settings.some((d) => d.name === name)) html += `<p class="about">${escape(`${name} = ${value}`)} is no longer used. <button class="link" data-drop="${escape(name)}">Remove</button></p>`;
    }
    if (own && component) html += `<button class="link" data-open="${escape(inst.of)}">Open its schematic</button>`;
    return html;
  }

  private changed(input: HTMLInputElement): void {
    const { doc, selection } = this.sheet;
    const key = input.closest<HTMLElement>("[data-key]")?.dataset.key;
    if (!doc || !key) return;
    const s = doc.schematic;
    const fail = (why: string) => {
      input.classList.add("wrong");
      this.say(why);
    };
    const done = (next: SchematicView) => {
      input.classList.remove("wrong");
      doc.edit(next);
      this.say("Ready");
      this.sheet.changed();
    };
    if (key.startsWith("own-")) return this.changeParam(key, input, fail);
    if (key === "net") {
      const index = [...selection.labels][0]!;
      const net = input.value.trim();
      if (!net) return fail("A label needs a name.");
      return done({ ...s, labels: s.labels.map((l, i) => (i === index ? { ...l, net } : l)) });
    }
    const id = [...selection.parts][0]!;
    if (key === "id") {
      const next = renamePart(s, id, input.value);
      if (typeof next === "string") return fail(next);
      selection.parts.clear();
      selection.parts.add(input.value.trim());
      return done(next);
    }
    const name = key.slice("param:".length);
    const { of } = s.instances.find((i) => i.id === id)!;
    const component = this.find(of);
    const def = settingsOf(component).find((d) => d.name === name);
    if (!def) return;
    const label = component?.builtin ? (PARAM_LABELS[name] ?? name) : name;
    const set = (value: string | number) => done({ ...s, instances: s.instances.map((i) => (i.id === id ? { ...i, params: { ...i.params, [name]: value } } : i)) });
    let value: string | number = input.value.trim();
    if (def.type === "switch") value = input.checked ? 1 : 0;
    else if (def.type === "number" || def.type === "integer") {
      const param = value.replace(/^=\s*/, "");
      if (isParamName(param)) {
        const problem = whyNoReference(def, param, doc.component.params ?? [], component?.builtin?.kind);
        return problem ? fail(`${problem[0]!.toUpperCase()}${problem.slice(1)}.${doc.component.params ? "" : " Click an empty place on the sheet to add one."}`) : set(`=${param}`);
      }
      const number = parseQuantity(value, def.unit);
      const example = quantityExample(def.unit);
      if (number === undefined || !Number.isFinite(number)) return fail(`${label} should be a number${example ? `, such as ${example}` : ""}.`);
      if (def.type === "integer" && !Number.isInteger(number)) return fail(`${label} should be a whole number${def.unit ? ` of ${def.unit}` : ""}.`);
      if (def.min !== undefined && number < def.min) return fail(`${label} can't be less than ${formatQuantity(def.min, def.unit)}.`);
      if (def.max !== undefined && number > def.max) return fail(`${label} can't be more than ${formatQuantity(def.max, def.unit)}.`);
      value = number;
    } else if (name === "name" && value === "") return fail("A pin needs a name.");
    set(value);
  }

  /** The parameters of the component that is open, which show while nothing is selected. */
  private ownParams(params: readonly ParamDef[]): string {
    const rows = params.map(
      (p, i) => `<div class="own">
        <span data-key="own-name:${i}"><input autocomplete="off" aria-label="Name of ${escape(p.name)}" value="${escape(p.name)}"></span>
        <span data-key="own-value:${i}"><input autocomplete="off" aria-label="Default of ${escape(p.name)}" value="${escape(formatQuantity(p.default as number, p.unit))}"></span>
        <button class="x" data-remove="${i}" title="Remove ${escape(p.name)}" aria-label="Remove ${escape(p.name)}">\u00d7</button></div>`,
    );
    const about = '<p class="about">To use a parameter, type its name as a value, such as the delay of a gate. These values are the defaults. Each placed copy of this component can have its own.</p>';
    return `<p class="none">Nothing selected</p>${params.length ? `<p class="ptype"><b>Parameters of this component</b></p>${rows.join("")}${about}` : ""}<button class="link" data-add>Add a parameter</button>`;
  }

  private addParam(): void {
    const { doc } = this.sheet;
    if (!doc) return;
    const params = doc.component.params ?? [];
    let name = "delay";
    for (let i = 2; params.some((p) => p.name === name); i++) name = `delay${i}`;
    doc.editParams([...params, { name, type: "integer", default: 1, min: 0, unit: "ns" }]);
    this.sheet.changed();
    this.el.querySelector<HTMLInputElement>(`[data-key="own-name:${params.length}"] input`)?.select();
    this.say("Enter a name and a default, such as 5 ns, 25 MHz or 50%.");
  }

  private dropSetting(name: string): void {
    const { doc, selection } = this.sheet;
    doc!.edit({ ...doc!.schematic, instances: doc!.schematic.instances.map((i) => (selection.parts.has(i.id) ? { ...i, params: Object.fromEntries(Object.entries(i.params).filter(([k]) => k !== name)) } : i)) });
    this.sheet.changed();
  }

  /** Placed copies can't find the value they had for a parameter that is gone or means something else. */
  private warnUsers(name: string): void {
    const users = this.users();
    this.say(users ? `${users} Set the value of ${name} there again.` : "Ready");
  }

  /** The parts that used it keep its default. */
  private removeParam(index: number): void {
    const { doc } = this.sheet;
    const param = doc?.component.params?.[index];
    if (!doc || !param) return;
    doc.editParams(doc.component.params!.filter((p) => p !== param), replaceReferences(doc.schematic, param.name, param.default));
    this.sheet.changed();
    this.el.querySelector<HTMLElement>("[data-add]")!.focus();
    this.warnUsers(param.name);
  }

  private changeParam(key: string, input: HTMLInputElement, fail: (why: string) => void): void {
    const doc = this.sheet.doc!;
    const params = doc.component.params ?? [];
    const [field, index] = key.split(":");
    const param = params[Number(index)];
    if (!param) return;
    const typed = input.value.trim();
    let next = param;
    let { schematic } = doc;
    if (field === "own-name") {
      if (!isParamName(typed)) return fail("A parameter's name can have letters, digits and _, and can't start with a digit.");
      if (params.some((p) => p !== param && p.name === typed)) return fail(`There is already a parameter called ${typed}.`);
      next = { ...param, name: typed };
      if (typed !== param.name) schematic = replaceReferences(schematic, param.name, `=${typed}`);
    } else {
      // The unit that was typed says what kind of value it is.
      const unit = /hz$/i.test(typed) ? "Hz" : typed.endsWith("%") ? "%" : /s$/.test(typed) ? "ns" : param.unit;
      const value = parseQuantity(typed, unit);
      if (value === undefined || !Number.isFinite(value) || value < 0) return fail("A default should be a number with its unit, such as 5 ns, 25 MHz or 50%.");
      // Nothing takes this long, so it was 25M for a frequency.
      if (unit === "ns" && value > 1e12) return fail("Add the unit, such as 25 MHz.");
      if (unit === "ns" && !Number.isInteger(value)) return fail("A time should be a whole number of ns.");
      next = unit === param.unit ? { ...param, default: value } : { name: param.name, type: unit === "ns" ? "integer" : "number", default: value, min: 0, ...(unit && { unit }) };
    }
    input.classList.remove("wrong");
    doc.editParams(params.map((p) => (p === param ? next : p)), schematic);
    this.sheet.changed();
    if (next.name !== param.name || next.unit !== param.unit) this.warnUsers(param.name);
    else this.say("Ready");
  }
}

function control(def: ParamDef, value: unknown, text: (v: unknown) => string): string {
  if (def.type === "switch") return `<input type="checkbox"${value === 1 ? " checked" : ""}>`;
  if (def.type === "choice") return `<select>${def.options!.map((o) => `<option${o === value ? " selected" : ""}>${escape(o)}</option>`).join("")}</select>`;
  if (def.type === "integer" && def.min === 0 && def.max === 1) return `<select><option${value === 0 ? " selected" : ""}>0</option><option${value === 1 ? " selected" : ""}>1</option></select>`;
  return text(typeof value === "number" ? formatQuantity(value, def.unit) : (referenceIn(value as string) ?? value));
}

/** The palette, and the color of an older file that isn't in it. `shown` is how the sheet draws a color. */
function swatches(color: string, shown: (color: string) => string): string {
  const all = PALETTE.some((c) => c.color === color) ? PALETTE : [...PALETTE, { name: "Color from the file", color }];
  return all.map((c) => `<input type="radio" name="color" value="${c.color}" title="${c.name}" aria-label="${c.name}" style="--color:${shown(c.color)}"${c.color === color ? " checked" : ""}>`).join("");
}
