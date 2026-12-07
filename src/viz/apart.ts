/**
 * No two vehicles on one spot. The views draw each vehicle with the unit's own shape (`footprint`), from one answer of
 * the unit at a time: a vehicle that is not in an answer is not drawn then. And before they draw, they check what they
 * would draw, every time, as the unit checks its answers (docs/UNIT.md 7.1): two vehicles cannot both be where their
 * shapes overlap by more than a quarter of the smaller one, or where they cross more than 0.75 m deep (two long
 * vehicles that cross, in a '+' or a 'V', share little of their area). Of two such, the one not seen at that moment is
 * left out; of two seen alike, the less sure one, or, when both are seen, it is moved out of the other's way by 0.4 m
 * at most. An answer of a unit that keeps this rule is drawn as it is.
 *
 * @module
 */
import type { Now, YardObject } from "../models.js";
import { footprint, positionOf, type Footprint, type Point } from "./place.js";

/** Two vehicles drawn may overlap by this share of the smaller one's shape at most. */
export const OVERLAP = 0.25;
/** Two vehicles drawn may cross this deep at most, in metres (`crossDepth`). */
export const CROSS_M = 0.75;
/** How far a view moves a vehicle that is seen out of another one's way, at most, in metres. */
export const APART_STEP_M = 0.4;
/** A vehicle moved apart overlaps and crosses the other one by this share of each limit. */
const AT_LIMIT = 0.98;
/** A vehicle last seen this many milliseconds before the moment counts as seen at it. */
const SEEN_MS = 50;

/** The area of a polygon. */
export function polygonArea(p: readonly Point[]): number {
  let twice = 0;
  for (let i = 0; i < p.length; i++) {
    const [ax, ay] = p[i === 0 ? p.length - 1 : i - 1] as Point;
    const [bx, by] = p[i] as Point;
    twice += ax * by - bx * ay;
  }
  return Math.abs(twice) / 2;
}

/** A polygon's corners counter-clockwise (x to the right, y up). */
function counterClockwise(p: readonly Point[]): readonly Point[] {
  let twice = 0;
  for (let i = 0; i < p.length; i++) {
    const [ax, ay] = p[i === 0 ? p.length - 1 : i - 1] as Point;
    const [bx, by] = p[i] as Point;
    twice += ax * by - bx * ay;
  }
  return twice < 0 ? [...p].reverse() : p;
}

/** The area two convex polygons (counter-clockwise) have in common. */
function common(p: readonly Point[], q: readonly Point[]): number {
  let out: Point[] = [...p];
  for (let i = 0; i < q.length; i++) {
    const [ax, ay] = q[i === 0 ? q.length - 1 : i - 1] as Point;
    const [bx, by] = q[i] as Point;
    const given = out;
    out = [];
    for (let j = 0; j < given.length; j++) {
      const [px, py] = given[j === 0 ? given.length - 1 : j - 1] as Point;
      const [cx, cy] = given[j] as Point;
      const sp = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      const sc = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const cut = (): Point => [px + ((cx - px) * sp) / (sp - sc), py + ((cy - py) * sp) / (sp - sc)];
      if (sc >= 0) {
        if (sp < 0) out.push(cut());
        out.push([cx, cy]);
      } else if (sp >= 0) out.push(cut());
    }
    if (out.length < 3) return 0;
  }
  return polygonArea(out);
}

/**
 * How much two convex shapes overlap: the area they have in common over the smaller one's, 0 to 1 (as the unit
 * reckons it). Their corners may go either way round.
 */
export function overlapShare(p: readonly Point[], q: readonly Point[]): number {
  const small = Math.min(polygonArea(p), polygonArea(q));
  if (!(small > 0)) return 0;
  const xs = (s: readonly Point[]): number[] => s.map((c) => c[0]);
  const ys = (s: readonly Point[]): number[] => s.map((c) => c[1]);
  if (
    Math.max(...xs(p)) <= Math.min(...xs(q)) ||
    Math.max(...xs(q)) <= Math.min(...xs(p)) ||
    Math.max(...ys(p)) <= Math.min(...ys(q)) ||
    Math.max(...ys(q)) <= Math.min(...ys(p))
  ) {
    return 0;
  }
  return Math.min(1, common(counterClockwise(p), counterClockwise(q)) / small);
}

/**
 * How deep two convex shapes cross: the separating-axis depth. Over the normals of the edges of both, the least that
 * their shadows on a normal overlap; 0 when they do not touch. Two semi-trailers that cross in a '+' overlap by little of
 * their area, but 2.5 m deep. Their corners may go either way round.
 */
export function crossDepth(p: readonly Point[], q: readonly Point[]): number {
  if (![...p, ...q].every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) return 0;
  let least = Infinity;
  for (const shape of [p, q]) {
    for (let i = 0; i < shape.length; i++) {
      const [ax, ay] = shape[i === 0 ? shape.length - 1 : i - 1] as Point;
      const [bx, by] = shape[i] as Point;
      const n = Math.hypot(bx - ax, by - ay);
      if (n < 1e-9) continue;
      const [ux, uy] = [(by - ay) / n, (ax - bx) / n];
      const lp = p.map(([x, y]) => x * ux + y * uy);
      const lq = q.map(([x, y]) => x * ux + y * uy);
      const both = Math.min(Math.max(...lp), Math.max(...lq)) - Math.max(Math.min(...lp), Math.min(...lq));
      if (both <= 0) return 0; // an axis that parts them
      least = Math.min(least, both);
    }
  }
  return least === Infinity ? 0 : least;
}

/**
 * The shortest move of shape `q` after which it overlaps `p` by `share` of the smaller one at most and crosses it
 * `cross` deep at most: along the axis of either that parts them with the least, as far as both need.
 */
function apart(p: readonly Point[], q: readonly Point[], share: number, cross: number): Point {
  const middle = (s: readonly Point[]): Point => [
    s.reduce((sum, c) => sum + c[0], 0) / s.length,
    s.reduce((sum, c) => sum + c[1], 0) / s.length,
  ];
  const [cp, cq] = [middle(p), middle(q)];
  let best: { depth: number; along: Point } | null = null;
  for (const shape of [counterClockwise(p), counterClockwise(q)]) {
    for (let i = 0; i < shape.length; i++) {
      const [ax, ay] = shape[i === 0 ? shape.length - 1 : i - 1] as Point;
      const [bx, by] = shape[i] as Point;
      const n = Math.hypot(bx - ax, by - ay);
      if (n < 1e-9) continue;
      const [ux, uy] = [(by - ay) / n, (ax - bx) / n]; // the edge's normal, out of the shape
      const lp = p.map(([x, y]) => x * ux + y * uy);
      const lq = q.map(([x, y]) => x * ux + y * uy);
      const ahead = (cq[0] - cp[0]) * ux + (cq[1] - cp[1]) * uy >= 0;
      const depth = ahead ? Math.max(...lp) - Math.min(...lq) : Math.max(...lq) - Math.min(...lp);
      if (best === null || depth < best.depth) best = { depth, along: ahead ? [ux, uy] : [-ux, -uy] };
    }
  }
  const { depth, along } = best as { depth: number; along: Point };
  // the share and the depth fall as q goes that way: halve the step 20 times
  let [lo, hi] = [0, 1];
  for (let round = 0; round < 20; round++) {
    const k = (lo + hi) / 2;
    const moved = q.map(([x, y]): Point => [x + along[0] * depth * k, y + along[1] * depth * k]);
    if (overlapShare(p, moved) <= share && crossDepth(p, moved) <= cross) hi = k;
    else lo = k;
  }
  return [along[0] * depth * hi, along[1] * depth * hi];
}

/** A vehicle as a view weighs it against the others: its shape, whether it is seen, and how sure it is. */
export interface ApartRow {
  /** What it is told by. */
  key: string;
  /** Its shape on the ground, in the place's coordinates. */
  shape: readonly Point[];
  /** 2: seen at that moment; 1: told then, but not seen (held); 0: neither. */
  seen: number;
  /** The higher, the surer: compared in turn. */
  rank: readonly number[];
}

/** Whether `a` is at least as seen and as sure as `b`. */
function atLeast(a: ApartRow, b: ApartRow): boolean {
  const left = [a.seen, ...a.rank];
  const right = [b.seen, ...b.rank];
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return (left[i] as number) > (right[i] as number);
  }
  return true;
}

/**
 * What a view does with vehicles on one spot (the unit's own rule): whose shapes overlap by more than `share` of the
 * smaller one, or cross more than `cross` metres deep (`crossDepth`). Of two such, the less seen one is left out; of two
 * seen alike, the less sure one is left out, or, when both are seen, moved out the shortest way to that share and that
 * depth if that is `step` metres at most. The most overlapping first, then the deepest, as the unit does; what four
 * rounds of that leave on one spot, the less seen or sure one, is left out. Gives those that are not drawn as they are:
 * null, left out; `[dx, dy]`, moved.
 */
export function keptApart(
  rows: readonly ApartRow[],
  share: number = OVERLAP,
  step: number = APART_STEP_M,
  cross: number = CROSS_M,
): Map<string, Point | null> {
  const live = new Map(rows.map((r) => [r.key, { ...r, shape: [...r.shape] }]));
  const out = new Map<string, Point | null>();
  /** How much two overlap and how deep they cross, when they are on one spot; else null. */
  const onOneSpot = (p: readonly Point[], q: readonly Point[]): [number, number] | null => {
    const [s, d] = [overlapShare(p, q), crossDepth(p, q)];
    return s > share || d > cross ? [s, d] : null;
  };
  /** The pairs on one spot, by their keys: the most overlapping first, then the deepest. */
  const spots = (): [string, string][] => {
    const keys = [...live.keys()].sort();
    const pairs: [number, number, string, string][] = [];
    for (let i = 0; i < keys.length; i++) {
      for (const b of keys.slice(i + 1)) {
        const a = keys[i] as string;
        const on = onOneSpot(live.get(a)!.shape, live.get(b)!.shape);
        if (on !== null) pairs.push([...on, a, b]);
      }
    }
    return pairs.sort((x, y) => y[0] - x[0] || y[1] - x[1]).map(([, , a, b]) => [a, b]);
  };
  for (let round = 0; round < 4; round++) {
    const pairs = spots();
    if (pairs.length === 0) break;
    for (const [a, b] of pairs) {
      const [ra, rb] = [live.get(a), live.get(b)];
      if (ra === undefined || rb === undefined || onOneSpot(ra.shape, rb.shape) === null) continue;
      const [keep, go] = atLeast(ra, rb) ? [ra, rb] : [rb, ra];
      const [dx, dy] =
        ra.seen === 2 && rb.seen === 2
          ? apart(keep.shape, go.shape, share * AT_LIMIT, cross * AT_LIMIT)
          : [Infinity, 0];
      const was = out.get(go.key) ?? [0, 0];
      if (Math.hypot(was[0] + dx, was[1] + dy) <= step) {
        go.shape = go.shape.map(([x, y]): Point => [x + dx, y + dy]);
        out.set(go.key, [was[0] + dx, was[1] + dy]);
      } else {
        live.delete(go.key);
        out.set(go.key, null);
      }
    }
  }
  for (let [first] = spots(); first !== undefined; [first] = spots()) {
    const [a, b] = first; // still on one spot: nothing moves now, so nothing new can overlap
    const go = atLeast(live.get(a)!, live.get(b)!) ? b : a;
    live.delete(go);
    out.set(go, null);
  }
  return out;
}

/** An object as the views draw it: where, and the shape of a vehicle (null: a dot). */
export interface Placed {
  readonly object: YardObject;
  /** Where it is drawn: where the unit says, or moved out of another vehicle's way. */
  readonly at: Point;
  /** The vehicle's shape there; null for a person, and for every object of a place whose coordinates are not metres. */
  readonly shape: Footprint | null;
}

/**
 * The key a vehicle is weighed by: its id, so that of two alike the first by id stays (the unit keeps the older visit),
 * then where it is in the answer (six digits, as the Rust views have it).
 */
function keyOf(o: YardObject, i: number): string {
  return `${o.id}\u0000${String(i).padStart(6, "0")}`;
}

/**
 * What a view draws of an answer: every object that has a position, a vehicle in its own shape (`footprint`), none
 * over another (`keptApart`): of two vehicles that overlap by more than a quarter or cross more than 0.75 m deep, the
 * one not seen at that moment is left out, or moved by 0.4 m at most. People are dots and are not weighed; nor are the
 * objects of a place whose coordinates are not metres (`metres` false), which are dots too.
 */
export function placedObjects(now: Now | null, metres: boolean): Placed[] {
  const placed = (now?.objects ?? []).flatMap((object): Placed[] => {
    const at = positionOf(object);
    if (at === null) return [];
    return [{ object, at, shape: object.kind === "person" || !metres ? null : footprint(object) }];
  });
  const time = now?.time?.getTime() ?? null;
  const rows = placed.flatMap((p, i): ApartRow[] => {
    if (p.shape === null) return [];
    const o = p.object;
    const seenAt = o.seen?.getTime() ?? null;
    const seen = seenAt !== null && time !== null && seenAt >= time - SEEN_MS ? 2 : o.cameras.length > 0 ? 1 : 0;
    return [{ key: keyOf(p.object, i), shape: p.shape.corners, seen, rank: [o.cameras.length, seenAt ?? -Infinity] }];
  });
  const put = keptApart(rows);
  return placed.flatMap((p, i): Placed[] => {
    const moved = put.get(keyOf(p.object, i));
    if (moved === undefined) return [p];
    if (moved === null) return [];
    const by = ([x, y]: Point): Point => [x + moved[0], y + moved[1]];
    const shape = p.shape as Footprint;
    return [
      {
        object: p.object,
        at: by(p.at),
        shape: { corners: shape.corners.map(by), front: shape.front?.map(by) ?? null },
      },
    ];
  });
}
