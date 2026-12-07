/**
 * `MapCanvas`: a place from above on a 2-D canvas, as the unit tells it. Its zones (areas with their names), gates,
 * cameras (a dot each, with what it sees in its own colour), every vehicle in the unit's own shape (a rectangle of its
 * size that points where it heads; an octagon as wide as it is when its heading is not known), never two on one spot,
 * every person as a dot, and where they have been (trails). The chosen visits are drawn in their colours, with a label.
 * A grid and a scale bar give the metres.
 *
 * @module
 */
import type { Now, Place, Stream, YardObject } from "../models.js";
import { placedObjects, type Placed } from "./apart.js";
import { cameraColors, focusColors, palette, type Focus, type Palette } from "./colors.js";
import {
  contextOf,
  corners,
  freest,
  labelBox,
  measure,
  objectAt,
  paint,
  bounds,
  type Context2DLike,
  type Rect,
  type Shape,
} from "./draw.js";
import {
  REACH_M,
  areaOf,
  camerasAt,
  fan,
  gatesOf,
  inMetres,
  positionsOf,
  streamName,
  streamsById,
  typeWords,
  visitOf,
  zonesOf,
  type Area,
  type Point,
} from "./place.js";

/** Options of a {@link MapCanvas}. */
export interface MapCanvasOptions {
  /**
   * The part of the place to show, in its coordinates: `[x0, y0, x1, y1]`, x to the right and y up. Without it: the
   * place's zones, gates and cameras with what they see, and 8 m around them.
   */
  area?: Area | null;
  /** Metres between the lines of the grid (5; 0 for none). */
  grid?: number;
  /** How far each camera's view is drawn, in metres (10). */
  reach?: number;
  /** How large lines and words are: 1 is right for a canvas 1000 pixels wide (the default: its width / 1000). */
  scale?: number | null;
  /** The label of a chosen visit's object; null for none. The default: its type in words, such as `semi-trailer`. */
  label?: ((o: YardObject) => string | null) | null;
  /** Draw the names of zones, gates and cameras (true). */
  names?: boolean;
  colors?: Partial<Palette>;
  /** The canvas's size when the context has no canvas (960 x 540). */
  width?: number;
  height?: number;
}

/** What a map is drawn with besides the place and what is there. */
export interface MapInput {
  /** The chosen visits: bold, in their colours, with a label. */
  focus?: Focus | null;
  /** Where objects have been, by object: points in the place's coordinates, oldest first. */
  trails?: ReadonlyMap<string, readonly Point[]> | null;
  /** The place's streams: the names of its cameras, and which of them there were at the time. */
  streams?: ReadonlyMap<string, Stream> | readonly Stream[] | null;
}

/** Nice lengths of the scale bar, in metres. */
const BARS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/** From a place's coordinates to the canvas's pixels: the area fitted in, x to the right and y up. */
class Fit {
  readonly k: number;
  private readonly ox: number;
  private readonly oy: number;

  constructor(
    readonly area: Area,
    width: number,
    height: number,
    pad: number,
  ) {
    const [x0, y0, x1, y1] = area;
    const [w, h] = [Math.max(x1 - x0, 1e-6), Math.max(y1 - y0, 1e-6)]; // an area of no size: no 0 times Infinity
    this.k = Math.max(1e-9, Math.min((width - 2 * pad) / w, (height - 2 * pad) / h));
    this.ox = (width - w * this.k) / 2;
    this.oy = (height - h * this.k) / 2;
  }

  px([x, y]: Point): Point {
    return [this.ox + (x - this.area[0]) * this.k, this.oy + (this.area[3] - y) * this.k];
  }
}

/** Draws a place from above on a 2-D canvas. */
export class MapCanvas {
  /** The context drawn on. */
  readonly ctx: Context2DLike;
  /** The colours in use. */
  readonly colors: Palette;
  /** What was drawn last, in pixels. */
  drawing: Shape[] = [];
  /** The area drawn last, in the place's coordinates; null before anything was drawn. */
  area: Area | null = null;
  private readonly options: MapCanvasOptions;

  /** Draws on a canvas (its 2-D context), or on a context. */
  constructor(target: Context2DLike | { getContext(kind: "2d"): unknown }, options: MapCanvasOptions = {}) {
    this.ctx = contextOf(target);
    this.options = options;
    this.colors = palette(options.colors);
  }

  /** The canvas's size in pixels. */
  get size(): { width: number; height: number } {
    return {
      width: this.ctx.canvas?.width ?? this.options.width ?? 960,
      height: this.ctx.canvas?.height ?? this.options.height ?? 540,
    };
  }

  /** The visit drawn on top at a point of the canvas (pixels), or null. */
  objectAt(x: number, y: number): string | null {
    return objectAt(this.drawing, x, y);
  }

  /** What `attach` gives: the place, what is there, the trails and the chosen visits. */
  show(moment: { place: Place | null; now: Now | null } & MapInput): void {
    this.draw(moment.place, moment.now, moment);
  }

  /** Draws a place and what is there (either may be null), and gives what was drawn. */
  draw(place: Place | null, now: Now | null, input: MapInput = {}): Shape[] {
    const { width, height } = this.size;
    const s = this.options.scale ?? width / 1000;
    const c = this.colors;
    const shapes: Shape[] = [
      {
        kind: "polygon",
        role: "background",
        points: corners([0, 0, width, height]),
        fill: c.background,
        stroke: null,
        width: 0,
        alpha: 1,
      },
    ];
    const reach = this.options.reach ?? REACH_M;
    const area = this.options.area ?? areaOf(place, positionsOf(now), reach);
    this.area = area;
    if (area === null) return this.done(shapes);
    const fit = new Fit(area, width, height, 12 * s);
    const px = (p: Point): Point => fit.px(p);
    const metres = inMetres(place);
    const focus = focusColors(input.focus, c);
    const streams = streamsById(input.streams);
    const cameras = camerasAt(place, streams, now?.time ?? null);
    const tints = cameraColors(place, c);
    const taken: Rect[] = [];

    if (metres) shapes.push(...this.grid(area, fit, s));
    for (const zone of zonesOf(place)) {
      const points = zone.polygon.map(px);
      shapes.push({
        kind: "polygon",
        role: "zone",
        id: zone.id,
        points,
        fill: c.zone,
        stroke: c.zoneLine,
        width: 2 * s,
        alpha: 1,
      });
    }
    for (const gate of gatesOf(place)) {
      shapes.push({
        kind: "line",
        role: "gate",
        id: gate.id,
        points: gate.line.map(px),
        color: c.gate,
        width: 3 * s,
        alpha: 1,
      });
    }
    for (const camera of cameras) {
      const color = tints.get(camera.stream) as string;
      const points = fan(camera, reach).map(px);
      shapes.push({
        kind: "polygon",
        role: "view",
        id: camera.stream,
        points,
        fill: color,
        stroke: null,
        width: 0,
        alpha: 0.14,
      });
    }
    const objects = now?.objects ?? [];
    const visits = new Map(objects.map((o) => [o.id, visitOf(o)]));
    for (const [id, trail] of input.trails ?? []) {
      if (trail.length < 2) continue;
      const color = focus.get(visits.get(id) ?? id);
      shapes.push({
        kind: "line",
        role: "trail",
        id: visits.get(id) ?? id,
        points: trail.map(px),
        color: color ?? c.vehicle,
        width: (color === undefined ? 1.5 : 3) * s,
        alpha: color === undefined ? 0.5 : 1,
      });
    }
    // every vehicle in the unit's own shape, and never two on one spot (apart.ts)
    const placed = placedObjects(now, metres);
    const chosen = (p: Placed): boolean => focus.has(visitOf(p.object));
    for (const p of [...placed.filter((p) => !chosen(p)), ...placed.filter(chosen)]) {
      shapes.push(...this.object(p, focus.get(visitOf(p.object)) ?? null, px, s));
    }
    for (const camera of cameras) {
      const at = px([camera.x as number, camera.y as number]);
      const color = tints.get(camera.stream) as string;
      shapes.push({
        kind: "circle",
        role: "camera",
        id: camera.stream,
        at,
        r: 7 * s,
        fill: color,
        stroke: null,
        width: 0,
        alpha: 1,
      });
    }
    // the names and labels keep clear of the cameras' dots and of the chosen visits' vehicles and people
    for (const camera of cameras) taken.push(bounds([px([camera.x as number, camera.y as number])], 7 * s));
    for (const p of placed.filter(chosen)) taken.push(this.outline(p, px, s));
    if (this.options.names ?? true) {
      for (const zone of zonesOf(place)) shapes.push(this.zoneName(zone.id, zone.name, zone.polygon.map(px), s, taken));
      for (const gate of gatesOf(place)) shapes.push(this.gateName(gate.id, gate.name, gate.line.map(px), s, taken));
      for (const camera of cameras) {
        const at = px([camera.x as number, camera.y as number]);
        shapes.push(this.cameraName(camera.stream, streamName(streams, camera.stream), at, s, taken));
      }
    }
    const label = this.options.label === undefined ? typeWords : this.options.label;
    for (const p of placed.filter(chosen)) {
      const text = label === null ? null : label(p.object);
      if (text === null) continue;
      shapes.push(this.label(p, text, focus.get(visitOf(p.object)) as string, px, s, taken));
    }
    if (metres) shapes.push(...this.bar(fit, area, height, s));
    return this.done(shapes);
  }

  private done(shapes: Shape[]): Shape[] {
    const { width, height } = this.size;
    this.drawing = shapes;
    paint(this.ctx, shapes, width, height);
    return shapes;
  }

  private grid(area: Area, fit: Fit, s: number): Shape[] {
    const step = this.options.grid ?? 5;
    const out: Shape[] = [];
    if (step <= 0) return out;
    const [x0, y0, x1, y1] = area;
    const line = (a: Point, b: Point): Shape => ({
      kind: "line",
      role: "grid",
      points: [fit.px(a), fit.px(b)],
      color: this.colors.grid,
      width: s,
      alpha: 1,
    });
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) out.push(line([x, y0], [x, y1]));
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) out.push(line([x0, y], [x1, y]));
    return out;
  }

  private object(p: Placed, color: string | null, px: (p: Point) => Point, s: number): Shape[] {
    const c = this.colors;
    const o = p.object;
    const id = visitOf(o);
    const shape = p.shape;
    if (shape === null) {
      const fill = color ?? (o.kind === "person" ? c.person : c.vehicle);
      const r = (o.kind === "person" ? 5 : 7) * s;
      const at = px(p.at);
      return [
        {
          kind: "circle",
          role: o.kind === "person" ? "person" : "vehicle",
          id,
          at,
          r,
          fill,
          stroke: c.outline,
          width: 1.5 * s,
          alpha: 1,
        },
      ];
    }
    const out: Shape[] = [
      {
        kind: "polygon",
        role: "vehicle",
        id,
        points: shape.corners.map(px),
        fill: color ?? c.vehicle,
        stroke: c.outline,
        width: 1.5 * s,
        alpha: 0.85,
      },
    ];
    if (shape.front !== null) {
      out.push({
        kind: "polygon",
        role: "front",
        id,
        points: shape.front.map(px),
        fill: c.outline,
        stroke: null,
        width: 0,
        alpha: 1,
      });
    }
    return out;
  }

  /** A zone's name over the middle of its top edge. */
  private zoneName(id: string, name: string | null, points: readonly Point[], s: number, taken: Rect[]): Shape {
    const text = name || id;
    const size = 15 * s;
    const box = bounds(points);
    const at: Point = [(box[0] + box[2]) / 2, box[1] - 10 * s];
    const w = measure(this.ctx, text, size);
    taken.push([at[0] - w / 2, at[1] - size / 2, at[0] + w / 2, at[1] + size / 2]);
    return { kind: "text", role: "name", id, at, text, color: this.colors.text, size, align: "center" };
  }

  /** A gate's name beside its first end. */
  private gateName(id: string, name: string | null, points: readonly Point[], s: number, taken: Rect[]): Shape {
    const text = name || id;
    const size = 13 * s;
    const at: Point = [(points[0] as Point)[0] + 8 * s, (points[0] as Point)[1]];
    taken.push([at[0], at[1] - size / 2, at[0] + measure(this.ctx, text, size), at[1] + size / 2]);
    return { kind: "text", role: "name", id, at, text, color: this.colors.gate, size, align: "left" };
  }

  /** A camera's name on a label under its dot, else above it, to its right or its left: where it covers least. */
  private cameraName(stream: string, text: string, [x, y]: Point, s: number, taken: Rect[]): Shape {
    const size = 14 * s;
    const { width, height } = this.size;
    const [, , w, h] = labelBox(this.ctx, text, size, [0, 0]);
    const sides: Rect[] = [
      [x - w / 2, y + 12 * s, x + w / 2, y + 12 * s + h],
      [x - w / 2, y - 12 * s - h, x + w / 2, y - 12 * s],
      [x + 12 * s, y - h / 2, x + 12 * s + w, y + h / 2],
      [x - 12 * s - w, y - h / 2, x - 12 * s, y + h / 2],
    ];
    const box = freest(sides, taken, width, height);
    taken.push(box);
    return {
      kind: "label",
      role: "name",
      id: stream,
      box,
      text,
      color: this.colors.text,
      background: this.colors.label,
      size,
    };
  }

  /** The label of a chosen object above it, else under it, to its right or its left: where it covers least. */
  private label(p: Placed, text: string, color: string, px: (p: Point) => Point, s: number, taken: Rect[]): Shape {
    const size = 15 * s;
    const { width, height } = this.size;
    const [x0, y0, x1, y1] = this.outline(p, px, s);
    const [, , w, h] = labelBox(this.ctx, text, size, [0, 0]);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const sides: Rect[] = [
      [cx - w / 2, y0 - 6 * s - h, cx + w / 2, y0 - 6 * s],
      [cx - w / 2, y1 + 6 * s, cx + w / 2, y1 + 6 * s + h],
      [x1 + 6 * s, cy - h / 2, x1 + 6 * s + w, cy + h / 2],
      [x0 - 6 * s - w, cy - h / 2, x0 - 6 * s, cy + h / 2],
    ];
    const box = freest(sides, taken, width, height);
    taken.push(box);
    return {
      kind: "label",
      role: "label",
      id: visitOf(p.object),
      box,
      text,
      color,
      background: this.colors.label,
      size,
    };
  }

  /** The box around a vehicle's outline or a dot, with a little room. */
  private outline(p: Placed, px: (p: Point) => Point, s: number): Rect {
    const points = p.shape === null ? [px(p.at)] : p.shape.corners.map(px);
    return bounds(points, (p.shape === null ? 7 : 4) * s);
  }

  /** A scale bar at the bottom left: the longest nice length up to a fifth of the area's width. */
  private bar(fit: Fit, area: Area, height: number, s: number): Shape[] {
    const most = (area[2] - area[0]) / 5;
    const metres = [...BARS].reverse().find((m) => m <= most) ?? 1;
    const x = 14 * s;
    const y = height - 16 * s;
    const end: Point = [x + metres * fit.k, y];
    const c = this.colors.dim;
    return [
      { kind: "line", role: "bar", points: [[x, y], end], color: c, width: 2 * s, alpha: 1 },
      {
        kind: "text",
        role: "bar",
        at: [end[0] + 8 * s, y],
        text: `${metres} m`,
        color: c,
        size: 14 * s,
        align: "left",
      },
    ];
  }
}
