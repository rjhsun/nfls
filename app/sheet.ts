/** The drawing area: shows the open schematic and turns mouse actions into changes. */
import {
  addWire, around, BUILTIN_LIBRARY, connectsMore, copySelection, deleteSelection, EMPTY, insert, instanceBounds, looseEndAt, moveAll, moveSelection, moveWireEnd, moveWirePiece,
  nearestOnPath, newInstance, noSelection, onPath, placedPins, routeWire, samePoint, selectionSize, shift, simplify, surroundings,
  type Direction, type Edited, type Find, type Motion, type NetLabel, type Point, type SchematicDocument, type SchematicView, type Selection,
} from "../src/index.ts";
import { drawSchematic, drawWire, GRID, labelBox, labelRun } from "./draw.ts";
import { paint, paintPast, type Painter } from "./paint.ts";
import type { Run } from "./run.ts";
import { shownColor } from "./theme.ts";
import { Viewport } from "./viewport.ts";

export type Tool = "select" | "wire" | "label" | "place";

type Drag =
  | { kind: "band"; from: Point; before: Selection }
  | { kind: "wire"; from: Point }
  | { kind: "move"; from: Point; before: SchematicView; selection: Selection; piece?: { wire: number; index: number }; end?: { wire: number; end: "first" | "last"; at: Point }; result?: Edited; at?: Point };

/** What sheet actions report back to the rest of the page. */
export interface SheetEvents {
  status(text: string): void;
  /** The schematic, the selection or the tool changed. */
  change(): void;
  mouse(at: Point): void;
  open(ref: string): void;
  label(done: (name: string) => void): void;
  /** While running, a part was double-clicked to look inside. */
  enter(path: string): void;
}

export class Sheet extends Viewport {
  doc: SchematicDocument | undefined;
  selection: Selection = noSelection();
  tool: Tool = "select";
  /** Colors wires and transistors by value while running. */
  showValues = false;
  /** Set while the simulation runs. The schematic can't be changed then. */
  run: Run | undefined;

  private readonly find: Find;
  private readonly events: SheetEvents;
  private drag: Drag | undefined;
  /** Parts being placed or pasted, drawn at the mouse. Their middle is at 0, 0. */
  private ghost: SchematicView | undefined;
  /** Corners of the wire being drawn. The last piece follows the mouse. */
  private wip: { points: Point[]; leave: Direction | undefined } | undefined;
  clipboard: SchematicView | undefined;
  private painter: Painter | undefined;
  /** Shows lamps and bus decoders as they were during the last run. */
  private pastPainter: ((time: number | undefined) => void) | undefined;

  constructor(svg: SVGSVGElement, find: Find, events: SheetEvents) {
    super(svg, 1.5);
    this.find = find;
    this.events = events;
  }

  protected get active(): boolean {
    return this.doc !== undefined;
  }

  // ---- Showing

  show(doc: SchematicDocument): void {
    this.doc = doc;
    this.cancel();
    this.selection = noSelection();
    this.look(doc);
  }

  /** Starts or stops showing a simulation, or shows another part of it. */
  showRun(run: Run | undefined): void {
    this.cancel();
    this.run = run;
    if (run) this.selection = noSelection();
    this.look(run && run.path !== "" ? run.scope : this.doc!);
  }

  /** The schematic on screen. */
  private get shown(): SchematicView {
    return this.run?.scope.component.schematic ?? this.doc!.schematic;
  }

  draw(): void {
    if (!this.doc) return;
    const moving = this.drag?.kind === "move" ? this.drag.result : undefined;
    const schematic = moving?.schematic ?? this.shown;
    this.scene.innerHTML = drawSchematic(schematic, moving?.selection ?? this.selection, this.find, shownColor);
    this.painter = this.run && paint(this.scene, this.run, this.find);
    this.pastPainter = undefined;
    this.repaint();
    this.drawOverlay();
    this.drawView();
  }

  /** Shows the values of this moment without drawing everything again. */
  repaint(): void {
    this.painter?.(this.showValues);
  }

  /** After a run, shows a moment of it, or nothing if there is no time. The circuit has to be the same still. */
  showMoment(run: Run, time: number | undefined): void {
    if (this.run || run.scope.component !== this.doc?.component) return;
    if (time !== undefined) this.pastPainter ??= paintPast(this.scene, run, this.find);
    this.pastPainter?.(time);
  }

  private drawOverlay(): void {
    let out = "";
    if (this.ghost) out += `<g class="ghost">${drawSchematic(this.ghostAtMouse(), noSelection(), this.find, shownColor)}</g>`;
    if (this.wip) out += drawWire(this.wipPath(this.target()));
    if (this.drag?.kind === "band") {
      const [[ax, ay], [bx, by]] = [this.drag.from, this.mouse];
      out += `<rect class="band" x="${Math.min(ax, bx) * GRID}" y="${Math.min(ay, by) * GRID}" width="${Math.abs(ax - bx) * GRID}" height="${Math.abs(ay - by) * GRID}"/>`;
    }
    if (!this.run && (!this.drag || this.drag.kind === "wire")) {
      const pin = this.tool === "select" || this.tool === "wire" ? this.pinAt(this.mouse) : undefined;
      const at = pin?.at ?? (this.tool === "select" ? this.looseEnd()?.at : undefined);
      if (at) out += `<circle class="hov" cx="${at[0] * GRID}" cy="${at[1] * GRID}" r="4"/>`;
    }
    if (this.drag?.kind === "move" && this.drag.end && this.drag.at) {
      const { at, ends } = this.target(this.drag.end.wire);
      if (ends) out += `<circle class="hov" cx="${at[0] * GRID}" cy="${at[1] * GRID}" r="4"/>`;
    }
    this.overlay.innerHTML = out;
  }

  protected extent() {
    const { instances, wires, labels } = this.shown;
    const boxes = [
      ...instances.map((i) => instanceBounds(i, this.find)),
      ...wires.flatMap((w) => w.points.map(([x, y]) => [x, y, x, y] as const)),
      ...labels.map((l) => labelBox(l, wires)),
    ];
    const xs = boxes.flatMap((b) => [b[0], b[2]]);
    const ys = boxes.flatMap((b) => [b[1] - 1, b[3]]);
    return boxes.length ? ([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const) : undefined;
  }

  // ---- Commands

  setTool(tool: "select" | "wire" | "label"): void {
    this.cancel();
    this.tool = tool;
    this.svg.style.cursor = tool === "select" ? "" : "crosshair";
    if (tool === "wire") this.events.status("Wire: click a pin or a wire to start, click to add corners. Esc cancels.");
    else if (tool === "label") this.events.status("Click a wire to name it. Wires with the same name are connected.");
    else this.events.status("Ready");
    this.changed();
  }

  /** Stops whatever is going on, without changing the schematic. Returns false if nothing was. */
  cancel(): boolean {
    const busy = this.ghost !== undefined || this.wip !== undefined || this.drag !== undefined || this.tool !== "select";
    this.ghost = this.wip = this.drag = undefined;
    this.tool = "select";
    this.svg.style.cursor = "";
    return busy;
  }

  escape(): void {
    if (this.wip && this.tool === "wire") this.wip = undefined;
    else if (!this.cancel()) this.selection = noSelection();
    this.events.status("Ready");
    this.changed();
  }

  /** Starts placing a part. It follows the mouse until the next click. */
  startPlacing(of: string): void {
    if (!this.doc) return;
    const inst = newInstance(of, this.doc.schematic);
    this.hold({ ...EMPTY, instances: [inst] });
    this.events.status("Click to place it. Shift+click to place several. Press R to rotate, M to mirror or Esc to cancel.");
  }

  private hold(s: SchematicView): void {
    this.cancel();
    const xs: number[] = [];
    const ys: number[] = [];
    for (const i of s.instances) {
      const b = instanceBounds(i, this.find);
      xs.push(b[0], b[2]);
      ys.push(b[1], b[3]);
    }
    for (const p of [...s.wires.flatMap((w) => w.points), ...s.labels.map((l): Point => [l.x, l.y])]) {
      xs.push(p[0]);
      ys.push(p[1]);
    }
    const middle = (v: number[]) => Math.round((Math.min(...v) + Math.max(...v)) / 2);
    this.ghost = moveAll(shift(-middle(xs), -middle(ys)), s);
    this.tool = "place";
    this.svg.style.cursor = "crosshair";
    this.changed();
  }

  private ghostAtMouse(): SchematicView {
    const [x, y] = this.snapped();
    return moveAll(shift(x, y), this.ghost!);
  }

  /** Puts down what is being placed. */
  drop(again = false): void {
    if (!this.ghost || !this.doc) return;
    const { schematic, selection } = insert(this.doc.schematic, this.ghostAtMouse(), this.find);
    const one = this.ghost.instances.length === 1 && this.ghost.wires.length === 0 ? this.ghost.instances[0] : undefined;
    this.doc.edit(schematic);
    if (again) {
      // The next copy gets its own name and probe color.
      if (one) this.ghost = { ...this.ghost, instances: [{ ...one, params: newInstance(one.of, schematic).params }] };
    } else {
      this.cancel();
      this.selection = selection;
      this.events.status("Ready");
    }
    this.changed();
  }

  get isPlacing(): boolean {
    return this.ghost !== undefined;
  }

  turn(how: { rot?: 90; mirror?: true }): void {
    if (this.ghost) {
      this.ghost = moveAll(around([0, 0], how), this.ghost);
      return this.drawOverlay();
    }
    const { parts } = this.selection;
    if (!this.doc || this.drag) return;
    if (parts.size === 0) return this.events.status("Select a part first.");
    const boxes = this.doc.schematic.instances.filter((i) => parts.has(i.id));
    // One part turns around its own origin, so turning it four times brings it back exactly.
    let middle: Point = [boxes[0]!.x, boxes[0]!.y];
    if (boxes.length > 1) {
      const b = boxes.map((i) => instanceBounds(i, this.find));
      middle = [
        Math.round((Math.min(...b.map((q) => q[0])) + Math.max(...b.map((q) => q[2]))) / 2),
        Math.round((Math.min(...b.map((q) => q[1])) + Math.max(...b.map((q) => q[3]))) / 2),
      ];
    }
    this.move(around(middle, how));
  }

  move(m: Motion): void {
    if (this.doc && selectionSize(this.selection) > 0) this.commit(moveSelection(this.doc.schematic, this.selection, m, this.find));
  }

  /** `meant` says how many things the change is supposed to connect. */
  private commit({ schematic, selection }: Edited, meant = 0): void {
    const before = this.doc!.schematic;
    this.doc!.edit(schematic);
    this.selection = selection;
    if (connectsMore(before, schematic, this.find, meant)) this.events.status("That move also connected separate wires. Press Ctrl+Z to undo it.");
    this.changed();
  }

  delete(): void {
    if (!this.doc || selectionSize(this.selection) === 0) return;
    this.doc.edit(deleteSelection(this.doc.schematic, this.selection, this.find));
    this.selection = noSelection();
    this.changed();
  }

  copy(): boolean {
    if (!this.doc || selectionSize(this.selection) === 0) return false;
    this.clipboard = copySelection(this.doc.schematic, this.selection);
    return true;
  }

  paste(): void {
    if (this.clipboard) this.hold(this.clipboard);
    else this.events.status("Copy something first.");
  }

  selectAll(): void {
    if (!this.doc) return;
    const { instances, wires, labels } = this.doc.schematic;
    this.cancel();
    this.selection = { parts: new Set(instances.map((i) => i.id)), wires: new Set(wires.keys()), labels: new Set(labels.keys()) };
    this.changed();
  }

  undo(): void {
    this.step(() => this.doc!.undo());
  }
  redo(): void {
    this.step(() => this.doc!.redo());
  }
  private step(f: () => void): void {
    if (!this.doc) return;
    this.cancel();
    f();
    const ids = new Set(this.doc.schematic.instances.map((i) => i.id));
    this.selection = { ...noSelection(), parts: new Set([...this.selection.parts].filter((p) => ids.has(p))) };
    this.changed();
  }

  /** Redraws and tells the rest of the page. */
  changed(): void {
    this.draw();
    this.events.change();
  }

  // ---- Finding things

  private pinAt([x, y]: Point) {
    if (!this.doc) return undefined;
    return placedPins(this.doc.schematic.instances, this.find).find((p) => Math.hypot(p.at[0] - x, p.at[1] - y) < 0.6);
  }

  /** The loose end of a wire at the mouse. Dragging it changes only that wire, so not while more is selected with it. */
  private looseEnd() {
    const { schematic } = this.doc!;
    const end = this.labelAt(this.mouse) < 0 ? looseEndAt(schematic, this.mouse, this.find) : undefined;
    return end && !(this.selection.wires.has(end.wire) && selectionSize(this.selection) > 1) ? end : undefined;
  }

  private wireAt(p: Point): number {
    let best = -1;
    let distance = 0.5;
    this.doc?.schematic.wires.forEach((w, i) => {
      const q = nearestOnPath(p, w.points);
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < distance) [best, distance] = [i, d];
    });
    return best;
  }

  private partAt([x, y]: Point): string | undefined {
    return this.shown.instances.findLast((i) => {
      const [x1, y1, x2, y2] = instanceBounds(i, this.find);
      return x >= x1 - 0.2 && x <= x2 + 0.2 && y >= y1 - 0.2 && y <= y2 + 0.2;
    })?.id;
  }

  private labelAt([x, y]: Point): number {
    return (
      this.doc?.schematic.labels.findLastIndex((l) => {
        const [x1, y1, x2, y2] = labelBox(l, this.doc!.schematic.wires);
        // The strip along the wire belongs to the wire.
        const level = labelRun(l, this.doc!.schematic.wires) === "right";
        return x >= x1 && x <= x2 - (level ? 0 : 0.2) && y >= y1 && y <= y2 - (level ? 0.2 : 0);
      }) ?? -1
    );
  }

  /** Where a wire would end if the mouse were clicked now. `own` is a wire that doesn't count. */
  private target(own?: number): { at: Point; direction?: Direction; ends: boolean } {
    const pin = this.pinAt(this.mouse);
    if (pin) return { at: pin.at, direction: pin.direction, ends: true };
    const at = this.snapped();
    return { at, ends: this.doc!.schematic.wires.some((w, i) => i !== own && onPath(at, w.points)) };
  }

  private wipPath(to: { at: Point; direction?: Direction }): Point[] {
    const { points, leave } = this.wip!;
    const last = points.at(-1)!;
    return simplify([...points, ...routeWire(last, to.at, surroundings(this.doc!.schematic, this.find), points.length === 1 ? leave : undefined, to.direction)]);
  }

  // ---- Mouse

  protected down(e: PointerEvent): void {
    if (this.run) {
      const part = this.partAt(this.mouse);
      const toggle = part === undefined ? undefined : this.run.toggleOf(part);
      if (toggle !== undefined) return this.run.toggle(toggle);
      // Nothing can be selected now, so the left button moves the sheet as well.
      return this.startPanning(e);
    }
    if (this.ghost) return this.drop(e.shiftKey);
    if (this.tool === "label") return this.addLabel();
    if (this.wip) return this.clickWire();

    this.svg.setPointerCapture(e.pointerId);
    const pin = this.pinAt(this.mouse);
    if (this.tool === "wire" || (pin && !e.shiftKey)) {
      const start = pin?.at ?? this.snapped();
      this.wip = { points: [start], leave: pin?.direction };
      this.drag = { kind: "wire", from: start };
      this.events.status("Click a pin or wire to finish. Click empty space to add a corner. Press Esc to cancel.");
      return this.draw();
    }
    this.press(e.shiftKey);
  }

  /** The mouse went down on something, or on nothing, with the select tool. */
  private press(add: boolean): void {
    const { schematic } = this.doc!;
    const sel = this.selection;
    const label = this.labelAt(this.mouse);
    const end = add ? undefined : this.looseEnd();
    const part = label < 0 && !end ? this.partAt(this.mouse) : undefined;
    const wire = end?.wire ?? (label < 0 && part === undefined ? this.wireAt(this.mouse) : -1);
    if (label < 0 && part === undefined && wire < 0) {
      this.drag = { kind: "band", from: this.mouse, before: add ? sel : noSelection() };
      if (!add) this.selection = noSelection();
      return this.changed();
    }
    const [set, item] = (label >= 0 ? [sel.labels, label] : part !== undefined ? [sel.parts, part] : [sel.wires, wire]) as [Set<unknown>, unknown];
    if (add) {
      if (!set.delete(item)) set.add(item);
      return this.changed();
    }
    if (!set.has(item)) {
      this.selection = { ...noSelection(), ...(label >= 0 ? { labels: new Set([label]) } : part !== undefined ? { parts: new Set([part]) } : { wires: new Set([wire]) }) };
    }
    const drag: Drag = { kind: "move", from: this.snapped(), before: schematic, selection: this.selection };
    if (end) drag.end = end;
    else if (wire >= 0 && selectionSize(this.selection) === 1) {
      // A wire on its own is reshaped by dragging one of its straight pieces.
      const { points } = schematic.wires[wire]!;
      const near = (i: number) => {
        const q = nearestOnPath(this.mouse, [points[i]!, points[i + 1]!]);
        return Math.hypot(q[0] - this.mouse[0], q[1] - this.mouse[1]);
      };
      let index = 0;
      for (let i = 1; i < points.length - 1; i++) if (near(i) < near(index)) index = i;
      drag.piece = { wire, index };
    }
    this.drag = drag;
    this.changed();
  }

  protected moved(): void {
    this.events.mouse(this.snapped());
    const { drag } = this;
    if (drag?.kind === "move") {
      const at = drag.end ? this.target().at : this.snapped();
      // Working out the wires again is slow, and nothing changes until the next grid point.
      if (drag.at && samePoint(at, drag.at)) return;
      drag.at = at;
      const [dx, dy] = [at[0] - drag.from[0], at[1] - drag.from[1]];
      if (drag.end) drag.result = samePoint(at, drag.end.at) ? undefined : moveWireEnd(drag.before, drag.end.wire, drag.end.end, at, this.find);
      else if (dx === 0 && dy === 0) drag.result = undefined;
      else if (drag.piece) {
        const points = drag.before.wires[drag.piece.wire]!.points;
        const horizontal = points[drag.piece.index]![1] === points[drag.piece.index + 1]![1];
        drag.result = moveWirePiece(drag.before, drag.piece.wire, drag.piece.index, horizontal ? dy : dx, this.find);
      } else drag.result = moveSelection(drag.before, drag.selection, shift(dx, dy), this.find);
      return this.draw();
    }
    if (this.run) {
      const part = this.partAt(this.mouse);
      this.svg.style.cursor = part !== undefined && this.run.toggleOf(part) !== undefined ? "pointer" : "";
      return;
    }
    this.drawOverlay();
  }

  protected interrupted(): void {
    this.drag = undefined;
    this.draw();
  }

  protected up(): void {
    const { drag } = this;
    this.drag = undefined;
    if (!drag || !this.doc || this.run) return;
    if (drag.kind === "move" && drag.result) return this.commit(drag.result, drag.end ? 1 : 0);
    if (drag.kind === "band") {
      this.selection = this.inBand(drag.from, this.mouse, drag.before);
      return this.changed();
    }
    // Dragging from a pin and letting go finishes the wire. A plain click leaves it following the mouse.
    if (drag.kind === "wire" && this.wip && !samePoint(this.target().at, drag.from)) this.finishWire();
    this.drawOverlay();
  }

  private inBand(a: Point, b: Point, start: Selection): Selection {
    const [x1, x2] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
    const [y1, y2] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    const inside = (x: number, y: number) => x >= x1 && x <= x2 && y >= y1 && y <= y2;
    const { instances, wires, labels } = this.doc!.schematic;
    const result: Selection = { parts: new Set(start.parts), wires: new Set(start.wires), labels: new Set(start.labels) };
    for (const i of instances) {
      const box = instanceBounds(i, this.find);
      if (inside(box[0], box[1]) && inside(box[2], box[3])) result.parts.add(i.id);
    }
    wires.forEach((w, i) => w.points.every(([x, y]) => inside(x, y)) && result.wires.add(i));
    labels.forEach((l, i) => inside(l.x, l.y) && result.labels.add(i));
    return result;
  }

  private clickWire(): void {
    const target = this.target();
    const last = this.wip!.points.at(-1)!;
    if (target.ends || samePoint(target.at, last)) return this.finishWire();
    this.wip!.points = this.wipPath(target);
    this.drawOverlay();
  }

  private finishWire(): void {
    const target = this.target();
    const points = this.wipPath(target);
    this.wip = undefined;
    if (points.length > 1) this.doc!.edit(addWire(this.doc!.schematic, points, this.find));
    this.events.status("Ready");
    this.changed();
  }

  private addLabel(): void {
    const wire = this.wireAt(this.mouse);
    const pin = this.pinAt(this.mouse);
    if (wire < 0 && !pin) return this.events.status("A label has to be on a wire or a pin.");
    const near = pin?.at ?? nearestOnPath(this.mouse, this.doc!.schematic.wires[wire]!.points);
    const at: Point = [Math.round(near[0]) + 0, Math.round(near[1]) + 0];
    this.events.label((name) => {
      const label: NetLabel = { net: name, x: at[0], y: at[1] };
      const { schematic } = this.doc!;
      this.doc!.edit({ ...schematic, labels: [...schematic.labels, label] });
      this.setTool("select");
      this.selection = { ...noSelection(), labels: new Set([schematic.labels.length]) };
      this.changed();
    });
  }

  protected doubleClick(): void {
    const part = this.shown.instances.find((i) => i.id === this.partAt(this.mouse));
    if (this.run) {
      if (part && !part.of.startsWith(`${BUILTIN_LIBRARY}/`)) this.events.enter(this.run.pathOf(part.id));
      return;
    }
    if (!part || this.pinAt(this.mouse) || this.tool !== "select") return;
    if (part.of.startsWith(`${BUILTIN_LIBRARY}/`)) this.events.status("This part is built in and has no schematic.");
    else this.events.open(part.of);
  }
}
