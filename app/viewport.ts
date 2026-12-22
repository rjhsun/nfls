/** A drawing area with a grid that can be zoomed and moved. Both editors are built on it. */
import type { Point } from "../src/index.ts";
import { GRID } from "./draw.ts";

export abstract class Viewport {
  showGrid = true;
  /** False while another view is on screen instead. */
  visible = true;
  /** Where the mouse is, in grid units. */
  mouse: Point = [0, 0];

  protected readonly svg: SVGSVGElement;
  protected readonly scene: SVGGElement;
  protected readonly overlay: SVGGElement;
  private readonly world: SVGGElement;
  private zoom = 1;
  private pan: Point = [0, 0];
  /** True until the user zooms or moves after everything was fitted in. */
  private fitted = false;
  private panning: { x: number; y: number; pan: Point } | undefined;
  private readonly views = new WeakMap<object, { zoom: number; pan: Point; fitted: boolean }>();
  /** What is on screen, as a key for `views`. */
  private viewed: object | undefined;
  private readonly closest: number;

  /** `closest` is the zoom that fitting never goes past. */
  constructor(svg: SVGSVGElement, closest: number) {
    this.svg = svg;
    this.closest = closest;
    const id = `grid-${svg.id}`;
    const dots = [[0, 0], [GRID, 0], [0, GRID], [GRID, GRID]].map(([x, y]) => `<circle class="gdot" cx="${x}" cy="${y}" r=".9"/>`).join("");
    svg.innerHTML = `<defs><pattern id="${id}" width="${GRID}" height="${GRID}" patternUnits="userSpaceOnUse">${dots}</pattern></defs>
      <g><rect class="gridr" fill="url(#${id})"/><g></g><g></g></g>`;
    this.world = svg.querySelector("g")!;
    [this.scene, this.overlay] = [...this.world.querySelectorAll("g")] as [SVGGElement, SVGGElement];
    this.listen();
  }

  /** Draws everything again. */
  abstract draw(): void;
  /** The area to show when fitting: left, top, right, bottom. */
  protected abstract extent(): readonly [number, number, number, number] | undefined;
  protected abstract down(e: PointerEvent): void;
  protected abstract moved(e: PointerEvent): void;
  protected abstract up(e: PointerEvent): void;
  protected abstract doubleClick(): void;
  protected abstract interrupted(): void;
  /** False while nothing is open. */
  protected abstract get active(): boolean;

  /** Brings something on screen, at the zoom and place where it was last seen. */
  protected look(at: object): void {
    if (this.viewed) this.views.set(this.viewed, { zoom: this.zoom, pan: this.pan, fitted: this.fitted });
    this.viewed = at;
    const view = this.views.get(at);
    if (view) [this.zoom, this.pan, this.fitted] = [view.zoom, view.pan, view.fitted];
    else this.fit();
    this.draw();
  }

  protected drawView(): void {
    this.world.setAttribute("transform", `translate(${this.pan[0]} ${this.pan[1]}) scale(${this.zoom})`);
    // The grid only covers what can be seen, so the sheet has no edge.
    const { width, height } = this.svg.getBoundingClientRect();
    const rect = this.world.querySelector<SVGElement>(".gridr")!;
    const set = (k: string, v: number) => rect.setAttribute(k, String(v));
    set("x", -this.pan[0] / this.zoom);
    set("y", -this.pan[1] / this.zoom);
    set("width", width / this.zoom);
    set("height", height / this.zoom);
    rect.style.display = !this.showGrid || this.zoom < 0.45 ? "none" : "";
  }

  fit(): void {
    const { width, height } = this.svg.getBoundingClientRect();
    if (!this.active || !width || !height) return;
    const [x1, y1, x2, y2] = this.extent() ?? [0, 0, 60, 30];
    const room = (size: number, length: number) => (size - 60) / (Math.max(length, 1) * GRID);
    this.zoom = Math.max(0.2, Math.min(this.closest, room(width, x2 - x1), room(height, y2 - y1)));
    this.pan = [width / 2 - ((x1 + x2) / 2) * GRID * this.zoom, height / 2 - ((y1 + y2) / 2) * GRID * this.zoom];
    this.fitted = true;
    this.draw();
  }

  private allInView(): boolean {
    const { width, height } = this.svg.getBoundingClientRect();
    const box = this.extent();
    if (!box) return true;
    const [x1, y1, x2, y2] = box.map((v, i) => v * GRID * this.zoom + this.pan[i % 2]!) as [number, number, number, number];
    const margin = 12;
    return x1 >= margin && y1 >= margin && x2 <= width - margin && y2 <= height - margin;
  }

  zoomBy(factor: number, at?: Point): void {
    const { width, height } = this.svg.getBoundingClientRect();
    const [x, y] = at ?? [width / 2, height / 2];
    const zoom = Math.max(0.2, Math.min(8, this.zoom * factor));
    const f = zoom / this.zoom;
    this.zoom = zoom;
    this.fitted = false;
    this.pan = [x - (x - this.pan[0]) * f, y - (y - this.pan[1]) * f];
    this.drawView();
  }

  scroll(dx: number, dy: number): void {
    this.pan = [this.pan[0] + dx, this.pan[1] + dy];
    this.fitted = false;
    this.drawView();
  }

  protected startPanning(e: PointerEvent): void {
    this.panning = { x: e.clientX, y: e.clientY, pan: this.pan };
    this.svg.setPointerCapture(e.pointerId);
  }

  private position(e: MouseEvent): Point {
    const r = this.svg.getBoundingClientRect();
    return [(e.clientX - r.left - this.pan[0]) / this.zoom / GRID, (e.clientY - r.top - this.pan[1]) / this.zoom / GRID];
  }

  /** The mouse position on the grid, or on a finer grid such as 0.5. */
  protected snapped(step = 1): Point {
    // Adding 0 turns -0 into 0.
    return [Math.round(this.mouse[0] / step) * step + 0, Math.round(this.mouse[1] / step) * step + 0];
  }

  private listen(): void {
    const { svg } = this;
    // The browser's own double-click doesn't arrive when the first click redraws what was clicked.
    let last = { time: -Infinity, x: 0, y: 0 };
    let second = false;
    const isNear = (e: PointerEvent) => Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5;
    svg.addEventListener("contextmenu", (e) => e.preventDefault());
    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      const sideways = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
      if (sideways) return this.scroll(-sideways, 0);
      const r = svg.getBoundingClientRect();
      this.zoomBy(Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.0015), [e.clientX - r.left, e.clientY - r.top]);
    }, { passive: false });
    svg.addEventListener("pointerdown", (e) => {
      if (!this.visible || !this.active) return;
      // Takes the focus away from text boxes, so that keys act on the sheet.
      (document.activeElement as HTMLElement | null)?.blur?.();
      svg.focus({ preventScroll: true });
      this.mouse = this.position(e);
      if (e.button !== 0) return this.startPanning(e);
      second = e.timeStamp - last.time < 450 && isNear(e);
      last = { time: second ? -Infinity : e.timeStamp, x: e.clientX, y: e.clientY };
      this.down(e);
    });
    window.addEventListener("pointermove", (e) => {
      if (!this.visible || !this.active) return;
      this.mouse = this.position(e);
      if (!this.panning) return this.moved(e);
      const { x, y, pan } = this.panning;
      this.pan = [pan[0] + e.clientX - x, pan[1] + e.clientY - y];
      this.fitted = false;
      this.drawView();
    });
    window.addEventListener("pointerup", (e) => {
      if (!this.visible || !this.active) return;
      this.mouse = this.position(e);
      if (this.panning) this.panning = undefined;
      else this.up(e);
      if (second && isNear(e)) this.doubleClick();
      second = false;
    });
    window.addEventListener("pointercancel", () => {
      this.panning = undefined;
      if (this.visible && this.active) this.interrupted();
    });
    new ResizeObserver(() => {
      // When the waveforms open below, they shouldn't hide part of a drawing that was all in view.
      if (this.active && this.fitted && !this.allInView()) this.fit();
      else this.drawView();
    }).observe(svg);
  }
}
