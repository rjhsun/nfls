/** The waveform viewer below the sheet: one row for each waveform or bus probe, in the probe's color. */
import { busPieces, isProbe, readBus, type Instance, type Radix, type SchematicDocument, type Trace, type Value } from "../src/index.ts";
import { escape } from "./draw.ts";
import type { Run } from "./run.ts";
import { cssColor, shownColor } from "./theme.ts";

const ROW = 30;
/** Space above and below a signal in its row, in pixels. */
const GAP = 7;
/** How much to show at first: six seconds at normal speed. */
const SPAN_SECONDS = 6;
const SHORTEST = 5;

/** What a run recorded. It stays until the next run of the same schematic. */
interface Recording {
  run: Run;
  /** How many ns fit in the window. */
  span: number;
  /** The moment at the right edge. Undefined while it follows the newest value. */
  right: number | undefined;
}

interface Row {
  label: string;
  color: string;
  radix: Radix;
  /** One for every bit, the highest first. Empty if nothing was recorded. */
  traces: Trace[];
}

export class Waves {
  hidden = false;

  private readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  /** The browser's own scroll bar, on an empty box that is as wide as the whole recording. */
  private readonly bar: HTMLElement;
  private barAt = 0;
  private readonly recordings = new WeakMap<SchematicDocument, Recording>();
  private doc: SchematicDocument | undefined;
  private rows: Row[] = [];
  private listed = "";
  /** Where the mouse is on the canvas, in pixels from its left edge. */
  private mouse: number | undefined;
  private drag: { x: number; right: number } | undefined;
  private readonly onMoment: (run: Run, time: number | undefined) => void;

  /** `onMoment` gets the time at the mouse, or undefined while it is somewhere else. */
  constructor(el: HTMLElement, hide: () => void, onMoment: (run: Run, time: number | undefined) => void) {
    this.onMoment = onMoment;
    this.el = el;
    el.innerHTML = `<h2><b>Waveforms</b><span></span><button data-do="in">Zoom in</button><button data-do="out">Zoom out</button><button data-do="all">Whole run</button><button data-do="latest">Latest</button><button data-do="hide">Hide</button></h2>
      <div class="wrows"><div class="wnames"></div><canvas></canvas></div><div class="wscroll" tabindex="-1"><div></div></div>`;
    this.bar = el.querySelector(".wscroll")!;
    this.bar.addEventListener("scroll", () => {
      const r = this.recording;
      const { scrollLeft, scrollWidth, clientWidth } = this.bar;
      // It also moves when this program puts it in its place.
      if (r && Math.abs(scrollLeft - this.barAt) > 1) this.set(r.span, r.span + (scrollLeft / (scrollWidth - clientWidth)) * (this.now - r.span));
    });
    this.canvas = el.querySelector("canvas")!;
    const actions: Record<string, () => void> = {
      in: () => this.zoom(0.5),
      out: () => this.zoom(2),
      all: () => this.set(this.now, undefined),
      latest: () => this.recording && this.set(this.recording.span, undefined),
      hide,
    };
    el.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>("[data-do]");
      if (!button) return;
      button.blur();
      actions[button.dataset.do!]!();
    });
    this.listen();
  }

  private get recording(): Recording | undefined {
    return this.doc && this.recordings.get(this.doc);
  }
  private get now(): number {
    return this.recording?.run.sim.time ?? 0;
  }

  /** Starts a new recording. The zoom stays as it was in the last one. */
  record(doc: SchematicDocument, run: Run): void {
    const last = this.recordings.get(doc);
    const same = last && last.run.normal === run.normal;
    this.recordings.set(doc, { run, span: same ? last.span : run.normal * SPAN_SECONDS, right: undefined });
  }

  /** Brings the list of signals up to date with a document. */
  show(doc: SchematicDocument, allowed: boolean): void {
    this.doc = doc;
    this.rows = this.findRows(doc);
    this.el.hidden = this.hidden || !allowed || this.rows.length === 0;
    if (this.el.hidden) return;
    const names = this.rows.map((r) => `<div style="color:${escape(r.color)}"><span title="${escape(r.label)}">${escape(r.label)}</span><b></b></div>`).join("");
    if (names !== this.listed) this.el.querySelector(".wnames")!.innerHTML = this.listed = names;
    this.el.querySelector("h2 span")!.textContent = this.recording ? "" : "Press Run to record.";
    this.el.querySelectorAll<HTMLButtonElement>("[data-do]:not([data-do=hide])").forEach((b) => (b.disabled = !this.recording));
    this.draw();
  }

  /** The probes on the sheet from top to bottom, and then the ones inside other components. */
  private findRows(doc: SchematicDocument): Row[] {
    const { run } = this.recordings.get(doc) ?? {};
    const own = doc.schematic.instances.filter((i) => isProbe(i.of)).sort((a, b) => a.y - b.y || a.x - b.x);
    const recorded = run?.probes ?? [];
    const row = (label: string, { color, radix }: Instance["params"]): Row => (
      { label, color: shownColor(String(color)), radix: (radix ?? "Hexadecimal") as Radix, traces: recorded.find((p) => p.path === label)?.traces ?? [] }
    );
    return [...own.map((i) => row(i.id, i.params)), ...recorded.filter((p) => p.path.includes("/")).map((p) => row(p.path, p.params))];
  }

  // ---- Moving through time

  private set(span: number, right: number | undefined): void {
    const r = this.recording;
    if (!r) return;
    const longest = Math.max(this.now, r.run.normal * SPAN_SECONDS);
    r.span = Math.max(SHORTEST, Math.min(longest, span));
    // At the newest end it goes back to following.
    r.right = right === undefined || right >= this.now ? undefined : Math.max(right, Math.min(r.span, this.now));
    this.draw();
  }

  private view(r: Recording): { from: number; to: number } {
    const to = r.right ?? Math.max(this.now, r.span);
    return { from: to - r.span, to };
  }

  /** Zooms around the mouse, or around the newest value while that is being followed. */
  private zoom(factor: number, x?: number): void {
    const r = this.recording;
    if (!r) return;
    const { from, to } = this.view(r);
    const share = x === undefined ? 0.5 : x / this.canvas.clientWidth;
    const longest = Math.max(this.now, r.run.normal * SPAN_SECONDS);
    const span = Math.max(SHORTEST, Math.min(longest, r.span * factor));
    // A click on a button while following keeps following. The wheel keeps the place under the mouse.
    if (r.right === undefined && (x === undefined || to > this.now)) return this.set(span, undefined);
    this.set(span, from + r.span * share + span * (1 - share));
  }

  private listen(): void {
    const { canvas } = this;
    const at = (e: MouseEvent) => e.clientX - canvas.getBoundingClientRect().left;
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = this.recording;
      if (!r) return;
      const sideways = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
      if (sideways) this.set(r.span, this.view(r).to + (sideways / canvas.clientWidth) * r.span);
      else this.zoom(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * 0.002), at(e));
    }, { passive: false });
    canvas.addEventListener("pointerdown", (e) => {
      const r = this.recording;
      if (!r || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, right: this.view(r).to };
    });
    canvas.addEventListener("pointermove", (e) => {
      this.mouse = at(e);
      const r = this.recording;
      if (this.drag && r && e.clientX !== this.drag.x) this.set(r.span, this.drag.right - ((e.clientX - this.drag.x) / canvas.clientWidth) * r.span);
      else this.draw();
    });
    const end = () => (this.drag = undefined);
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("pointerleave", () => {
      this.mouse = undefined;
      this.draw();
    });
    new ResizeObserver(() => this.draw()).observe(this.el);
  }

  // ---- Drawing

  /** Draws everything again. Call this for every frame of a run. */
  draw(): void {
    if (this.el.hidden) return;
    const { canvas, rows } = this;
    const width = canvas.clientWidth;
    const height = rows.length * ROW;
    const scale = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
    if (canvas.width !== w || canvas.height !== h) {
      [canvas.width, canvas.height] = [w, h];
      canvas.style.height = `${height}px`;
    }
    const c = canvas.getContext("2d")!;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, width, height);
    const line = (color: string, x1: number, y1: number, x2: number, y2: number) => {
      c.strokeStyle = color;
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
    };
    c.lineWidth = 1;
    const r = this.recording;
    const [gridColor, rowColor] = [cssColor("--time"), cssColor("--row")];
    if (r && width > 0) this.drawGrid(r, width, (x) => line(gridColor, x, 0, x, height));
    rows.forEach((_, i) => i > 0 && line(rowColor, 0, i * ROW + 0.5, width, i * ROW + 0.5));
    const values = this.el.querySelectorAll<HTMLElement>(".wnames b");
    this.placeBar(r);
    if (!r || width <= 0) return values.forEach((v) => (v.textContent = ""));

    const { from } = this.view(r);
    const perPixel = r.span / width;
    const x = (t: number) => (t - from) / perPixel;
    rows.forEach((row, i) => row.traces.length > 0 && drawRow(c, row, i * ROW, from, Math.min(from + r.span, this.now), perPixel, x));

    const cursor = this.mouse === undefined ? undefined : from + this.mouse * perPixel;
    if (this.mouse !== undefined) {
      c.setLineDash([4, 3]);
      line(cssColor("--dim"), Math.round(this.mouse) + 0.5, 0, Math.round(this.mouse) + 0.5, height);
      c.setLineDash([]);
    }
    this.onMoment(r.run, cursor !== undefined && cursor >= 0 && cursor <= this.now ? cursor : undefined);
    // Without the mouse on the waveforms, the newest values are shown.
    rows.forEach((row, i) => {
      const bits = cursor !== undefined && cursor > this.now ? [] : row.traces.map((trace) => trace.at(cursor ?? this.now));
      const text = bits.includes(undefined) ? "" : readBus(bits as Value[], row.radix);
      if (values[i]!.textContent !== text) values[i]!.textContent = values[i]!.title = text;
    });
  }

  private placeBar(r: Recording | undefined): void {
    const { bar } = this;
    const longer = r ? Math.max(1, this.now / r.span) : 1;
    // Browsers don't allow boxes of any width. The bar is small enough then anyway.
    (bar.firstElementChild as HTMLElement).style.width = `${Math.min(longer * 100, 100_000)}%`;
    if (r && longer > 1) bar.scrollLeft = ((this.view(r).to - r.span) / (this.now - r.span)) * (bar.scrollWidth - bar.clientWidth);
    this.barAt = bar.scrollLeft;
  }

  /** Plain gridlines, at whole periods of the fastest pulse input where there is one. */
  private drawGrid(r: Recording, width: number, line: (x: number) => void): void {
    const { from, to } = this.view(r);
    const enough = (40 / width) * r.span;
    let step = r.run.period ?? 10;
    while (step < enough) step *= 2;
    while (step / 2 >= enough) step /= 2;
    for (let i = Math.max(0, Math.ceil(from / step)); i * step <= to; i++) line(Math.round(((i * step - from) / r.span) * width) + 0.5);
  }
}

function drawRow(c: CanvasRenderingContext2D, { traces, color, radix }: Row, top: number, from: number, to: number, perPixel: number, x: (t: number) => number): void {
  const [high, low] = [top + GAP + 0.5, top + ROW - GAP + 0.5];
  const middle = (high + low) / 2;
  const unknown = cssColor("--undecided");
  c.font = "11.5px system-ui, sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.strokeStyle = c.fillStyle = color;
  c.lineWidth = 1.5;
  // The line of a single wire goes on from one piece to the next.
  const line = new Path2D();
  let before: number | undefined;
  for (const { from: a, to: b, value } of busPieces(traces, from, to, 2 * perPixel)) {
    const [x1, x2] = [x(a), x(b)];
    const last = before;
    before = undefined;
    if (value === "busy") {
      // It changed too often to draw every change.
      c.globalAlpha = 0.45;
      c.fillRect(x1, high, Math.max(1, x2 - x1), low - high);
      c.globalAlpha = 1;
    } else if (value.every((v) => v === "Z")) {
      for (let q = x1; q < x2; q += 7) {
        line.moveTo(q, middle);
        line.lineTo(Math.min(x2, q + 4), middle);
      }
    } else if (value.length === 1 && value[0] !== "X") {
      before = value[0] === 1 ? high : low;
      if (last === undefined) line.moveTo(x1, before);
      else line.lineTo(x1, before);
      line.lineTo(x2, before);
    } else {
      const isBus = value.length > 1;
      if (value.some((v) => v === "X" || v === "Z")) {
        c.fillStyle = unknown;
        c.fill(box(x1, x2, isBus && a > from, isBus && b < to, true));
        c.fillStyle = color;
      }
      if (isBus) line.addPath(box(x1, x2, a > from, b < to, false));
      // A value that doesn't fit can still be read at the mouse.
      const text = x2 - x1 > 14 ? readBus(value, radix) : "";
      if (text && c.measureText(text).width + 8 < x2 - x1) c.fillText(text, (x1 + x2) / 2, middle + 0.5);
    }
  }
  c.stroke(line);

  /** The box around one value. An end is a point where the value changes, and open where the drawing stops. */
  function box(x1: number, x2: number, left: boolean, right: boolean, filled: boolean): Path2D {
    const path = new Path2D();
    const slope = Math.min(3, (x2 - x1) / 2);
    for (const y of [high, low]) {
      path.moveTo(x1, middle);
      if (filled && !left) path.lineTo(x1, y);
      path[left || filled ? "lineTo" : "moveTo"](x1 + (left ? slope : 0), y);
      path.lineTo(x2 - (right ? slope : 0), y);
      if (right || filled) path.lineTo(x2, middle);
    }
    return path;
  }
}
