/**
 * A place in its own coordinates (metres, x to the right, y up): the part of it the views show, what each camera sees,
 * where a vehicle's outline and its front are, which cameras there were at a time, and a short line of what the unit
 * tells of a visit. The 2-D views and the 3-D scene draw from these.
 *
 * @module
 */
import {
  FrameObject,
  Visit,
  type Gate,
  type Load,
  type Now,
  type Place,
  type PlaceCamera,
  type Stream,
  type YardObject,
  type Zone,
} from "../models.js";
import { VisitReport } from "../report.js";
import { cargoWords, count, loadWords, noun } from "../text.js";

/** A point of a place, or of a canvas. */
export type Point = readonly [x: number, y: number];

/** A part of a place, in its coordinates: `[x0, y0, x1, y1]`, x to the right and y up. */
export type Area = readonly [x0: number, y0: number, x1: number, y1: number];

/** How far a camera's view is drawn, in metres. */
export const REACH_M = 10;
/** The room around a place's zones, gates and cameras, in metres. */
export const MARGIN_M = 8;
/** The size of a vehicle whose size the unit does not tell, of no type or a car: length, width, height in metres. */
export const VEHICLE_SIZE_M: readonly [number, number, number] = [4.5, 1.8, 1.6];
/**
 * The size of a vehicle of a type whose size the unit does not tell: length, width, height in metres. The length and
 * the width are the unit's own (what it checks its answers with, docs/UNIT.md 6.3); the height is for the 3-D view.
 */
export const TYPE_SIZES_M: ReadonlyMap<string, readonly [number, number, number]> = new Map([
  ["car", VEHICLE_SIZE_M],
  ["pickup", [5.5, 1.8, 1.9]],
  ["straight_truck", [9, 2.5, 3.5]],
  ["semi_trailer", [16.5, 2.5, 4]],
  ["utv", [3, 2.5, 1.9]],
  ["skid_steer", [3.5, 2.5, 2]],
  ["forklift", [3.5, 2.5, 2.2]],
  ["tractor", [5, 2.5, 2.9]],
  ["other_machinery", [6, 2.5, 3]],
  ["wheel_loader", [8, 2.5, 3.4]],
  ["freight_rail_wagon", [9, 2.5, 4]],
  ["locomotive", [9, 2.5, 4.3]],
]);
/** The size of a vehicle of a type the table does not know, as the unit takes it. */
export const OTHER_SIZE_M: readonly [number, number, number] = [9, 2.5, 3];
/** The size of a person: across, across, tall. */
export const PERSON_SIZE_M: readonly [number, number, number] = [0.6, 0.6, 1.75];

const RAD = Math.PI / 180;

/** Whether a place's coordinates are metres (or not said: then they are taken as metres). */
export function inMetres(place: Pick<Place, "units"> | null): boolean {
  return place === null || place.units === null || place.units === "m";
}

/** What a camera of a place sees from where it stands, to `reach`: where it stands, then an arc. */
export function fan(camera: PlaceCamera, reach: number = REACH_M): Point[] {
  const x = camera.x ?? 0;
  const y = camera.y ?? 0;
  const looks = (camera.looksDeg ?? 0) * RAD;
  const half = ((camera.fovDeg ?? 60) / 2) * RAD;
  const arc: Point[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = looks - half + (i * 2 * half) / 16;
    arc.push([x + reach * Math.cos(a), y + reach * Math.sin(a)]);
  }
  return [[x, y], ...arc];
}

/** The zones of a place that are areas: of three points or more. */
export function zonesOf(place: Place | null): Zone[] {
  return (place?.zones ?? []).filter((z) => z.polygon.length >= 3);
}

/** The gates of a place that are lines: of two points or more. */
export function gatesOf(place: Place | null): Gate[] {
  return (place?.gates ?? []).filter((g) => g.line.length >= 2);
}

/** The cameras of a place that stand somewhere. */
function placed(place: Place): PlaceCamera[] {
  return place.cameras.filter((c) => c.x !== null && c.y !== null);
}

/**
 * The part of a place to show: its zones, gates and cameras, what each camera sees to `reach`, and `margin` around them.
 * A place without any of them: the points given (where its objects are), with the margin around; null without those.
 */
export function areaOf(
  place: Place | null,
  points: readonly Point[] = [],
  reach: number = REACH_M,
  margin: number = MARGIN_M,
): Area | null {
  const parts: Point[] = [];
  for (const zone of place?.zones ?? []) parts.push(...zone.polygon);
  for (const gate of place?.gates ?? []) parts.push(...gate.line);
  for (const camera of place === null ? [] : placed(place)) parts.push(...fan(camera, reach));
  const all = parts.length ? parts : points;
  if (all.length === 0) return null;
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
}

/** Whether a point is inside an area. */
export function within(area: Area, [x, y]: Point): boolean {
  return x >= area[0] && x <= area[2] && y >= area[1] && y <= area[3];
}

/**
 * The cameras of a place that are drawn at a time: those that stand somewhere, without the stored recordings of
 * another time (a stream whose state is `stored` and whose data do not hold the time).
 */
export function camerasAt(place: Place | null, streams: ReadonlyMap<string, Stream>, time: Date | null): PlaceCamera[] {
  if (place === null) return [];
  return placed(place).filter((c) => {
    const s = streams.get(c.stream);
    if (s === undefined || s.state !== "stored" || time === null || s.start === null || s.end === null) return true;
    return time >= s.start && time <= s.end;
  });
}

/** The camera a view of a place's pictures shows when it is not told which: the first of the place's cameras. */
export function firstCamera(place: Place | null): string | null {
  return place?.cameras[0]?.stream ?? place?.streams[0] ?? null;
}

/** A stream's name, else its id. */
export function streamName(streams: ReadonlyMap<string, Stream>, id: string): string {
  return streams.get(id)?.name || id;
}

/** The streams of a list, by id. */
export function streamsById(
  streams: ReadonlyMap<string, Stream> | readonly Stream[] | null | undefined,
): Map<string, Stream> {
  if (streams === null || streams === undefined) return new Map();
  if (streams instanceof Map) return new Map(streams as ReadonlyMap<string, Stream>);
  return new Map((streams as readonly Stream[]).map((s) => [s.id, s]));
}

/** The visit an object of a place belongs to, else its own id: what the chosen visits are told by. */
export function visitOf(o: Pick<YardObject, "id" | "visit">): string {
  return o.visit ?? o.id;
}

/** Where an object is, as a point; null when the unit does not say. */
export function positionOf(o: Pick<YardObject, "x" | "y">): Point | null {
  return o.x === null || o.y === null ? null : [o.x, o.y];
}

/** Where every object of a moment is. */
export function positionsOf(now: Now | null): Point[] {
  return (now?.objects ?? []).map(positionOf).filter((p): p is Point => p !== null);
}

/**
 * The size of an object: length, width, height in metres. A vehicle's is the unit's (`sizeM`, when it gives a length
 * and a width); else its type's (`TYPE_SIZES_M`; a type the table does not know: `OTHER_SIZE_M`); else, of no type, a
 * car's (`VEHICLE_SIZE_M`). A person is 0.6 by 0.6 m and 1.75 m tall, unless the unit says otherwise.
 */
export function sizeOf(o: Pick<YardObject, "kind" | "type" | "sizeM">): readonly [number, number, number] {
  if (o.sizeM !== null && o.sizeM[0] > 0 && o.sizeM[1] > 0) return o.sizeM;
  if (o.kind === "person") return PERSON_SIZE_M;
  return o.type ? (TYPE_SIZES_M.get(o.type) ?? OTHER_SIZE_M) : VEHICLE_SIZE_M;
}

/**
 * Where a vehicle stands, as the unit tells it: four corners (a rectangle turned to its heading) and a triangle at its
 * front; or, when the unit does not know which way it heads, eight corners (a regular octagon as wide as the vehicle:
 * what it covers whichever way it lies) and no front.
 */
export interface Footprint {
  corners: readonly Point[];
  /** Null when the unit does not know which way it heads. */
  front: readonly Point[] | null;
}

/**
 * A vehicle's shape on the ground, the unit's own (docs/UNIT.md 6.3): a rectangle of its length and width
 * (`sizeOf`) around where it is, turned to its heading (counter-clockwise from the x axis, as the unit gives it), with a
 * triangle at its front that points where it heads. Without a heading: a regular octagon around where it is, as wide
 * as the vehicle (its corners at 22.5° + k · 45°), never a rectangle that points nowhere.
 */
export function footprint(o: YardObject): Footprint | null {
  const at = positionOf(o);
  if (at === null) return null;
  const [length, width] = sizeOf(o);
  if (o.headingDeg === null) {
    const r = width / 2 / Math.cos(Math.PI / 8);
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k): Point => {
      const a = ((2 * k + 1) * Math.PI) / 8;
      return [at[0] + r * Math.cos(a), at[1] + r * Math.sin(a)];
    });
    return { corners, front: null };
  }
  const c = Math.cos(o.headingDeg * RAD);
  const s = Math.sin(o.headingDeg * RAD);
  const turned = (u: number, v: number): Point => [at[0] + u * c - v * s, at[1] + u * s + v * c];
  const [l, w] = [length / 2, width / 2];
  const corners = [turned(l, w), turned(l, -w), turned(-l, -w), turned(-l, w)];
  const back = Math.max(0, l - Math.min(1, length / 3));
  const front = [turned(l, 0), turned(back, w * 0.6), turned(back, -w * 0.6)];
  return { corners, front };
}

/** The types whose trailers are told. */
const WITH_TRAILERS = new Set(["semi_trailer", "straight_truck", "tractor"]);

/**
 * Each trailer's load, front first, when the unit tells it (`Load.perTrailer`, of a rig of two trailers or more):
 * `front 50-75 % full, rear not visible`; `both 75-100 % full` (`all ...` of three or more) when they are alike. Null
 * when the unit does not tell it, or tells nothing of any trailer.
 */
export function trailerFacts(load: Load | null): string | null {
  const rows = load?.perTrailer ?? [];
  const said = rows.map((t) => loadWords(t));
  if (rows.length < 2 || said.every((w) => w === null)) return null;
  const each = said.map((w) => w ?? "not known");
  if (new Set(each).size === 1) return `${rows.length === 2 ? "both" : "all"} ${each[0]}`;
  return rows.map((t, i) => `${t.position} ${each[i]}`).join(", ");
}

/**
 * A short line of what the unit tells of a visit or of an object, the facts joined with ` · `: its type in words, its
 * trailers, its load and its cargo (`semi-trailer · 1 trailer · 25-50 % full · about 12 block trays`); of a person the
 * vest and the hat (`person · hi-vis vest · no hard hat`). When the unit tells each trailer's load, that is the load:
 * `semi-trailer · 2 trailers · front 50-75 % full, rear not visible` (`trailerFacts`). The words are the SDK's own.
 */
export function facts(item: Visit | VisitReport | YardObject | FrameObject): string {
  const it = item instanceof VisitReport ? item.visit : item;
  const parts = [noun(it.type, it.kind)];
  if (it instanceof Visit) {
    const trailers = it.trailers ?? 0;
    if (trailers > 0 && WITH_TRAILERS.has(it.type ?? "")) parts.push(count(trailers, "trailer", "trailers"));
    const hiVis = it.person?.hiVis ?? null;
    const hardHat = it.person?.hardHat ?? null;
    if (hiVis !== null) parts.push(hiVis ? "hi-vis vest" : "no hi-vis vest");
    if (hardHat !== null) parts.push(hardHat ? "hard hat" : "no hard hat");
  }
  if (!(it instanceof FrameObject)) {
    const load = trailerFacts(it.load) ?? loadWords(it.load);
    const cargo = cargoWords(it.cargo);
    if (load !== null) parts.push(load);
    if (cargo !== null) parts.push(cargo);
  }
  return parts.join(" · ");
}

/** An object's type in words: `semi-trailer`, `car`, `person`, `vehicle`. */
export function typeWords(o: Pick<YardObject, "type" | "kind">): string {
  return noun(o.type, o.kind);
}
