/** The symbol view: draws a component's symbol and turns mouse actions into changes. */
import {
  addShape, arcThrough, deleteShapes, distanceTo, handles, isInside, isVisible, moveHandle, moveInSymbol, nothingSelected, outline, pinsOverlap, rectBetween, samePoint,
  type Point, type SchematicDocument, type Shape, type SymbolSelection, type SymbolView,
} from "../src/index.ts";
import { drawSymbolView, GRID } from "./draw.ts";
import { Viewport } from "./viewport.ts";

export type SymbolTool = "select" | "line" | "rect" | "circle" | "arc" | "text";

type Drag =
  | { kind: "band"; from: Point; before: SymbolSelection }
  /** `result` is the symbol as it would be if the mouse were let go now. */
  | { kind: "move"; from: Point; before: SymbolView; result?: SymbolView }
  | { kind: "handle"; shape: number; handle: number; before: SymbolView; result?: SymbolView };

export interface SymbolEvents {
  status(text: string): void;
  change(): void;
  mouse(at: Point): void;
  text(done: (text: string) => void): void;
  /** A pin was moved. */
  pinsMoved(): void;
}

const HELP: Record<SymbolTool, string> = {
  select: "Ready",
  line: "Line: click for each corner. Click the last point again to finish.",
  rect: "Box: drag from one corner to the other.",
  circle: "Circle: drag from the middle outwards.",
  arc: "Arc: click where it starts, where it ends, and then a point in between.",
  text: "Text: click where it should go.",
};

export class SymbolSheet extends Viewport {
  doc: SchematicDocument | undefined;
  selection: SymbolSelection = nothingSelected();
  tool: SymbolTool = "select";

  private readonly events: SymbolEvents;
  private drag: Drag | undefined;
  /** The mouse button went down on the sheet, and not on a button of the toolbar. */
  private pressed = false;
  /** Points of the shape being drawn. The last one follows the mouse. */
  private wip: Point[] = [];

  constructor(svg: SVGSVGElement, events: SymbolEvents) {
    super(svg, 3);
    this.events = events;
  }

  protected get active(): boolean {
    return this.doc !== undefined;
  }
  get symbol(): SymbolView {
    return this.doc!.component.symbol;
  }
  /** Pins sit on the grid. Shapes may also sit halfway. */
  private get step(): number {
    return this.selection.pins.size ? 1 : 0.5;
  }

  // ---- Showing

  show(doc: SchematicDocument): void {
    this.cancel();
    if (doc !== this.doc) this.selection = nothingSelected();
    this.doc = doc;
    this.keepSelection();
    this.look(doc);
  }

  draw(): void {
    if (!this.doc) return;
    const symbol = (this.drag?.kind !== "band" && this.drag?.result) || this.symbol;
    this.scene.innerHTML = drawSymbolView(symbol, this.selection);
    this.drawOverlay();
    this.drawView();
  }

  private drawOverlay(): void {
    let out = "";
    const shape = this.unfinished();
    if (shape) out += `<g class="wip">${drawSymbolView({ shapes: [shape], pins: [] }, nothingSelected())}</g>`;
    if (this.drag?.kind === "band") {
      const box = rectBetween(this.drag.from, this.mouse);
      if (box.type === "rect") out += `<rect class="band" x="${box.x * GRID}" y="${box.y * GRID}" width="${box.w * GRID}" height="${box.h * GRID}"/>`;
    } else if (this.tool === "select") {
      const symbol = this.drag?.result ?? this.symbol;
      for (const [x, y] of this.grips(symbol)) out += `<rect class="grip" x="${x * GRID - 2.5}" y="${y * GRID - 2.5}" width="5" height="5"/>`;
    }
    this.overlay.innerHTML = out;
  }

  /** The points for reshaping the one shape that is selected. */
  private grips(symbol: SymbolView): Point[] {
    const { shapes, pins } = this.selection;
    return shapes.size === 1 && pins.size === 0 ? handles(symbol.shapes[[...shapes][0]!]!) : [];
  }

  protected extent() {
    const points = [...this.symbol.shapes.flatMap(outline), ...this.symbol.pins.map((p): Point => [p.x, p.y])];
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return points.length ? ([Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1] as const) : ([-6, -4, 14, 8] as const);
  }

  // ---- Commands

  setTool(tool: SymbolTool): void {
    this.cancel();
    this.tool = tool;
    this.svg.style.cursor = tool === "select" ? "" : "crosshair";
    if (tool !== "select") this.selection = nothingSelected();
    this.events.status(HELP[tool]);
    this.changed();
  }

  cancel(): boolean {
    const busy = this.wip.length > 0 || this.drag !== undefined || this.tool !== "select";
    this.wip = [];
    this.drag = undefined;
    this.tool = "select";
    this.svg.style.cursor = "";
    return busy;
  }

  escape(): void {
    if (this.wip.length) this.wip = [];
    else if (!this.cancel()) this.selection = nothingSelected();
    this.events.status(HELP[this.tool]);
    this.changed();
  }

  get hasSelection(): boolean {
    return this.selection.shapes.size + this.selection.pins.size > 0;
  }

  selectAll(): void {
    this.cancel();
    this.selection = { shapes: new Set(this.symbol.shapes.keys()), pins: new Set(this.symbol.pins.map((p) => p.name)) };
    this.changed();
  }

  move(dx: number, dy: number): void {
    if (this.hasSelection) this.commit(moveInSymbol(this.symbol, this.selection, dx * this.step, dy * this.step));
  }

  delete(): void {
    const { shapes, pins } = this.selection;
    if (pins.size) this.events.status("Delete the pin in the schematic to remove it here.");
    if (shapes.size === 0) return;
    this.selection = nothingSelected();
    this.commit(deleteShapes(this.symbol, shapes));
  }

  /** Makes a change that can be undone. */
  commit(symbol: SymbolView): void {
    if (pinsOverlap(symbol)) {
      this.events.status("Two pins can't be in the same place.");
      return this.draw();
    }
    const at = (s: SymbolView) => s.pins.map((p) => [p.name, p.x, p.y]).join();
    const moved = at(symbol) !== at(this.symbol);
    this.doc!.editSymbol(symbol);
    this.changed();
    if (moved) this.events.pinsMoved();
  }

  /** Call this after the symbol changed in another way, such as by an undo. */
  refresh(): void {
    this.cancel();
    this.keepSelection();
    this.draw();
  }

  private keepSelection(): void {
    if (!this.doc) return;
    const { shapes, pins } = this.symbol;
    this.selection = {
      shapes: new Set([...this.selection.shapes].filter((i) => i < shapes.length)),
      pins: new Set([...this.selection.pins].filter((n) => pins.some((p) => p.name === n))),
    };
  }

  private changed(): void {
    this.draw();
    this.events.change();
  }

  // ---- Finding things

  private pinAt([x, y]: Point): string | undefined {
    return this.symbol.pins.find((p) => Math.hypot(p.x - x, p.y - y) < 0.5)?.name;
  }

  /** The shape whose outline is nearest. The one drawn last wins, because it is on top. */
  private shapeAt(p: Point): number {
    let best = -1;
    let distance = 0.4;
    this.symbol.shapes.forEach((s, i) => {
      const d = distanceTo(s, p);
      if (d < 0.4 && d <= distance) [best, distance] = [i, d];
    });
    return best;
  }

  // ---- Drawing shapes

  private unfinished(): Shape | undefined {
    const { wip } = this;
    if (wip.length === 0) return undefined;
    const to = this.snapped(0.5);
    const [a, b] = wip as [Point, Point | undefined];
    let shape: Shape;
    if (this.tool === "rect") shape = rectBetween(a, to);
    else if (this.tool === "circle") shape = { type: "circle", x: a[0], y: a[1], r: Math.round(2 * Math.hypot(to[0] - a[0], to[1] - a[1])) / 2 };
    else if (this.tool === "arc" && b) shape = arcThrough(a, b, to);
    else shape = { type: "line", points: [...wip, to] };
    return isVisible(shape) ? shape : undefined;
  }

  private add(shape: Shape | undefined): void {
    this.wip = [];
    if (!shape || !isVisible(shape)) return this.changed();
    const { symbol, index } = addShape(this.symbol, shape);
    this.cancel();
    this.selection = { shapes: new Set([index]), pins: new Set() };
    this.events.status("Ready");
    this.commit(symbol);
  }

  /** One more point for the shape being drawn. */
  private point(): void {
    const at = this.snapped(0.5);
    const { tool, wip } = this;
    if (tool === "text") {
      this.events.text((text) => this.add({ type: "text", x: at[0], y: at[1], text, align: "center" }));
      return;
    }
    if (wip.length === 0) this.wip = [at];
    else if (tool === "rect" || tool === "circle") return this.add(this.unfinished());
    else if (tool === "arc") {
      if (wip.length === 2) return this.add(this.unfinished());
      if (!samePoint(at, wip[0]!)) this.wip = [...wip, at];
    } else {
      if (samePoint(at, wip.at(-1)!)) return this.add({ type: "line", points: wip });
      this.wip = [...wip, at];
      if (samePoint(at, wip[0]!)) return this.add({ type: "line", points: this.wip });
    }
    this.drawOverlay();
  }

  // ---- Mouse

  protected down(e: PointerEvent): void {
    this.svg.setPointerCapture(e.pointerId);
    this.pressed = true;
    if (this.tool !== "select") return this.point();
    const before = this.symbol;
    const grip = this.grips(before).findIndex((p) => Math.hypot(p[0] - this.mouse[0], p[1] - this.mouse[1]) < 0.4);
    if (grip >= 0 && !e.shiftKey) {
      this.drag = { kind: "handle", shape: [...this.selection.shapes][0]!, handle: grip, before };
      return;
    }
    const pin = this.pinAt(this.mouse);
    const shape = pin === undefined ? this.shapeAt(this.mouse) : -1;
    if (pin === undefined && shape < 0) {
      this.drag = { kind: "band", from: this.mouse, before: e.shiftKey ? this.selection : nothingSelected() };
      if (!e.shiftKey) this.selection = nothingSelected();
      return this.changed();
    }
    const has = pin !== undefined ? this.selection.pins.has(pin) : this.selection.shapes.has(shape);
    if (e.shiftKey) this.pick(pin, shape, !has);
    else {
      if (!has) {
        this.selection = nothingSelected();
        this.pick(pin, shape, true);
      }
      this.drag = { kind: "move", from: this.snapped(this.step), before };
    }
    this.changed();
  }

  private pick(pin: string | undefined, shape: number, on: boolean): void {
    const [shapes, pins] = [new Set(this.selection.shapes), new Set(this.selection.pins)];
    if (pin !== undefined) on ? pins.add(pin) : pins.delete(pin);
    else on ? shapes.add(shape) : shapes.delete(shape);
    this.selection = { shapes, pins };
  }

  protected moved(): void {
    this.events.mouse(this.snapped(0.5));
    const { drag } = this;
    if (drag?.kind === "move") {
      const [x, y] = this.snapped(this.step);
      const [dx, dy] = [x - drag.from[0], y - drag.from[1]];
      if (dx || dy) drag.result = moveInSymbol(drag.before, this.selection, dx, dy);
      else delete drag.result;
      return this.draw();
    }
    if (drag?.kind === "handle") {
      const old = drag.before.shapes[drag.shape]!;
      const shape = moveHandle(old, drag.handle, this.snapped(0.5));
      if (isVisible(shape)) drag.result = { ...drag.before, shapes: drag.before.shapes.map((s) => (s === old ? shape : s)) };
      return this.draw();
    }
    this.drawOverlay();
  }

  protected up(): void {
    const { drag, wip, pressed } = this;
    this.drag = undefined;
    this.pressed = false;
    // Dragging draws a whole shape at once. A plain click leaves it following the mouse.
    if (pressed && wip.length === 1 && this.tool !== "select" && this.tool !== "arc" && !samePoint(this.snapped(0.5), wip[0]!)) return this.add(this.unfinished());
    if (!drag) return;
    if (drag.kind !== "band") return drag.result ? this.commit(drag.result) : this.draw();
    const inside = (p: Point) => isInside(rectBetween(drag.from, this.mouse), p);
    const clicked = Math.hypot(this.mouse[0] - drag.from[0], this.mouse[1] - drag.from[1]) < 0.3;
    const { shapes, pins } = this.symbol;
    // A click inside a box selects it, although a drag that starts there selects what is in it.
    const found = clicked ? [shapes.findLastIndex((s) => isInside(s, this.mouse))].filter((i) => i >= 0) : [...shapes.keys()].filter((i) => outline(shapes[i]!).every(inside));
    this.selection = {
      shapes: new Set([...drag.before.shapes, ...found]),
      pins: new Set([...drag.before.pins, ...(clicked ? [] : pins.filter((p) => inside([p.x, p.y])).map((p) => p.name))]),
    };
    this.changed();
  }

  protected doubleClick(): void {
    // The two clicks have already ended the line.
  }

  protected interrupted(): void {
    this.drag = undefined;
    this.draw();
  }
}
