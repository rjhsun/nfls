/** The properties shown below the parts list while the symbol view is open. */
import { generateSymbol, isGenerated, schematicPins, type Shape } from "../src/index.ts";
import { escape } from "./draw.ts";
import { listenToKeys, refill } from "./panels.ts";
import type { SymbolSheet } from "./symbol-sheet.ts";

const NAMES: Record<Shape["type"], string> = { line: "Line", rect: "Box", circle: "Circle", arc: "Arc", text: "Text" };
const DIRECTIONS = { in: "Input pin", out: "Output pin", inout: "Two-way pin" };

export class SymbolPanel {
  private readonly el: HTMLElement;
  private readonly sheet: SymbolSheet;
  private readonly say: (text: string) => void;
  private shown = "";

  constructor(el: HTMLElement, sheet: SymbolSheet, say: (text: string) => void) {
    this.el = el;
    this.sheet = sheet;
    this.say = say;
    el.addEventListener("change", (e) => this.changed(e.target as HTMLInputElement));
    listenToKeys(el, () => {
      this.shown = "";
      this.update();
    });
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).dataset.generate === undefined) return;
      const { component } = sheet.doc!;
      sheet.selection = { shapes: new Set(), pins: new Set() };
      sheet.commit(generateSymbol(component.name, schematicPins(component)));
      say("The generated box is back. Press Ctrl+Z to restore the drawing.");
    });
  }

  update(): void {
    const html = this.contents();
    if (html === this.shown) return;
    this.shown = html;
    refill(this.el, html);
  }

  private contents(): string {
    const { doc, selection } = this.sheet;
    if (!doc) return "";
    const { name, symbol } = doc.component;
    const about = (title: string, text = "") => `<p class="ptype"><b>${escape(title)}</b><span>${escape(text)}</span></p>`;
    const count = selection.shapes.size + selection.pins.size;
    if (count > 1) return `<p class="none">${count} items selected</p>`;
    if (count === 0) {
      return isGenerated(name, symbol)
        ? about(`Symbol of ${name}`, "This box is made from the pins in the schematic. Edit it or draw another shape.")
        : `${about(`Symbol of ${name}`, "This is how the component looks as a part.")}<button class="link" data-generate>Use the generated box</button>`;
    }
    const pin = symbol.pins.find((p) => selection.pins.has(p.name));
    if (pin) return about(`${DIRECTIONS[pin.dir]} ${pin.name}`, "Rename or delete this pin in the schematic.");
    const shape = symbol.shapes[[...selection.shapes][0]!]!;
    if (shape.type !== "text") return about(NAMES[shape.type], "Drag the square handles to reshape it.");
    const option = (value: string, label: string) => `<option value="${value}"${(shape.align ?? "left") === value ? " selected" : ""}>${label}</option>`;
    return `${about("Text")}
      <label data-key="text"><span>Text</span><input autocomplete="off" value="${escape(shape.text)}"></label>
      <label data-key="size"><span>Size</span><input autocomplete="off" value="${escape(shape.size ?? 1)}"></label>
      <label data-key="align"><span>Position</span><select>${option("left", "Starts here")}${option("center", "Centered")}${option("right", "Ends here")}</select></label>`;
  }

  private changed(input: HTMLInputElement): void {
    const key = input.closest<HTMLElement>("[data-key]")?.dataset.key;
    const index = [...this.sheet.selection.shapes][0];
    if (!key || index === undefined) return;
    const { symbol } = this.sheet;
    const value = input.value.trim();
    const size = Number(value);
    const problem = key === "text" && !value ? "Type some text, or delete it with Del." : key === "size" && !(size >= 0.3 && size <= 10) ? "The size should be a number from 0.3 to 10." : undefined;
    input.classList.toggle("wrong", problem !== undefined);
    if (problem) return this.say(problem);
    this.sheet.commit({ ...symbol, shapes: symbol.shapes.map((s, i) => (i === index ? ({ ...s, [key]: key === "size" ? size : value } as Shape) : s)) });
    this.say("Ready");
  }
}
