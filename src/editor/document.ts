/** An open component: its contents, its undo history, and where it is stored. */
import { generateSymbol } from "../model/symbol.ts";
import type { Component, ParamDef, SchematicView, SymbolView } from "../model/types.ts";
import { EMPTY, prepare, type Find } from "./edit.ts";
import { isGenerated, matchPins, pinList, renameTexts } from "./symbol-edit.ts";

const HISTORY_LIMIT = 200;

export class SchematicDocument {
  /** The library it is stored in, or undefined if it has never been saved. */
  library: string | undefined;
  /** The folder inside the library. */
  category = "";
  /** The text of its file when it was opened or last saved, to notice when someone else changes the file. */
  stored: string | undefined;
  private history: Component[];
  private position = 0;
  private saved: Component | undefined;

  constructor(component: Component, find: Find, library?: string) {
    const ready = { ...component, schematic: prepare(component.schematic ?? EMPTY, find) };
    this.history = [ready];
    this.library = library;
    if (library !== undefined) this.saved = ready;
  }

  static blank(name: string, find: Find): SchematicDocument {
    const doc = new SchematicDocument({ format: 1, name, symbol: { shapes: [], pins: [] }, schematic: EMPTY }, find);
    doc.saved = doc.component;
    return doc;
  }

  get component(): Component {
    return this.history[this.position]!;
  }
  get schematic(): SchematicView {
    return this.component.schematic!;
  }
  get name(): string {
    return this.component.name;
  }
  /** Its "library/component" reference, once it has one. */
  get ref(): string | undefined {
    return this.library === undefined ? undefined : `${this.library}/${this.name}`;
  }
  get changed(): boolean {
    return this.component !== this.saved;
  }
  get canUndo(): boolean {
    return this.position > 0;
  }
  get canRedo(): boolean {
    return this.position < this.history.length - 1;
  }

  /** Makes a change that can be undone. */
  edit(schematic: SchematicView): void {
    if (schematic === this.schematic) return;
    this.push(matchPins({ ...this.component, schematic }));
  }
  editSymbol(symbol: SymbolView): void {
    if (symbol !== this.component.symbol) this.push({ ...this.component, symbol });
  }

  /** Changes the component's own parameters, and the parts that use them. */
  editParams(params: ParamDef[], schematic = this.schematic): void {
    const { params: _, ...rest } = this.component;
    this.push({ ...rest, schematic, ...(params.length && { params }) });
  }

  private push(component: Component): void {
    this.history = [...this.history.slice(0, this.position + 1), component].slice(-HISTORY_LIMIT);
    this.position = this.history.length - 1;
  }

  undo(): void {
    if (this.canUndo) this.position--;
  }
  redo(): void {
    if (this.canRedo) this.position++;
  }

  /** The component as it should be written under a name. */
  asNamed(name: string): Component {
    const { component } = this;
    if (component.name === name) return component;
    const symbol = isGenerated(component.name, component.symbol)
      ? generateSymbol(name, pinList(component.symbol.pins))
      : { ...component.symbol, shapes: renameTexts(component.symbol.shapes, component.name, name) };
    return { ...component, name, symbol };
  }

  /**
   * Records that `from` was written to a library as `component`, under what may be a new name.
   * Changes made while it was being written stay, and still have to be saved.
   */
  markSaved(component: Component, library: string, category: string, from = this.component): void {
    if (component.name !== this.name) {
      // Undoing past a rename would bring the old name back, so history starts again here.
      this.history = from === this.component ? [component] : [component, this.asNamed(component.name)];
      this.position = this.history.length - 1;
    }
    this.library = library;
    this.category = category;
    this.saved = component;
  }

  markUnsaved(): void {
    this.saved = undefined;
  }
}
