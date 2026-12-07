/**
 * `OverlayCanvas`: a camera's picture on a 2-D canvas with the unit's boxes on it: a thin box around everything it
 * found, a bold one in their colours around the chosen visits, and on each of these a short label of the visit's facts.
 * The boxes come from a frame of the camera (advanced mode), or from what is there now (each object's box in each
 * camera's picture, when the unit gives it).
 *
 * @module
 */
import { Frame, type FrameObject, type Now, type Place, type YardObject } from "../models.js";
import { focusColors, palette, type Focus, type Palette } from "./colors.js";
import {
  contextOf,
  corners,
  freest,
  labelBox,
  objectAt,
  paint,
  type Context2DLike,
  type Rect,
  type Shape,
} from "./draw.js";
import { facts, firstCamera, visitOf } from "./place.js";

/** Options of an {@link OverlayCanvas}. */
export interface OverlayCanvasOptions {
  /** The camera (its stream) whose picture and boxes it shows. Without it: the place's first camera. */
  stream?: string | null;
  /** How large lines and words are: 1 is right for a canvas 1280 pixels wide (the default: its width / 1280). */
  scale?: number | null;
  /**
   * The label of a chosen visit's box, from what is there now (`YardObject`) or, without it, from the frame
   * (`FrameObject`); null for none. The default: {@link facts}, such as `semi-trailer · 25-50 % full`.
   */
  label?: ((o: YardObject | FrameObject) => string | null) | null;
  colors?: Partial<Palette>;
  /** The canvas's size when the context has no canvas (1280 x 720). */
  width?: number;
  height?: number;
}

/** What an overlay is drawn with besides the boxes. */
export interface OverlayInput {
  /** The camera's picture, drawn first and stretched to the canvas (an `ImageBitmap`, an `<img>`, a canvas). */
  picture?: CanvasImageSource | null;
  /** The chosen visits: bold, in their colours, with a label. */
  focus?: Focus | null;
  /** What is there at the frame's time: which visit each box belongs to, and the facts of its label. */
  now?: Now | null;
}

/** One box to draw. */
interface Found {
  box: readonly [number, number, number, number];
  visit: string;
  /** What the label is made of. */
  of: YardObject | FrameObject;
}

/** Draws a camera's picture and the unit's boxes on a 2-D canvas. */
export class OverlayCanvas {
  /** The context drawn on. */
  readonly ctx: Context2DLike;
  /** The colours in use. */
  readonly colors: Palette;
  /** What was drawn last, in pixels. */
  drawing: Shape[] = [];
  /** The camera it shows: the one it was given, or the place's first one once `show` has had a place. */
  stream: string | null;
  private readonly options: OverlayCanvasOptions;

  /** Draws on a canvas (its 2-D context), or on a context. */
  constructor(target: Context2DLike | { getContext(kind: "2d"): unknown }, options: OverlayCanvasOptions = {}) {
    this.ctx = contextOf(target);
    this.options = options;
    this.colors = palette(options.colors);
    this.stream = options.stream ?? null;
  }

  /** The canvas's size in pixels. */
  get size(): { width: number; height: number } {
    return {
      width: this.ctx.canvas?.width ?? this.options.width ?? 1280,
      height: this.ctx.canvas?.height ?? this.options.height ?? 720,
    };
  }

  /** The cameras whose frames and pictures `attach` gets for it: its own, once it knows it. */
  get streams(): string[] {
    return this.stream === null ? [] : [this.stream];
  }

  /** The visit whose box or label is on top at a point of the canvas (pixels), or null. */
  objectAt(x: number, y: number): string | null {
    return objectAt(this.drawing, x, y);
  }

  /**
   * What `attach` gives: its camera's newest frame (else the boxes of what is there now) and picture, and the chosen
   * visits.
   */
  show(moment: {
    place: Place | null;
    now: Now | null;
    frames: ReadonlyMap<string, Frame>;
    pictures: ReadonlyMap<string, CanvasImageSource>;
    focus?: Focus | null;
  }): void {
    this.stream ??= firstCamera(moment.place);
    const stream = this.stream ?? "";
    const frame = moment.frames.get(stream);
    this.draw(frame ?? moment.now, {
      picture: moment.pictures.get(stream) ?? null,
      focus: moment.focus,
      now: moment.now,
    });
  }

  /**
   * Draws the boxes of a frame of the camera, or of what is there now (each object's box in this camera's picture), on
   * the camera's picture; gives what was drawn.
   */
  draw(seen: Frame | Now | null, input: OverlayInput = {}): Shape[] {
    const { width, height } = this.size;
    const s = this.options.scale ?? width / 1280;
    const c = this.colors;
    const focus = focusColors(input.focus, c);
    const shapes: Shape[] = [
      input.picture
        ? { kind: "image", role: "picture", image: input.picture, box: [0, 0, width, height] }
        : {
            kind: "polygon",
            role: "background",
            points: corners([0, 0, width, height]),
            fill: c.background,
            stroke: null,
            width: 0,
            alpha: 1,
          },
    ];
    const found = this.found(seen, input.now ?? null);
    const px = (b: Found["box"]): Rect => [b[0] * width, b[1] * height, b[2] * width, b[3] * height];
    for (const f of found.filter((f) => !focus.has(f.visit))) {
      shapes.push({
        kind: "polygon",
        role: "box",
        id: f.visit,
        points: corners(px(f.box)),
        fill: null,
        stroke: c.box,
        width: 2 * s,
        alpha: 1,
      });
    }
    const chosen = found.filter((f) => focus.has(f.visit));
    for (const f of chosen) {
      const points = corners(px(f.box));
      const color = focus.get(f.visit) as string;
      shapes.push(
        {
          kind: "polygon",
          role: "box",
          id: f.visit,
          points,
          fill: null,
          stroke: "rgba(0, 0, 0, 0.47)",
          width: 7 * s,
          alpha: 1,
        },
        { kind: "polygon", role: "box", id: f.visit, points, fill: null, stroke: color, width: 4 * s, alpha: 1 },
      );
    }
    const label = this.options.label === undefined ? facts : this.options.label;
    const taken: Rect[] = [];
    for (const f of chosen) {
      const text = label === null ? null : label(f.of);
      if (text === null) continue;
      const size = 19 * s;
      const [x0, y0, , y1] = px(f.box);
      const [, , w, h] = labelBox(this.ctx, text, size, [0, 0]);
      const sides: Rect[] = [
        [x0, y0 - 2 * s - h, x0 + w, y0 - 2 * s],
        [x0, y1 + 4 * s, x0 + w, y1 + 4 * s + h],
        [x0, y0 + 6 * s, x0 + w, y0 + 6 * s + h],
      ];
      const box = freest(sides, taken, width, height);
      taken.push(box);
      const color = focus.get(f.visit) as string;
      shapes.push({ kind: "label", role: "label", id: f.visit, box, text, color, background: c.label, size });
    }
    this.drawing = shapes;
    paint(this.ctx, shapes, width, height);
    return shapes;
  }

  /** The boxes to draw: of a frame's objects, or of what is there now in this camera's picture. */
  private found(seen: Frame | Now | null, now: Now | null): Found[] {
    if (seen === null) return [];
    if (seen instanceof Frame) {
      const byId = new Map((now?.objects ?? []).map((o) => [o.id, o]));
      return seen.objects.flatMap((fo) => {
        if (fo.box === null) return [];
        const o = fo.object === null ? undefined : byId.get(fo.object);
        return [{ box: fo.box, visit: o === undefined ? (fo.object ?? fo.id) : visitOf(o), of: o ?? fo }];
      });
    }
    const stream = this.stream ?? "";
    return seen.objects.flatMap((o) => {
      const box = o.boxes[stream];
      return box === undefined ? [] : [{ box, visit: visitOf(o), of: o }];
    });
  }
}
