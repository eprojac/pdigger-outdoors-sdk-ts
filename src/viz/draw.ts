/**
 * What the 2-D views draw: a list of shapes in the canvas's pixels (a draw list), and how it is painted on a 2-D
 * context. The list is plain data: tests read it, and {@link objectAt} finds in it what is under the pointer.
 *
 * @module
 */
import type { Point } from "./place.js";

/** The part of `CanvasRenderingContext2D` the views use: a canvas's, an `OffscreenCanvas`'s, or a fake one in tests. */
export type Context2DLike = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "setTransform"
  | "clearRect"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "arc"
  | "fill"
  | "stroke"
  | "fillText"
  | "measureText"
  | "drawImage"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "globalAlpha"
  | "font"
  | "textAlign"
  | "textBaseline"
  | "lineJoin"
  | "lineCap"
> & { canvas?: { width: number; height: number } };

/** A box in a canvas: `[x0, y0, x1, y1]` in pixels, y down. */
export type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

/**
 * What a shape stands for: the background or the picture; the grid, a zone, a gate, a camera's view, a camera, a trail,
 * a vehicle and its front, a person; a box in a camera's picture; a name of the place, the label of a chosen visit; the
 * scale bar.
 */
export type Role =
  | "background"
  | "picture"
  | "grid"
  | "zone"
  | "gate"
  | "view"
  | "camera"
  | "trail"
  | "vehicle"
  | "front"
  | "person"
  | "box"
  | "name"
  | "label"
  | "bar";

interface Common {
  role: Role;
  /** What it is of: a visit (vehicles, people, boxes, trails, labels), a zone, a gate or a camera's stream. */
  id?: string;
}

/** An area, filled and/or outlined. `alpha` is the fill's. */
export interface PolygonShape extends Common {
  kind: "polygon";
  points: readonly Point[];
  fill: string | null;
  stroke: string | null;
  width: number;
  alpha: number;
}

/** A line through points. */
export interface LineShape extends Common {
  kind: "line";
  points: readonly Point[];
  color: string;
  width: number;
  alpha: number;
}

/** A dot. `alpha` is the fill's. */
export interface CircleShape extends Common {
  kind: "circle";
  at: Point;
  r: number;
  fill: string | null;
  stroke: string | null;
  width: number;
  alpha: number;
}

/** Words; `at` is their middle (centre), start (left) or end (right), halfway up. */
export interface TextShape extends Common {
  kind: "text";
  at: Point;
  text: string;
  color: string;
  size: number;
  align: "left" | "center" | "right";
}

/** Words on a dark rounded box. */
export interface LabelShape extends Common {
  kind: "label";
  box: Rect;
  text: string;
  color: string;
  background: string;
  size: number;
}

/** A picture, stretched to a box. */
export interface ImageShape extends Common {
  kind: "image";
  image: CanvasImageSource;
  box: Rect;
}

/** One thing a 2-D view draws, in pixels. */
export type Shape = PolygonShape | LineShape | CircleShape | TextShape | LabelShape | ImageShape;

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** The font of words of a size. */
export function font(size: number): string {
  return `600 ${Math.round(size * 10) / 10}px ${FONT}`;
}

/** How wide words are in a size. */
export function measure(ctx: Context2DLike, text: string, size: number): number {
  ctx.save();
  ctx.font = font(size);
  const { width } = ctx.measureText(text);
  ctx.restore();
  return width;
}

/** The box of a label with its words in a size, its left top corner at a point. */
export function labelBox(ctx: Context2DLike, text: string, size: number, [x, y]: Point): Rect {
  return [x, y, x + measure(ctx, text, size) + size, y + size * 1.6];
}

/** The box moved to stay inside a canvas, as far as it fits; one wider or taller than it begins at its left or top. */
export function kept(box: Rect, width: number, height: number): Rect {
  const [w, h] = [box[2] - box[0], box[3] - box[1]];
  const [x, y] = [Math.max(0, Math.min(box[0], width - w)), Math.max(0, Math.min(box[1], height - h))];
  return [x, y, x + w, y + h];
}

/** How much two boxes overlap, in square pixels. */
export function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * The box where a label covers least: the first of the boxes that fits on a canvas `width` x `height` and covers none of
 * `taken`, else the one that covers least of them (one that does not fit counts as covering as much as it is large, as
 * it would then cover what it labels), moved inside the canvas.
 */
export function freest(boxes: readonly Rect[], taken: readonly Rect[], width: number, height: number): Rect {
  const inside = boxes.map((b) => kept(b, width, height));
  const covered = inside.map((b, i) => {
    const moved = b[0] !== boxes[i]![0] || b[1] !== boxes[i]![1];
    return taken.reduce((sum, t) => sum + overlap(b, t), moved ? (b[2] - b[0]) * (b[3] - b[1]) : 0);
  });
  return inside[covered.indexOf(Math.min(...covered))] as Rect;
}

/** The box around points, with so much room around it. */
export function bounds(points: readonly Point[], room = 0): Rect {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs) - room, Math.min(...ys) - room, Math.max(...xs) + room, Math.max(...ys) + room];
}

/** A box as the four corners of a polygon. */
export function corners([x0, y0, x1, y1]: Rect): Point[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

/** Whether a point is inside a polygon (even-odd). */
function insidePolygon(points: readonly Point[], [x, y]: Point): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i] as Point;
    const [xj, yj] = points[j] as Point;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The roles of shapes that stand for an object: what `objectAt` finds. */
const OBJECTS: ReadonlySet<Role> = new Set(["vehicle", "front", "person", "box", "label"]);

/** Whether a shape covers a point. */
function covers(shape: Shape, at: Point): boolean {
  if (shape.kind === "polygon") return insidePolygon(shape.points, at);
  if (shape.kind === "circle") return Math.hypot(at[0] - shape.at[0], at[1] - shape.at[1]) <= shape.r + shape.width / 2;
  if (shape.kind === "label")
    return at[0] >= shape.box[0] && at[0] <= shape.box[2] && at[1] >= shape.box[1] && at[1] <= shape.box[3];
  return false;
}

/** The visit drawn on top at a point of the canvas (pixels): a vehicle, a person, a box or a label; null for none. */
export function objectAt(shapes: readonly Shape[], x: number, y: number): string | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i] as Shape;
    if (s.id !== undefined && OBJECTS.has(s.role) && covers(s, [x, y])) return s.id;
  }
  return null;
}

function path(ctx: Context2DLike, points: readonly Point[], close: boolean): void {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

/** A box with round corners. */
function rounded(ctx: Context2DLike, [x0, y0, x1, y1]: Rect, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x0 + r, y0);
  ctx.lineTo(x1 - r, y0);
  ctx.arc(x1 - r, y0 + r, r, -Math.PI / 2, 0);
  ctx.lineTo(x1, y1 - r);
  ctx.arc(x1 - r, y1 - r, r, 0, Math.PI / 2);
  ctx.lineTo(x0 + r, y1);
  ctx.arc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI);
  ctx.lineTo(x0, y0 + r);
  ctx.arc(x0 + r, y0 + r, r, Math.PI, (3 * Math.PI) / 2);
  ctx.closePath();
}

/** Fills and outlines the path drawn last. */
function finish(ctx: Context2DLike, fill: string | null, stroke: string | null, width: number, alpha: number): void {
  if (fill !== null) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (stroke !== null) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function paintOne(ctx: Context2DLike, s: Shape): void {
  ctx.save();
  if (s.kind === "image") {
    ctx.drawImage(s.image, s.box[0], s.box[1], s.box[2] - s.box[0], s.box[3] - s.box[1]);
  } else if (s.kind === "polygon") {
    path(ctx, s.points, true);
    finish(ctx, s.fill, s.stroke, s.width, s.alpha);
  } else if (s.kind === "line") {
    path(ctx, s.points, false);
    ctx.globalAlpha = s.alpha;
    finish(ctx, null, s.color, s.width, 1);
  } else if (s.kind === "circle") {
    ctx.beginPath();
    ctx.arc(s.at[0], s.at[1], s.r, 0, 2 * Math.PI);
    finish(ctx, s.fill, s.stroke, s.width, s.alpha);
  } else if (s.kind === "text") {
    ctx.font = font(s.size);
    ctx.textAlign = s.align;
    ctx.textBaseline = "middle";
    ctx.fillStyle = s.color;
    ctx.fillText(s.text, s.at[0], s.at[1]);
  } else {
    rounded(ctx, s.box, s.size * 0.3);
    finish(ctx, s.background, null, 0, 1);
    ctx.font = font(s.size);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = s.color;
    ctx.fillText(s.text, s.box[0] + s.size / 2, (s.box[1] + s.box[3]) / 2);
  }
  ctx.restore();
}

/** Clears a canvas and paints the shapes on it, one after the other. */
export function paint(ctx: Context2DLike, shapes: readonly Shape[], width: number, height: number): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const s of shapes) paintOne(ctx, s);
  ctx.restore();
}

/** A canvas's 2-D context, or the context given. */
export function contextOf(target: Context2DLike | { getContext(kind: "2d"): unknown }): Context2DLike {
  const ctx = "getContext" in target ? (target.getContext("2d") as Context2DLike | null) : target;
  if (!ctx) throw new TypeError("the canvas has no 2-D context");
  return ctx;
}
