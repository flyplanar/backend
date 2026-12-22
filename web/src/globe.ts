import { geoGraticule10, geoOrthographic, geoPath, type GeoPermissibleObjects } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import detailedUrl from 'world-atlas/countries-50m.json?url';
import lightUrl from 'world-atlas/countries-110m.json?url';
import { bearing, capOf, distance, greatCircle, type LonLat } from './geo.ts';

export interface Route {
  id: string;
  from: LonLat;
  to: LonLat;
  fromCode?: string;
  toCode?: string;
  planned: boolean;
  /** Recorded line, when there is one. */
  line?: LonLat[];
}

interface World {
  land: GeoPermissibleObjects;
  borders: GeoPermissibleObjects;
}

const worlds = new Map<string, Promise<World>>();
function loadWorld(url: string): Promise<World> {
  let world = worlds.get(url);
  if (!world) {
    world = fetch(url).then((r) => r.json()).then((topology) => ({
      land: feature(topology, topology.objects.land),
      borders: mesh(topology, topology.objects.countries, (a, b) => a !== b),
    }));
    world.catch(() => worlds.delete(url));
    worlds.set(url, world);
  }
  return world;
}

/** Departure to arrival, as on the Planar icon. Only used for a line that was really flown. */
const PATH_STOPS = [[255, 154, 60], [255, 95, 109], [24, 200, 232]] as const;
export function pathColor(f: number): string {
  const x = Math.min(0.9999, Math.max(0, f)) * (PATH_STOPS.length - 1);
  const i = Math.floor(x);
  const [a, b] = [PATH_STOPS[i]!, PATH_STOPS[i + 1]!];
  return `rgb(${a.map((v, n) => Math.round(v + (b[n]! - v) * (x - i))).join(' ')})`;
}

const graticule = geoGraticule10();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** The world on a canvas: drag to turn, wheel or pinch to zoom, click a line to open its flight. */
export class Globe {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly projection = geoOrthographic().clipAngle(90).precision(0.4);
  private readonly onSelect: (id: string) => void;
  private light: World | null = null;
  private detailed: World | null = null;
  private routes: { route: Route; path: LonLat[] }[] = [];
  private selected: string | null = null;
  private track: LonLat[] | null = null;
  private cursor: { at: LonLat; heading: number } | null = null;
  private center: LonLat = [8, 34];
  /** 1 fits the whole globe. */
  private zoom = 1;
  private width = 0;
  private height = 0;
  private frame = 0;
  private animation = 0;
  private settle = 0;
  private moving = false;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private dragged = 0;
  private readonly cleanup: (() => void)[] = [];

  constructor(canvas: HTMLCanvasElement, onSelect: (id: string) => void) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d')!;
    this.onSelect = onSelect;
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(canvas);
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const redraw = () => this.draw();
    scheme.addEventListener('change', redraw);
    const listen = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler, options);
      this.cleanup.push(() => canvas.removeEventListener(type, handler, options));
    };
    listen('pointerdown', (e) => this.pointerDown(e));
    listen('pointermove', (e) => this.pointerMove(e));
    listen('pointerup', (e) => this.pointerUp(e));
    listen('pointercancel', (e) => this.pointers.delete(e.pointerId));
    listen('wheel', (e) => {
      e.preventDefault();
      this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    }, { passive: false });
    listen('keydown', (e) => this.key(e));
    this.cleanup.push(() => observer.disconnect(), () => scheme.removeEventListener('change', redraw));
    void loadWorld(lightUrl).then((world) => { this.light = world; this.draw(); }).catch(() => {});
    void loadWorld(detailedUrl).then((world) => { this.detailed = world; this.draw(); }).catch(() => {});
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.animation);
    clearTimeout(this.settle);
    for (const task of this.cleanup) task();
  }

  setRoutes(routes: Route[]): void {
    this.routes = routes.map((route) => ({ route, path: route.line && route.line.length > 1 ? route.line : greatCircle(route.from, route.to) }));
    this.draw();
  }

  select(id: string | null, track: LonLat[] | null): void {
    this.selected = id;
    this.track = track;
    this.draw();
  }

  setCursor(at: LonLat | null, heading = 0): void {
    this.cursor = at && { at, heading };
    this.draw();
  }

  /** Turns and zooms so that every point is visible. */
  focus(points: LonLat[], options: { immediate?: boolean; maxZoom?: number } = {}): void {
    if (!points.length) return;
    const { center, radius } = capOf(points);
    const zoom = Math.min(options.maxZoom ?? 400, Math.max(1, 0.78 / Math.sin(Math.min(80, radius) * (Math.PI / 180))));
    this.flyTo(center, zoom, options.immediate);
  }

  private flyTo(center: LonLat, zoom: number, immediate = false): void {
    cancelAnimationFrame(this.animation);
    const from = { center: this.center, zoom: this.zoom };
    const path = greatCircle(from.center, center, 60);
    const far = distance(from.center, center) / 20_015_000;
    if (immediate || reducedMotion.matches || !this.width) {
      this.center = center;
      this.zoom = zoom;
      this.draw();
      return;
    }
    const duration = 500 + 900 * Math.sqrt(far);
    // On a long move, step back first so the way is visible.
    const middle = far > 0.02 ? Math.min(from.zoom, zoom, 1.2 + 0.4 / far) : Math.min(from.zoom, zoom);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const e = ease(t);
      const at = e * 60;
      const i = Math.min(59, Math.floor(at));
      const [a, b] = [path[i] ?? center, path[i + 1] ?? center];
      let dLon = b[0] - a[0];
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;
      this.center = [a[0] + dLon * (at - i), a[1] + (b[1] - a[1]) * (at - i)];
      const dip = Math.log(Math.min(from.zoom, zoom) / middle) * Math.sin(Math.PI * e);
      this.zoom = Math.exp(Math.log(from.zoom) + (Math.log(zoom) - Math.log(from.zoom)) * e - dip);
      if (t === 1) this.center = center;
      this.touch();
      if (t < 1) this.animation = requestAnimationFrame(step);
    };
    this.animation = requestAnimationFrame(step);
  }

  zoomBy(factor: number): void {
    cancelAnimationFrame(this.animation);
    this.zoom = Math.min(400, Math.max(0.8, this.zoom * factor));
    this.touch();
  }

  private turn(dx: number, dy: number): void {
    const perPixel = 180 / Math.PI / this.scale();
    this.center = [
      ((this.center[0] - (dx * perPixel) / Math.max(0.2, Math.cos(this.center[1] * (Math.PI / 180))) + 540) % 360) - 180,
      Math.max(-85, Math.min(85, this.center[1] + dy * perPixel)),
    ];
    this.touch();
  }

  private pointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    cancelAnimationFrame(this.animation);
    this.canvas.setPointerCapture(event.pointerId);
    if (!this.pointers.size) this.dragged = 0;
    this.pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
  }

  private pointerMove(event: PointerEvent): void {
    const previous = this.pointers.get(event.pointerId);
    if (!previous) {
      if (event.pointerType === 'mouse') this.canvas.style.cursor = this.hit(event.offsetX, event.offsetY) ? 'pointer' : '';
      return;
    }
    const spread = () => {
      const [a, b] = [...this.pointers.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const before = spread();
    const count = this.pointers.size;
    this.pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
    const dx = event.offsetX - previous.x, dy = event.offsetY - previous.y;
    this.dragged += Math.hypot(dx, dy);
    if (count === 2 && before > 0) this.zoomBy(spread() / before);
    this.turn(dx / count, dy / count);
  }

  private pointerUp(event: PointerEvent): void {
    if (!this.pointers.delete(event.pointerId) || this.pointers.size || this.dragged > 5) return;
    const id = this.hit(event.offsetX, event.offsetY);
    if (id) this.onSelect(id);
  }

  private key(event: KeyboardEvent): void {
    const step = 60;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => this.turn(step, 0), ArrowRight: () => this.turn(-step, 0), ArrowUp: () => this.turn(0, step), ArrowDown: () => this.turn(0, -step),
      '+': () => this.zoomBy(1.4), '=': () => this.zoomBy(1.4), '-': () => this.zoomBy(1 / 1.4),
    };
    const move = moves[event.key];
    if (!move || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    move();
  }

  private hit(x: number, y: number): string | null {
    let best: string | null = null;
    let nearest = 12;
    for (const { route, path } of this.routes) {
      let previous: LonLat | null = null;
      for (const point of path) {
        const p = this.visible(point);
        if (p && previous) {
          const [ax, ay] = previous;
          const [bx, by] = [p[0] - ax, p[1] - ay];
          const t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by || 1)));
          const d = Math.hypot(x - ax - t * bx, y - ay - t * by);
          if (d < nearest) { nearest = d; best = route.id; }
        }
        previous = p;
      }
    }
    return best;
  }

  /** Screen position, or null on the far side. */
  private visible(point: LonLat): [number, number] | null {
    return distance(point, this.center) > 10_007_000 ? null : this.projection(point);
  }

  private scale(): number {
    return (Math.min(this.width, this.height) / 2) * 0.92 * this.zoom;
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.canvas;
    const ratio = Math.min(2, devicePixelRatio || 1);
    this.width = clientWidth;
    this.height = clientHeight;
    this.canvas.width = Math.round(clientWidth * ratio);
    this.canvas.height = Math.round(clientHeight * ratio);
    this.render();
  }

  /** Coarse coastlines while the view moves, detailed ones as soon as it rests. */
  private touch(): void {
    this.moving = true;
    clearTimeout(this.settle);
    this.settle = window.setTimeout(() => { this.moving = false; this.draw(); }, 140);
    this.draw();
  }

  private draw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.render());
  }

  private render(): void {
    const { context: c, width, height } = this;
    if (!width || !height) return;
    const style = getComputedStyle(this.canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const ratio = this.canvas.width / width;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    this.projection.scale(this.scale()).translate([width / 2, height / 2]).rotate([-this.center[0], -this.center[1]])
      .clipExtent([[-20, -20], [width + 20, height + 20]]);
    const path = geoPath(this.projection, c);
    const fill = (shape: GeoPermissibleObjects, name: string) => { c.beginPath(); path(shape); c.fillStyle = color(name); c.fill(); };
    const line = (shape: GeoPermissibleObjects, name: string, thickness: number) => {
      c.beginPath(); path(shape); c.strokeStyle = color(name); c.lineWidth = thickness; c.stroke();
    };
    c.lineJoin = c.lineCap = 'round';

    fill({ type: 'Sphere' }, '--sea');
    if (this.zoom < 6) line(graticule, '--graticule', 0.6);
    const world = this.moving && this.zoom < 8 ? (this.light ?? this.detailed) : (this.detailed ?? this.light);
    if (world) {
      fill(world.land, '--land');
      line(world.borders, '--border-line', 0.7);
    }
    if (this.zoom < 3) line({ type: 'Sphere' }, '--rim', 1.2);

    const active = this.selected;
    const lines = (planned: boolean) => {
      c.strokeStyle = color('--route');
      // Lighter when there are hundreds, so the coastlines stay readable.
      c.globalAlpha = active ? 0.28 : Math.max(0.35, Math.min(0.85, 8 / Math.sqrt(this.routes.length)));
      c.lineWidth = 1.5;
      c.setLineDash(planned ? [2, 5] : []);
      // A single stroke for all of them: one each takes a second with 1,500 flights.
      c.beginPath();
      for (const { route, path: points } of this.routes) if (route.id !== active && route.planned === planned) path({ type: 'LineString', coordinates: points });
      c.stroke();
      c.setLineDash([]);
      c.globalAlpha = 1;
    };
    lines(false);
    lines(true);

    const airports = new Map<string, { at: LonLat; code: string | undefined }>();
    for (const { route } of this.routes) {
      if (active && route.id !== active) continue;
      airports.set(route.from.join(), { at: route.from, code: route.fromCode });
      airports.set(route.to.join(), { at: route.to, code: route.toCode });
    }

    const current = this.routes.find(({ route }) => route.id === active);
    if (current) {
      const recorded = this.track ?? current.route.line ?? null;
      if (recorded && recorded.length > 1) this.flown(recorded);
      else {
        c.setLineDash(current.route.planned ? [3, 6] : []);
        line({ type: 'LineString', coordinates: current.path }, '--route-strong', 2.5);
        c.setLineDash([]);
      }
    }

    c.font = `700 13px ${style.getPropertyValue('--data-font')}`;
    c.textBaseline = 'middle';
    const taken: [number, number, number, number][] = [];
    for (const { at, code } of airports.values()) {
      const p = this.visible(at);
      if (!p) continue;
      c.beginPath();
      c.arc(p[0], p[1], active ? 4.5 : 3, 0, 2 * Math.PI);
      c.fillStyle = color('--airport');
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = color('--halo');
      c.stroke();
      if (!code) continue;
      const w = c.measureText(code).width;
      const gap = active ? 18 : 9;
      const right = p[0] + gap + w < width - 8;
      const box: [number, number, number, number] = [right ? p[0] + gap : p[0] - gap - w, p[1] - 9, w, 18];
      if (!active && taken.some((o) => box[0] < o[0] + o[2] + 4 && o[0] < box[0] + box[2] + 4 && box[1] < o[1] + o[3] && o[1] < box[1] + box[3])) continue;
      taken.push(box);
      c.lineWidth = 4;
      c.strokeStyle = color('--halo');
      c.strokeText(code, box[0], p[1]);
      c.fillStyle = color('--text');
      c.fillText(code, box[0], p[1]);
    }
    if (this.cursor) this.plane(this.cursor, color('--text'), color('--halo'));
  }

  private flown(points: LonLat[]): void {
    const { context: c } = this;
    // Enough segments for a smooth gradient, whatever the number of points.
    const step = Math.max(1, Math.floor(points.length / 1200));
    const lengths = [0];
    const kept: LonLat[] = [points[0]!];
    for (let i = step; i < points.length + step - 1; i += step) {
      const point = points[Math.min(i, points.length - 1)]!;
      lengths.push(lengths.at(-1)! + distance(kept.at(-1)!, point));
      kept.push(point);
    }
    const total = lengths.at(-1) || 1;
    c.lineWidth = 3.5;
    let previous = this.visible(kept[0]!);
    for (let i = 1; i < kept.length; i += 1) {
      const p = this.visible(kept[i]!);
      if (p && previous) {
        c.beginPath();
        c.moveTo(previous[0], previous[1]);
        c.lineTo(p[0], p[1]);
        c.strokeStyle = pathColor(lengths[i]! / total);
        c.stroke();
      }
      previous = p;
    }
  }

  private plane({ at, heading }: { at: LonLat; heading: number }, ink: string, halo: string): void {
    const p = this.visible(at);
    if (!p) return;
    // The projection turns north away from the vertical: measure it on screen.
    const rad = heading * (Math.PI / 180);
    const ahead = this.projection([at[0] + (Math.sin(rad) * 0.01) / Math.max(0.05, Math.cos(at[1] * (Math.PI / 180))), at[1] + Math.cos(rad) * 0.01]);
    const { context: c } = this;
    c.save();
    c.translate(p[0], p[1]);
    if (ahead) c.rotate(Math.atan2(ahead[1] - p[1], ahead[0] - p[0]) + Math.PI / 2);
    c.scale(1.15, 1.15);
    c.fillStyle = ink;
    c.strokeStyle = halo;
    c.lineWidth = 3;
    const shape = new Path2D(PLANE);
    c.stroke(shape);
    c.fill(shape);
    c.restore();
  }
}

/** Seen from above, nose up, centred on 0,0. */
export const PLANE = 'M0-11C1.2-11 1.8-9 1.8-7L1.8-3L10 3L10 5L1.8 2.5L1.4 7L4 9L4 10.5L0 9.4L-4 10.5L-4 9L-1.4 7L-1.8 2.5L-10 5L-10 3L-1.8-3L-1.8-7C-1.8-9-1.2-11 0-11Z';
export { bearing };
