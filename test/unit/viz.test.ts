// The views of pdigger-outdoors-sdk/viz: what they draw (their draw lists and scene graphs), not pixels.
import { Window } from "happy-dom";
import * as THREE from "three";
import { afterAll, describe, expect, it } from "vitest";
import type { VisitMessage } from "pdigger-outdoors-sdk";
import { Event, Frame, Now, Place, Replay, Stream, Visit, VisitReport, type JsonObject } from "pdigger-outdoors-sdk";
import { makeEvent, makeVisit } from "pdigger-outdoors-sdk/testing";
import {
  APART_STEP_M,
  CROSS_M,
  DEFAULT_PALETTE,
  EventFeed,
  MapCanvas,
  OVERLAP,
  OverlayCanvas,
  SceneView,
  areaOf,
  cameraColors,
  crossDepth,
  facts,
  fan,
  focusColors,
  footprint,
  keptApart,
  objectAt,
  overlapShare,
  palette,
  placedObjects,
  trailerFacts,
  type ApartRow,
  type Point,
  type Shape,
} from "pdigger-outdoors-sdk/viz";
import { seeded } from "../../src/internal/policy.js";
import { polygonArea } from "../../src/viz/apart.js";
import { readMessage } from "../../src/messages.js";
import {
  bounds,
  contextOf,
  corners,
  font,
  freest,
  kept,
  labelBox,
  measure,
  overlap,
  paint,
} from "../../src/viz/draw.js";
import {
  camerasAt,
  firstCamera,
  inMetres,
  positionOf,
  positionsOf,
  sizeOf,
  streamName,
  streamsById,
  typeWords,
  visitOf,
  within,
} from "../../src/viz/place.js";
import { RecordingContext } from "../helpers/context2d.js";
import { text } from "../helpers/support.js";

const [TEAL, BLUE, ORANGE, PURPLE, YELLOW, RED] = DEFAULT_PALETTE.focus;
const TIME = "2026-12-03T06:57:00.000Z";

/**
 * A place of 40 m by 4 m: two zones and two gates (and one of each with too few points to be one), three cameras (two
 * that stand somewhere, one that does not).
 */
const PLACE = Place.read({
  id: "yard",
  name: "Yard",
  units: "m",
  streams: ["cam-1", "cam-2", "cam-3"],
  zones: [
    {
      id: "scale",
      name: "Scale",
      polygon: [
        [0, 0],
        [20, 0],
        [20, 4],
        [0, 4],
      ],
    },
    {
      id: "queue",
      name: null,
      polygon: [
        [-20, 0],
        [0, 0],
        [0, 4],
        [-20, 4],
      ],
    },
    {
      id: "odd",
      name: "Odd",
      polygon: [
        [0, 0],
        [1, 1],
      ],
    },
  ],
  gates: [
    {
      id: "barrier",
      name: "Barrier",
      line: [
        [22, -2],
        [22, 6],
      ],
    },
    {
      id: "exit",
      name: null,
      line: [
        [-22, -2],
        [-22, 6],
      ],
    },
    { id: "odd", name: "Odd", line: [[1, 1]] },
  ],
  cameras: [
    { stream: "cam-1", x: 0, y: -10, height: 6, fov_deg: 90, looks_deg: 90 },
    { stream: "cam-2", x: 10, y: 14, height: null, fov_deg: null, looks_deg: null },
    { stream: "cam-3", x: null, y: null },
  ],
});

/** A vehicle of the place as the unit sends it. */
function vehicle(id: string, x: number | null, y: number | null, more: JsonObject = {}): JsonObject {
  return {
    id,
    visit: id,
    kind: "vehicle",
    type: "semi_trailer",
    position: x === null || y === null ? null : { x, y },
    heading_deg: 0,
    size_m: [16, 2.5, 3.5],
    boxes: {},
    ...more,
  };
}

/** What is at the place: a semi-trailer on the scale, a car in the queue, a person, and one whose place is not known. */
function nowOf(objects: JsonObject[] = [], time: string | null = TIME, place = "yard"): Now {
  return Now.read({ place, time, objects });
}

const NOW = nowOf([
  vehicle("V1", 10, 2, {
    load: { state: "loaded", band: [25, 50] },
    boxes: { "cam-1": [0.1, 0.2, 0.5, 0.6], "cam-2": [0.6, 0.1, 0.9, 0.4] },
  }),
  vehicle("V2", -10, 2, { type: "car", size_m: null, heading_deg: null, boxes: { "cam-1": [0.6, 0.5, 0.8, 0.7] } }),
  {
    id: "P1",
    visit: "P1",
    kind: "person",
    type: "human",
    position: { x: 5, y: -3 },
    boxes: { "cam-1": [0.0, 0.0, 0.05, 0.2] },
  },
  vehicle("V3", null, null),
  vehicle("V4", 100, 100, { visit: null }),
]);

const roles = (shapes: readonly Shape[], role: string): Shape[] => shapes.filter((s) => s.role === role);
const ofKind = <K extends Shape["kind"]>(shapes: readonly Shape[], kind: K): Extract<Shape, { kind: K }>[] =>
  shapes.filter((s): s is Extract<Shape, { kind: K }> => s.kind === kind);

describe("colours", () => {
  it("the deck's colours, and some replaced", () => {
    expect(palette()).toEqual(DEFAULT_PALETTE);
    expect(palette({ text: "#000000" })).toEqual({ ...DEFAULT_PALETTE, text: "#000000" });
    expect(Object.isFrozen(DEFAULT_PALETTE)).toBe(true);
  });

  it("the chosen visits: in turn, round and round, or as given", () => {
    expect(focusColors(null).size).toBe(0);
    expect(focusColors(undefined).size).toBe(0);
    const seven = focusColors(["a", "b", "c", "d", "e", "f", "g"]);
    expect([...seven.values()]).toEqual([TEAL, BLUE, ORANGE, PURPLE, YELLOW, RED, TEAL]);
    expect([...focusColors(new Map([["a", "#123456"]]))]).toEqual([["a", "#123456"]]);
    expect([...focusColors({ a: "#123456", b: "#654321" })]).toEqual([
      ["a", "#123456"],
      ["b", "#654321"],
    ]);
    expect(focusColors(["a"], palette({ focus: [] })).get("a")).toBe("#ffffff");
  });

  it("each camera of a place in its own colour, in the place's order", () => {
    expect([...cameraColors(PLACE)]).toEqual([
      ["cam-1", BLUE],
      ["cam-2", ORANGE],
      ["cam-3", PURPLE],
    ]);
    expect(cameraColors(null).size).toBe(0);
    expect(cameraColors(undefined).size).toBe(0);
  });
});

describe("a place in its own coordinates", () => {
  it("metres, unless the place says other units", () => {
    expect(inMetres(null)).toBe(true);
    expect(inMetres(PLACE)).toBe(true);
    expect(inMetres(Place.read({ id: "p", units: null }))).toBe(true);
    expect(inMetres(Place.read({ id: "p", units: "relative" }))).toBe(false);
  });

  it("what a camera sees: where it stands, then an arc to the reach, counter-clockwise from x", () => {
    const [cam1, cam2, cam3] = PLACE.cameras;
    const view = fan(cam1!, 10);
    expect(view).toHaveLength(18);
    expect(view[0]).toEqual([0, -10]);
    const [first, middle, last] = [view[1]!, view[9]!, view[17]!];
    expect(first[0]).toBeCloseTo(10 * Math.cos(Math.PI / 4));
    expect(first[1]).toBeCloseTo(-10 + 10 * Math.sin(Math.PI / 4));
    expect(middle[0]).toBeCloseTo(0);
    expect(middle[1]).toBeCloseTo(0); // straight up: it looks at 90°
    expect(last[0]).toBeCloseTo(-10 * Math.cos(Math.PI / 4));
    for (const p of view.slice(1)) expect(Math.hypot(p[0], p[1] + 10)).toBeCloseTo(10);
    // a camera that says little: it looks along x with 60°, and one that stands nowhere stands at 0, 0
    const plain = fan(cam2!);
    expect(plain[1]![1]).toBeCloseTo(14 - 10 * Math.sin(Math.PI / 6));
    expect(plain[17]![0]).toBeCloseTo(10 + 10 * Math.cos(Math.PI / 6));
    expect(fan(cam3!, 1)[0]).toEqual([0, 0]);
  });

  it("the part to show: zones, gates and views with room around, else where things are", () => {
    expect(areaOf(PLACE)).toEqual([-30, -18, 30, 27]);
    expect(areaOf(PLACE, [], 10, 0)).toEqual([-22, -10, 22, 19]);
    expect(
      areaOf(
        null,
        [
          [1, 2],
          [3, -4],
        ],
        10,
        1,
      ),
    ).toEqual([0, -5, 4, 3]);
    expect(areaOf(Place.read({ id: "p" }), [[0, 0]], 10, 2)).toEqual([-2, -2, 2, 2]);
    expect(areaOf(null)).toBeNull();
    expect(within([0, 0, 2, 2], [1, 1])).toBe(true);
    expect(within([0, 0, 2, 2], [3, 1])).toBe(false);
    expect(within([0, 0, 2, 2], [1, -1])).toBe(false);
  });

  it("the cameras there were at a time", () => {
    const stream = (id: string, state: string, from: string | null, to: string | null): Stream =>
      Stream.read({ id, name: `Camera ${id}`, state, from, to });
    const streams = streamsById([
      stream("cam-1", "stored", "2026-12-03T05:00:00Z", "2026-12-03T06:00:00Z"),
      stream("cam-2", "live", "2026-12-03T05:00:00Z", "2026-12-03T06:00:00Z"),
    ]);
    const ids = (time: Date | null, s = streams): string[] => camerasAt(PLACE, s, time).map((c) => c.stream);
    expect(ids(new Date(TIME))).toEqual(["cam-2"]);
    expect(ids(new Date("2026-12-03T05:30:00Z"))).toEqual(["cam-1", "cam-2"]);
    expect(ids(new Date("2026-12-03T04:30:00Z"))).toEqual(["cam-2"]);
    expect(ids(null)).toEqual(["cam-1", "cam-2"]);
    expect(ids(new Date(TIME), streamsById([stream("cam-1", "stored", null, null)]))).toEqual(["cam-1", "cam-2"]);
    expect(ids(new Date(TIME), streamsById([stream("cam-1", "stored", "2026-12-03T05:00:00Z", null)]))).toEqual([
      "cam-1",
      "cam-2",
    ]);
    expect(camerasAt(null, streams, null)).toEqual([]);
    expect(streamName(streams, "cam-1")).toBe("Camera cam-1");
    expect(streamName(streams, "cam-9")).toBe("cam-9");
    expect(streamName(streamsById([Stream.read({ id: "cam-1", name: "" })]), "cam-1")).toBe("cam-1");
    expect(streamsById(streams)).toEqual(streams);
    expect(streamsById(streams)).not.toBe(streams);
    expect(streamsById(null).size).toBe(0);
    expect(streamsById(undefined).size).toBe(0);
  });

  it("the camera a picture shows when none is named", () => {
    expect(firstCamera(PLACE)).toBe("cam-1");
    expect(firstCamera(Place.read({ id: "p", streams: ["s-1"] }))).toBe("s-1");
    expect(firstCamera(Place.read({ id: "p" }))).toBeNull();
    expect(firstCamera(null)).toBeNull();
  });

  it("objects: their visits, where they are, their sizes", () => {
    const [v1, v2, p1, v3, v4] = NOW.objects;
    expect([visitOf(v1!), visitOf(v4!)]).toEqual(["V1", "V4"]);
    expect(positionOf(v1!)).toEqual([10, 2]);
    expect(positionOf(v3!)).toBeNull();
    expect(positionOf({ x: 1, y: null })).toBeNull();
    expect(positionsOf(NOW)).toEqual([
      [10, 2],
      [-10, 2],
      [5, -3],
      [100, 100],
    ]);
    expect(positionsOf(null)).toEqual([]);
    expect(sizeOf(v1!)).toEqual([16, 2.5, 3.5]);
    expect(sizeOf(v2!)).toEqual([4.5, 1.8, 1.6]);
    expect(sizeOf(p1!)).toEqual([0.6, 0.6, 1.75]);
    // not sized by the unit: its type's length and width, as the unit takes them; a type it does not know: 9 by 2.5 m
    const sized = (type: string | null, size_m: number[] | null = null): readonly number[] =>
      sizeOf(Now.read({ place: "p", objects: [vehicle("S", 0, 0, { type, size_m })] }).objects[0]!);
    expect(sizeOf({ kind: "vehicle", type: "semi_trailer", sizeM: null })).toEqual([16.5, 2.5, 4]);
    expect(sized("pickup")).toEqual([5.5, 1.8, 1.9]);
    expect(sized("wheel_loader")).toEqual([8, 2.5, 3.4]);
    expect(sized("bus")).toEqual([9, 2.5, 3]);
    expect(sized("toString")).toEqual([9, 2.5, 3]);
    expect(sized("")).toEqual([4.5, 1.8, 1.6]);
    expect(sized(null)).toEqual([4.5, 1.8, 1.6]);
    expect(sized("straight_truck", [0, 2.4, 3])).toEqual([9, 2.5, 3.5]); // a size without a length is none
    expect(sized("straight_truck", [8, 0, 3])).toEqual([9, 2.5, 3.5]);
    expect([typeWords(v1!), typeWords(v2!), typeWords(p1!)]).toEqual(["semi-trailer", "car", "person"]);
  });

  it("a vehicle's outline turned to its heading, and its front", () => {
    const [v1, v2, , v3] = NOW.objects;
    const ahead = footprint(v1!)!;
    expect(ahead.corners).toEqual([
      [18, 3.25],
      [18, 0.75],
      [2, 0.75],
      [2, 3.25],
    ]);
    expect(ahead.front).toEqual([
      [18, 2],
      [17, 2.75],
      [17, 1.25],
    ]);
    const north = footprint(Now.read({ place: "p", objects: [vehicle("N", 0, 0, { heading_deg: 90 })] }).objects[0]!)!;
    const [tip] = north.front!;
    expect(tip![0]).toBeCloseTo(0);
    expect(tip![1]).toBeCloseTo(8); // it heads up, y
    // a heading not known: a regular octagon as wide as the car (1.8 m across its sides), never a rectangle at 0°
    const unknown = footprint(v2!)!;
    expect(unknown.front).toBeNull();
    expect(unknown.corners).toHaveLength(8);
    expect(bounds(unknown.corners).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([-10.9, 1.1, -9.1, 2.9]);
    const [first] = unknown.corners;
    expect(Math.atan2(first![1] - 2, first![0] + 10)).toBeCloseTo(Math.PI / 8);
    expect(polygonArea(unknown.corners)).toBeCloseTo(8 * 0.9 * 0.9 * Math.tan(Math.PI / 8)); // 2.68 m²
    const short = footprint(
      Now.read({ place: "p", objects: [vehicle("S", 0, 0, { size_m: [1.5, 1, 1] })] }).objects[0]!,
    )!;
    expect(short.front![1]![0]).toBeCloseTo(0.25);
    expect(footprint(v3!)).toBeNull();
  });

  it("the facts of a visit or an object in a line", () => {
    const visit = Visit.read(
      makeVisit("V1", {
        trailers: 1,
        load: { state: "loaded", band: [25, 50] },
        cargo: { kind: "block_trays", count: 12, fixed: false },
      }),
    );
    expect(facts(visit)).toBe("semi-trailer · 1 trailer · 25-50 % full · about 12 block trays");
    expect(facts(new VisitReport(visit))).toBe(facts(visit));
    expect(facts(Visit.read(makeVisit("V2", { type: "car", trailers: 2 })))).toBe("car");
    expect(facts(Visit.read(makeVisit("V3", { type: null, trailers: 2 })))).toBe("vehicle");
    const person = (more: JsonObject): string =>
      facts(Visit.read(makeVisit("P1", { kind: "person", person: { hi_vis: null, hard_hat: null, ...more } })));
    expect(person({ hi_vis: true, hard_hat: false })).toBe("person · hi-vis vest · no hard hat");
    expect(person({ hi_vis: false, hard_hat: true })).toBe("person · no hi-vis vest · hard hat");
    expect(person({})).toBe("person");
    const [v1, , p1] = NOW.objects;
    expect(facts(v1!)).toBe("semi-trailer · 25-50 % full");
    expect(facts(p1!)).toBe("person");
    const frame = Frame.read({ stream: "cam-1", g: 1, time: TIME, objects: [{ id: "t1", kind: "vehicle", load: {} }] });
    expect(facts(frame.objects[0]!)).toBe("vehicle");
  });

  it("each trailer's load, when the unit tells it", () => {
    const rig = (...rows: JsonObject[]): Visit =>
      Visit.read(
        makeVisit("R1", { trailers: rows.length, load: { state: "loaded", band: [50, 75], per_trailer: rows } }),
      );
    const front = { position: "front", state: "loaded", band: [50, 75], text: "loaded, about 50-75 % full" };
    const rear = { position: "rear", state: "hidden", band: null, text: null };
    expect(facts(rig(front, rear))).toBe("semi-trailer · 2 trailers · front 50-75 % full, rear not visible");
    expect(facts(rig(front, { ...front, position: "rear" }))).toBe("semi-trailer · 2 trailers · both 50-75 % full");
    const empty = { position: "front", state: "empty", band: null, text: null };
    expect(trailerFacts(rig(empty, empty, empty).load)).toBe("all empty");
    expect(trailerFacts(rig(front, { position: "rear", state: null }).load)).toBe("front 50-75 % full, rear not known");
    // nothing told of any trailer, or of one only, or no rig: the load as a whole
    const unknown = { position: "front", state: null };
    expect(facts(rig(unknown, { ...unknown, position: "rear" }))).toBe("semi-trailer · 2 trailers · 50-75 % full");
    expect(facts(rig(front))).toBe("semi-trailer · 1 trailer · 50-75 % full");
    expect(trailerFacts(null)).toBeNull();
    const [v1] = NOW.objects;
    expect(trailerFacts(v1!.load)).toBeNull();
    const object = Now.read({ place: "p", objects: [vehicle("O", 0, 0, { load: { per_trailer: [front, rear] } })] });
    expect(facts(object.objects[0]!)).toBe("semi-trailer · front 50-75 % full, rear not visible");
  });
});

describe("draw lists", () => {
  it("words: their font, how wide they are, a label's box", () => {
    const c = new RecordingContext();
    expect(font(14.44)).toBe('600 14.4px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif');
    expect(measure(c.ctx, "abcd", 10)).toBe(20);
    expect(c.font).toBe("10px sans-serif"); // as it was
    expect(labelBox(c.ctx, "abcd", 10, [5, 6])).toEqual([5, 6, 35, 22]);
  });

  it("boxes: kept on the canvas, how much they overlap, the freest", () => {
    expect(kept([-5, -5, 5, 5], 100, 50)).toEqual([0, 0, 10, 10]);
    expect(kept([95, 45, 105, 55], 100, 50)).toEqual([90, 40, 100, 50]);
    expect(kept([10, 10, 20, 20], 100, 50)).toEqual([10, 10, 20, 20]);
    expect(kept([10, 10, 130, 20], 100, 50)).toEqual([0, 10, 120, 20]); // wider than the canvas: from its left
    expect(kept([-30, 40, 90, 110], 100, 50)).toEqual([0, 0, 120, 70]); // and taller: from its top
    expect(overlap([0, 0, 10, 10], [5, 5, 15, 15])).toBe(25);
    expect(overlap([0, 0, 10, 10], [10, 0, 20, 10])).toBe(0);
    expect(overlap([0, 0, 10, 10], [0, 20, 10, 30])).toBe(0);
    const taken = [[0, 0, 10, 10] as const];
    expect(
      freest(
        [
          [5, 5, 15, 15],
          [20, 0, 30, 10],
        ],
        taken,
        100,
        100,
      ),
    ).toEqual([20, 0, 30, 10]);
    expect(
      freest(
        [
          [5, 5, 15, 15],
          [2, 2, 12, 12],
        ],
        taken,
        100,
        100,
      ),
    ).toEqual([5, 5, 15, 15]);
    expect(freest([[-10, 50, 0, 60]], [], 100, 100)).toEqual([0, 50, 10, 60]);
    expect(
      freest(
        [
          [-10, 50, 0, 60],
          [50, 50, 60, 60],
        ],
        [],
        100,
        100,
      ),
    ).toEqual([50, 50, 60, 60]); // one that fits
    expect(corners([1, 2, 3, 4])).toEqual([
      [1, 2],
      [3, 2],
      [3, 4],
      [1, 4],
    ]);
  });

  it("what is under a point: the object on top", () => {
    const shapes: Shape[] = [
      {
        kind: "polygon",
        role: "zone",
        id: "scale",
        points: corners([0, 0, 100, 100]),
        fill: "#000",
        stroke: null,
        width: 0,
        alpha: 1,
      },
      {
        kind: "polygon",
        role: "vehicle",
        id: "V1",
        points: corners([10, 10, 30, 30]),
        fill: "#000",
        stroke: null,
        width: 0,
        alpha: 1,
      },
      {
        kind: "polygon",
        role: "vehicle",
        points: corners([10, 10, 30, 30]),
        fill: "#000",
        stroke: null,
        width: 0,
        alpha: 1,
      },
      {
        kind: "circle",
        role: "person",
        id: "P1",
        at: [50, 50],
        r: 5,
        fill: "#000",
        stroke: "#fff",
        width: 2,
        alpha: 1,
      },
      {
        kind: "label",
        role: "label",
        id: "V2",
        box: [20, 20, 40, 25],
        text: "car",
        color: "#fff",
        background: "#000",
        size: 10,
      },
      { kind: "text", role: "label", id: "V3", at: [80, 80], text: "car", color: "#fff", size: 10, align: "left" },
    ];
    expect(objectAt(shapes, 15, 15)).toBe("V1");
    expect(objectAt(shapes, 25, 22)).toBe("V2");
    expect(objectAt(shapes, 55.9, 50)).toBe("P1");
    expect(objectAt(shapes, 56.1, 50)).toBeNull();
    expect(objectAt(shapes, 80, 80)).toBeNull();
    expect(objectAt(shapes, 90, 5)).toBeNull();
    expect(objectAt(shapes, 35, 15)).toBeNull();
  });

  it("paints every kind of shape on a context", () => {
    const c = new RecordingContext(100, 50);
    const image = { width: 10, height: 10 } as unknown as CanvasImageSource;
    paint(
      c.ctx,
      [
        { kind: "image", role: "picture", image, box: [0, 0, 100, 50] },
        {
          kind: "polygon",
          role: "zone",
          points: corners([0, 0, 10, 10]),
          fill: "#111",
          stroke: "#222",
          width: 2,
          alpha: 0.5,
        },
        { kind: "polygon", role: "box", points: corners([0, 0, 10, 10]), fill: null, stroke: null, width: 0, alpha: 1 },
        {
          kind: "line",
          role: "trail",
          points: [
            [0, 0],
            [5, 5],
          ],
          color: "#333",
          width: 3,
          alpha: 0.4,
        },
        { kind: "circle", role: "camera", at: [5, 5], r: 2, fill: "#444", stroke: null, width: 0, alpha: 1 },
        { kind: "text", role: "name", at: [5, 5], text: "Scale", color: "#555", size: 10, align: "center" },
        { kind: "label", role: "label", box: [0, 0, 30, 16], text: "car", color: "#666", background: "#777", size: 10 },
      ],
      100,
      50,
    );
    expect(c.of("clearRect")[0]!.args).toEqual([0, 0, 100, 50]);
    expect(c.of("drawImage")[0]!.args).toEqual([image, 0, 0, 100, 50]);
    expect(c.of("fill").map((x) => x.args)).toEqual([
      ["#111", 0.5],
      ["#444", 1],
      ["#777", 1],
    ]);
    expect(c.of("stroke").map((x) => x.args)).toEqual([
      ["#222", 2, 1],
      ["#333", 3, 0.4],
    ]);
    expect(c.of("fillText").map((x) => x.args.slice(0, 4).concat(x.args[5]))).toEqual([
      ["Scale", 5, 5, "#555", "center"],
      ["car", 5, 8, "#666", "left"],
    ]);
    expect(c.of("closePath")).toHaveLength(3); // the two polygons and the label's box
    expect(c.of("save")).toHaveLength(c.of("restore").length);
  });

  it("draws on a canvas's context, or on a context", () => {
    const c = new RecordingContext();
    expect(contextOf(c.ctx)).toBe(c.ctx);
    expect(contextOf({ getContext: () => c })).toBe(c);
    expect(() => contextOf({ getContext: () => null })).toThrow("the canvas has no 2-D context");
  });
});

describe("no two vehicles on one spot", () => {
  /** A rectangle `w` by `h` around (x, y), its corners counter-clockwise. */
  const rect = (x: number, y: number, w = 4, h = 2): Point[] => [
    [x - w / 2, y - h / 2],
    [x + w / 2, y - h / 2],
    [x + w / 2, y + h / 2],
    [x - w / 2, y + h / 2],
  ];
  /** A vehicle `l` by `w` around (x, y), turned `deg` counter-clockwise from x. */
  const turned = (x: number, y: number, deg: number, l: number, w: number): Point[] => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    return rect(0, 0, l, w).map(([u, v]): Point => [x + u * c - v * s, y + u * s + v * c]);
  };
  /** A semi-trailer, 16.5 by 2.5 m. */
  const semi = (x: number, y: number, deg = 0): Point[] => turned(x, y, deg, 16.5, 2.5);
  /** A car, 4.5 by 1.8 m. */
  const car = (x: number, y: number, deg = 0): Point[] => turned(x, y, deg, 4.5, 1.8);
  /** A vehicle `w` wide whose heading is not known: an octagon. */
  const octagon = (x: number, y: number, w = 1.8): Point[] =>
    [0, 1, 2, 3, 4, 5, 6, 7].map((k): Point => {
      const [r, a] = [w / 2 / Math.cos(Math.PI / 8), ((2 * k + 1) * Math.PI) / 8];
      return [x + r * Math.cos(a), y + r * Math.sin(a)];
    });
  const row = (key: string, shape: Point[], seen = 2, rank: number[] = [0]): ApartRow => ({ key, shape, seen, rank });
  /** A diamond whose box overlaps a car's, though it does not. */
  const diamond: Point[] = [
    [3.5, 1.5],
    [2.5, 2.5],
    [1.5, 1.5],
    [2.5, 0.5],
  ];

  it("how much two shapes overlap: of the smaller one, whichever way round their corners go", () => {
    expect([OVERLAP, CROSS_M, APART_STEP_M]).toEqual([0.25, 0.75, 0.4]);
    expect(overlapShare(rect(0, 0), rect(0, 0))).toBeCloseTo(1);
    expect(overlapShare(rect(0, 0), rect(2, 0))).toBeCloseTo(0.5);
    expect(overlapShare(rect(0, 0), [...rect(2, 0)].reverse())).toBeCloseTo(0.5);
    expect(overlapShare(rect(0, 0, 4, 2), rect(0, 0, 1, 1))).toBeCloseTo(1); // all of the smaller one
    expect(overlapShare(rect(0, 0), rect(10, 0))).toBe(0);
    expect(overlapShare(rect(0, 0), rect(0, 3))).toBe(0);
    expect(overlapShare(rect(0, 0, 3.6, 1.6), diamond)).toBe(0); // their boxes overlap, they do not
    expect(overlapShare(rect(0, 0), rect(0, 0, 0, 2))).toBe(0); // a shape of no area
    expect(polygonArea(rect(0, 0))).toBe(8);
  });

  it("how deep two shapes cross: over the normals of both, the least that their shadows overlap", () => {
    // two semi-trailers in a '+': 0.15 of the smaller one, but 2.5 m deep
    expect(overlapShare(semi(0, 0), semi(0, 0, 90))).toBeCloseTo(0.1515, 4);
    expect(crossDepth(semi(0, 0), semi(0, 0, 90))).toBeCloseTo(2.5, 9);
    // end to end, 1 m: 0.06 of the smaller one, 1 m deep
    expect(overlapShare(semi(0, 0), semi(15.5, 0))).toBeCloseTo(0.0606, 4);
    expect(crossDepth(semi(0, 0), semi(15.5, 0))).toBeCloseTo(1, 9);
    // two cars in a 'V': 0.11 of the smaller one, 0.99 m deep
    expect(overlapShare(car(0, 0), car(3.34, 1.59, 45))).toBeCloseTo(0.1127, 4);
    expect(crossDepth(car(0, 0), car(3.34, 1.59, 45))).toBeCloseTo(0.99135, 4);
    // two octagons as wide as a car, 1 m apart: 0.8 m deep, whichever way round their corners go
    expect(crossDepth(octagon(0, 0), [...octagon(1, 0)].reverse())).toBeCloseTo(0.8, 9);
    // touching, or apart: 0
    expect(crossDepth(rect(0, 0), rect(4, 0))).toBe(0);
    expect(crossDepth(rect(0, 0), rect(10, 0))).toBe(0);
    expect(crossDepth(rect(0, 0, 3.6, 1.6), diamond)).toBe(0);
    // a corner told twice is no edge; shapes without an edge, or with a corner that is not a number: 0
    expect(crossDepth([...rect(0, 0), [-2, 1]], rect(1, 0))).toBeCloseTo(2, 9);
    expect(crossDepth(rect(0, 0, 0, 0), rect(0, 0, 0, 0))).toBe(0);
    expect(crossDepth(rect(0, 0), rect(NaN, 0))).toBe(0);
  });

  it("of two that overlap by more than a quarter, or cross deeper than 0.75 m: the less sure one moved by 0.4 m at most", () => {
    // 1.1 m of 4, end to end: 0.275 of the smaller one, 1.1 m deep; moved 0.365 m to the right, to 0.735 m deep
    const put = keptApart([row("a", rect(0, 0), 2, [2]), row("b", rect(2.9, 0), 2, [1])]);
    expect([...put.keys()]).toEqual(["b"]);
    const [dx, dy] = put.get("b")!;
    expect(dx).toBeCloseTo(0.365, 3);
    expect(dy).toBeCloseTo(0, 9);
    expect(overlapShare(rect(0, 0), rect(2.9 + dx, dy))).toBeLessThanOrEqual(OVERLAP);
    expect(crossDepth(rect(0, 0), rect(2.9 + dx, dy))).toBeCloseTo(0.735, 3);
    // by the share alone (no depth asked) it would be moved 0.12 m, to 0.245
    const share = keptApart([row("a", rect(0, 0), 2, [2]), row("b", rect(2.9, 0), 2, [1])], OVERLAP, 0.4, Infinity);
    expect(share.get("b")![0]).toBeCloseTo(0.12, 3);
    expect(overlapShare(rect(0, 0), rect(2.9 + share.get("b")![0], 0))).toBeCloseTo(0.245, 3);
    // the surer one stays where it is, whichever comes first
    expect([...keptApart([row("a", rect(0, 0), 2, [1]), row("b", rect(2.9, 0), 2, [2])]).keys()]).toEqual(["a"]);
    // too far to move: left out
    expect(keptApart([row("a", rect(0, 0)), row("b", rect(1, 0))]).get("b")).toBeNull();
    // under a quarter but 0.9 m deep: moved 0.165 m; under a quarter and 0.7 m deep: as they are
    expect(keptApart([row("a", rect(0, 0)), row("b", rect(3.1, 0))]).get("b")![0]).toBeCloseTo(0.165, 3);
    expect(keptApart([row("a", rect(0, 0)), row("b", rect(3.3, 0))]).size).toBe(0);
  });

  it("two that cross: in a '+', end to end, in a 'V', as octagons", () => {
    // a '+' of two semi-trailers is 2.5 m deep, far more than 0.4 m from parted: the less sure one is left out
    expect([...keptApart([row("a", semi(0, 0), 2, [2]), row("b", semi(0, 0, 90), 2, [1])])]).toEqual([["b", null]]);
    // and of a '+' the one not seen at that moment, however sure
    expect([...keptApart([row("a", semi(0, 0), 1, [9]), row("b", semi(0, 0, 90), 2, [0])])]).toEqual([["a", null]]);
    // end to end: 0.9 m deep, moved 0.165 m; 1.3 m deep, left out; 0.7 m deep, as they are
    expect(keptApart([row("a", semi(0, 0)), row("b", semi(15.6, 0))]).get("b")![0]).toBeCloseTo(0.165, 3);
    expect(keptApart([row("a", semi(0, 0)), row("b", semi(15.2, 0))]).get("b")).toBeNull();
    expect(keptApart([row("a", semi(0, 0)), row("b", semi(15.8, 0))]).size).toBe(0);
    // a 'V' of two cars 0.99 m deep: moved 0.26 m along the normal of the edge it is least deep across, to 0.735 m
    const [vx, vy] = keptApart([row("a", car(0, 0), 2, [2]), row("b", car(3.34, 1.59, 45), 2, [1])]).get("b")!;
    expect([vx, vy].map((v) => v.toFixed(4))).toEqual(["0.1813", "0.1813"]);
    expect(crossDepth(car(0, 0), car(3.34 + vx, 1.59 + vy, 45))).toBeCloseTo(0.735, 3);
    // deeper, 1.42 m: left out
    expect(keptApart([row("a", car(0, 0), 2, [2]), row("b", car(2.74, 1.59, 45), 2, [1])]).get("b")).toBeNull();
    // two octagons as wide as a truck, 1.7 m apart: 0.22 of the smaller one but 0.8 m deep, moved 0.065 m
    expect(overlapShare(octagon(0, 0, 2.5), octagon(1.7, 0, 2.5))).toBeCloseTo(0.2218, 4);
    const round = keptApart([row("a", octagon(0, 0, 2.5)), row("b", octagon(1.7, 0, 2.5))]).get("b")!;
    expect(round[0]).toBeCloseTo(0.065, 3);
    expect(keptApart([row("a", octagon(0, 0, 2.5)), row("b", octagon(1.8, 0, 2.5))]).size).toBe(0);
  });

  it("the one not seen at that moment is left out, however sure; of two alike the first", () => {
    const held = keptApart([row("a", rect(0, 0), 1, [9]), row("b", rect(2.9, 0), 2, [0])]);
    expect([...held]).toEqual([["a", null]]);
    expect([...keptApart([row("a", rect(0, 0), 1), row("b", rect(2.9, 0), 1)])]).toEqual([["b", null]]);
    // three on one spot: the first stays
    const three = keptApart([row("c", rect(0, 0)), row("a", rect(0, 0)), row("b", rect(0.1, 0))]);
    expect([...three].sort()).toEqual([
      ["b", null],
      ["c", null],
    ]);
  });

  /** The pairs still on one spot once the moves are made, without those left out. */
  function onOneSpot(rows: readonly ApartRow[], out: ReadonlyMap<string, Point | null>): string[] {
    const drawn = rows.flatMap((r) => {
      const move = out.get(r.key);
      if (move === null) return [];
      const [dx, dy] = move ?? [0, 0];
      return [{ key: r.key, shape: r.shape.map(([x, y]): Point => [x + dx, y + dy]) }];
    });
    return drawn.flatMap((p, i) =>
      drawn
        .slice(i + 1)
        .filter((q) => overlapShare(p.shape, q.shape) > OVERLAP || crossDepth(p.shape, q.shape) > CROSS_M)
        .map((q) => `${p.key} ${q.key}`),
    );
  }

  it("what four rounds leave on one spot is left out: the less seen or sure one", () => {
    // every vehicle 4 m by 2 m along x; moves to within 1 mm
    const cases: [string, [string, number, number, number[]][], Record<string, Point | null>][] = [
      [
        "sandwich",
        [
          ["a", 0, 2, [3]],
          ["b", 3, 2, [1]],
          ["d", 6.2, 2, [2]],
        ],
        { b: null },
      ],
      [
        "sandwich, middle surest",
        [
          ["a", 0, 2, [1]],
          ["b", 3, 2, [3]],
          ["d", 6.2, 2, [2]],
        ],
        { a: [-0.265, 0], d: [0.065, 0] },
      ],
      [
        "two cars",
        [
          ["a", 0, 2, []],
          ["b", 2.9, 2, []],
        ],
        { b: [0.365, 0] },
      ],
      [
        "held one on a seen one",
        [
          ["a", 0, 1, []],
          ["b", 0.5, 2, []],
        ],
        { a: null },
      ],
      [
        "sandwich, middle held",
        [
          ["a", 0, 2, [3]],
          ["b", 3, 1, [1]],
          ["d", 6.2, 2, [2]],
        ],
        { b: null },
      ],
      [
        "chain, 0.4 m overlaps",
        [
          ["a", 0, 2, [3]],
          ["b", 3.6, 2, [2]],
          ["c", 7.2, 2, [1]],
        ],
        {},
      ],
    ];
    for (const [name, given, wanted] of cases) {
      const rows = given.map(([key, x, seen, rank]) => row(key, rect(x, 0), seen, rank));
      const out = keptApart(rows);
      expect([...out.keys()].sort(), name).toEqual(Object.keys(wanted).sort());
      for (const [key, move] of Object.entries(wanted)) {
        const got = out.get(key)!;
        if (move === null) expect(got, name).toBeNull();
        else expect(Math.hypot(got[0] - move[0], got[1] - move[1]), name).toBeLessThan(0.001);
      }
      expect(onOneSpot(rows, out), name).toEqual([]);
    }
  });

  it("no two drawn on one spot, whatever the scene", () => {
    const random = seeded(7);
    const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
    for (let n = 0; n < 1500; n++) {
      const rows = Array.from({ length: 2 + Math.floor(random() * 5) }, (_, i) => {
        const [x, y] = [random() * 14, random() * 3 - 1.5];
        const [l, w] = pick([
          [4, 2],
          [4.5, 1.8],
          [9, 2.5],
        ] as const);
        const a = (pick([0, 0, 0, 15, 90]) * Math.PI) / 180;
        const corners = [
          [l / 2, -w / 2],
          [l / 2, w / 2],
          [-l / 2, w / 2],
          [-l / 2, -w / 2],
        ] as const;
        const shape = corners.map(([u, v]): Point => [
          x + u * Math.cos(a) - v * Math.sin(a),
          y + u * Math.sin(a) + v * Math.cos(a),
        ]);
        return row(`k${i}`, shape, pick([2, 2, 2, 1, 0]), [Math.floor(random() * 4)]);
      });
      expect(onOneSpot(rows, keptApart(rows)), JSON.stringify(rows)).toEqual([]);
    }
  });

  it("the most overlapping pair first, then the deepest", () => {
    // a and c lie wholly inside b (all of the smaller one, each): b, less sure than a, goes for a; c, less sure than b,
    // goes for b. The pair of b and c is the deeper one (2 m, against 1 m), so it is put right first: c is left out,
    // and then b. Taken in the order of their keys, b would go first, and c would stay.
    const rows = [
      row("a", rect(-6, 0, 1, 1), 2, [3]),
      row("b", rect(0, 0, 16, 4), 2, [2]),
      row("c", rect(6, 0, 2, 2), 2, [1]),
    ];
    expect([overlapShare(rows[0]!.shape, rows[1]!.shape), overlapShare(rows[1]!.shape, rows[2]!.shape)]).toEqual([
      1, 1,
    ]);
    expect([crossDepth(rows[0]!.shape, rows[1]!.shape), crossDepth(rows[1]!.shape, rows[2]!.shape)]).toEqual([1, 2]);
    expect([...keptApart(rows)]).toEqual([
      ["c", null],
      ["b", null],
    ]);
  });

  it("a move that parts one pair can part the next one too; a corner told twice is no edge", () => {
    // b overlaps a and c; moved 0.365 m out of a's way, it overlaps c by less than a quarter, 0.51 m deep
    const b = rect(2.9, 0);
    const put = keptApart([
      row("a", rect(0, 0), 2, [3]),
      row("b", [...b, b[3]!], 2, [2]),
      row("c", rect(2.9, -1.49), 2, [1]),
    ]);
    expect([...put.keys()]).toEqual(["b"]);
    expect(put.get("b")![0]).toBeCloseTo(0.365, 3);
  });

  it("what the views draw of an answer: moved, left out, or as it is", () => {
    const at = (id: string, x: number, y: number, more: JsonObject = {}): JsonObject =>
      vehicle(id, x, y, { size_m: [4, 2, 1.5], cameras: ["cam-1"], seen: TIME, ...more });
    const now = nowOf([
      at("A", 0, 0),
      at("B", 2.9, 0), // seen, 1.1 m deep: moved 0.365 m
      at("C", 20, 0),
      at("D", 20.5, 0, { seen: "2026-12-03T06:56:58.000Z" }), // held over C: left out
      at("E", 40, 0, { heading_deg: null, size_m: [4, 2, 1.5] }),
      at("F", 40, 0.9, { heading_deg: null, size_m: [4, 2, 1.5], cameras: [] }), // round, told but not seen: left out
      { id: "P", kind: "person", position: { x: 0, y: 0 } }, // people are not weighed
      at("G", null as unknown as number, null as unknown as number),
    ]);
    const placed = placedObjects(now, true);
    expect(placed.map((p) => p.object.id)).toEqual(["A", "B", "C", "E", "P"]);
    const b = placed[1]!;
    expect(b.at[0]).toBeCloseTo(3.265, 3);
    expect(b.shape!.corners[0]![0]).toBeCloseTo(5.265, 3);
    expect(b.shape!.front![0]![0]).toBeCloseTo(5.265, 3);
    expect(placed[3]!.shape!.front).toBeNull();
    expect(placed[4]!.shape).toBeNull();
    // an octagon moved keeps no front
    const round = placedObjects(
      nowOf([at("E", 0, 0, { heading_deg: null }), at("F", 0, 1.2, { heading_deg: null })]), // 0.297
      true,
    );
    expect(round[1]!.at[1]).toBeGreaterThan(1.2);
    expect(round[1]!.shape!.front).toBeNull();
    // without a time, or when it was never seen, none counts as seen then: left out, never moved
    expect(placedObjects(nowOf([at("A", 0, 0), at("B", 2.9, 0)], null), true).map((p) => p.object.id)).toEqual(["A"]);
    const unseen = nowOf([at("A", 0, 0, { seen: null, cameras: [] }), at("B", 2.9, 0, { seen: null })]);
    expect(placedObjects(unseen, true).map((p) => p.object.id)).toEqual(["B"]);
    // a place whose coordinates are not metres: dots, nothing weighed
    expect(placedObjects(nowOf([at("A", 0, 0), at("B", 0, 0)]), false).map((p) => p.shape)).toEqual([null, null]);
    expect(placedObjects(null, true)).toEqual([]);
  });

  it("the map and the scene draw one answer at a time, in the unit's shapes, never two on one spot", () => {
    const both = nowOf([
      vehicle("V1", 10, 2, { seen: TIME, cameras: ["cam-1"] }),
      vehicle("V6", 10.2, 2, { seen: "2026-12-03T06:56:50.000Z" }), // the same semi-trailer, told twice: left out
      vehicle("V2", -10, 2, { type: "car", size_m: null, heading_deg: null }),
    ]);
    const map = new MapCanvas(new RecordingContext().ctx);
    const shapes = map.draw(PLACE, both, { focus: ["V6"] });
    expect(roles(shapes, "vehicle").map((s) => s.id)).toEqual(["V1", "V2"]);
    expect(roles(shapes, "label")).toEqual([]);
    expect(ofKind(roles(shapes, "vehicle"), "polygon")[1]!.points).toHaveLength(8); // V2: an octagon
    // the next answer does not have V2: it is not drawn
    const next = map.draw(PLACE, nowOf([vehicle("V1", 11, 2)]));
    expect(roles(next, "vehicle").map((s) => s.id)).toEqual(["V1"]);
    const scene = new SceneView();
    scene.setPlace(PLACE);
    scene.update(both);
    expect(scene.objects.children.map((c) => c.name)).toEqual(["object-V1", "object-V2"]);
    scene.update(nowOf([vehicle("V1", 11, 2)]));
    expect(scene.objects.children.map((c) => c.name)).toEqual(["object-V1"]);
  });
});

describe("MapCanvas", () => {
  const streams = [Stream.read({ id: "cam-1", name: "Scale north" }), Stream.read({ id: "cam-2", name: null })];

  it("draws the place from above: zones, gates, cameras with their views, things, names, a scale", () => {
    const c = new RecordingContext();
    const map = new MapCanvas(c.ctx);
    const shapes = map.draw(PLACE, NOW, { streams });
    expect(map.area).toEqual([-30, -18, 30, 27]);
    expect(map.drawing).toBe(shapes);
    expect(shapes[0]).toMatchObject({ role: "background", fill: DEFAULT_PALETTE.background });
    expect(roles(shapes, "zone").map((s) => s.id)).toEqual(["scale", "queue"]);
    expect(roles(shapes, "gate").map((s) => s.id)).toEqual(["barrier", "exit"]);
    expect(roles(shapes, "view").map((s) => [s.id, (s as { fill: string }).fill])).toEqual([
      ["cam-1", BLUE],
      ["cam-2", ORANGE],
    ]);
    expect(roles(shapes, "camera").map((s) => s.id)).toEqual(["cam-1", "cam-2"]);
    expect(roles(shapes, "vehicle").map((s) => [s.id, s.kind])).toEqual([
      ["V1", "polygon"],
      ["V2", "polygon"],
      ["V4", "polygon"],
    ]);
    expect(roles(shapes, "front").map((s) => s.id)).toEqual(["V1", "V4"]); // V2's heading is not known
    expect(roles(shapes, "person").map((s) => [s.id, s.kind])).toEqual([["P1", "circle"]]);
    expect(roles(shapes, "label")).toEqual([]); // nothing is chosen
    const names = roles(shapes, "name").map((s) => (s as { text: string }).text);
    expect(names).toEqual(["Scale", "queue", "Barrier", "exit", "Scale north", "cam-2"]);
    expect(ofKind(roles(shapes, "bar"), "text")[0]!.text).toBe("10 m");
    // the grid: every 5 m of the area, across and up
    expect(roles(shapes, "grid")).toHaveLength(13 + 9);
    // x to the right and y up, the area fitted in the middle
    const [cam1, cam2] = ofKind(roles(shapes, "camera"), "circle");
    expect(cam1!.at[0]).toBeCloseTo(480);
    expect(cam1!.at[1]).toBeGreaterThan(cam2!.at[1]);
    expect(cam2!.at[0]).toBeGreaterThan(cam1!.at[0]);
    const k = cam2!.at[0] - cam1!.at[0]; // 10 m
    expect(ofKind(roles(shapes, "bar"), "line")[0]!.points[1]![0] - 14 * 0.96).toBeCloseTo(k);
    expect(c.of("clearRect")[0]!.args).toEqual([0, 0, 960, 540]);
    expect(c.texts()).toContain("10 m");
  });

  it("draws the chosen visits bold in their colours, with labels where they cover least", () => {
    const map = new MapCanvas(new RecordingContext().ctx);
    const shapes = map.draw(PLACE, NOW, { focus: ["V1", "P1"] });
    const vehicles = ofKind(roles(shapes, "vehicle"), "polygon");
    expect(vehicles.map((v) => [v.id, v.fill])).toEqual([
      ["V2", DEFAULT_PALETTE.vehicle],
      ["V4", DEFAULT_PALETTE.vehicle],
      ["V1", TEAL],
    ]);
    expect(ofKind(roles(shapes, "person"), "circle")[0]!.fill).toBe(BLUE);
    const labels = ofKind(roles(shapes, "label"), "label");
    expect(labels.map((l) => [l.id, l.text, l.color])).toEqual([
      ["V1", "semi-trailer", TEAL],
      ["P1", "person", BLUE],
    ]);
    const v1 = bounds(vehicles[2]!.points);
    expect(labels[0]!.box[1]).toBeGreaterThan(v1[3]); // under it: the zone's name is above it
    expect(labels.map((l) => l.box).every((b) => b[0] >= 0 && b[1] >= 0 && b[2] <= 960 && b[3] <= 540)).toBe(true);
    expect(overlap(labels[0]!.box, labels[1]!.box)).toBe(0);
    // what is under the pointer
    const [x, y] = [(v1[0] + v1[2]) / 2, (v1[1] + v1[3]) / 2];
    expect(map.objectAt(x, y)).toBe("V1");
    expect(map.objectAt(1, 1)).toBeNull();
    const label = labels[1]!.box;
    expect(map.objectAt(label[0] + 1, label[1] + 1)).toBe("P1");
  });

  it("puts a camera's name where it covers no other camera's dot", () => {
    const cameras = [
      { stream: "a", x: 0, y: 0 },
      { stream: "b", x: 0.3, y: -1 },
    ];
    const two = Place.read({ id: "p", units: "m", streams: ["a", "b"], cameras });
    const shapes = new MapCanvas(new RecordingContext().ctx, { area: [-10, -10, 10, 10] }).draw(two, null);
    const [a, b] = ofKind(roles(shapes, "camera"), "circle");
    const [name] = ofKind(roles(shapes, "name"), "label");
    expect(name!.text).toBe("a");
    expect(overlap(name!.box, bounds([b!.at], b!.r))).toBe(0);
    expect(name!.box[3]).toBeLessThan(a!.at[1]); // above its dot: under it is the other one
  });

  it("draws trails: thin, else bold in the colour of a chosen visit", () => {
    const map = new MapCanvas(new RecordingContext().ctx);
    const trails = new Map<string, [number, number][]>([
      [
        "V1",
        [
          [0, 2],
          [10, 2],
        ],
      ],
      [
        "V2",
        [
          [-15, 2],
          [-10, 2],
        ],
      ],
      [
        "gone",
        [
          [1, 1],
          [2, 2],
        ],
      ],
      ["short", [[1, 1]]],
    ]);
    const shapes = map.draw(PLACE, NOW, { focus: { V1: "#abcdef", gone: "#123456" }, trails });
    const lines = ofKind(roles(shapes, "trail"), "line");
    expect(lines.map((l) => [l.id, l.color, l.alpha])).toEqual([
      ["V1", "#abcdef", 1],
      ["V2", DEFAULT_PALETTE.vehicle, 0.5],
      ["gone", "#123456", 1],
    ]);
    expect(lines[0]!.width).toBeCloseTo(3 * 0.96);
    expect(lines[1]!.width).toBeCloseTo(1.5 * 0.96);
  });

  it("follows its options: area, grid, reach, scale, names, labels, colours", () => {
    const map = new MapCanvas(new RecordingContext().ctx, {
      area: [0, -5, 20, 5],
      grid: 0,
      reach: 3,
      scale: 2,
      names: false,
      label: (o) => (o.id === "V1" ? `the ${o.type}` : null),
      colors: { vehicle: "#010101" },
    });
    const shapes = map.draw(PLACE, NOW, { focus: ["V1", "V2"] });
    expect(map.area).toEqual([0, -5, 20, 5]);
    expect(roles(shapes, "grid")).toEqual([]);
    expect(roles(shapes, "name")).toEqual([]);
    expect(ofKind(roles(shapes, "label"), "label").map((l) => l.text)).toEqual(["the semi_trailer"]);
    expect(ofKind(roles(shapes, "vehicle"), "polygon")[0]!.fill).toBe("#010101");
    expect(ofKind(roles(shapes, "bar"), "text")[0]).toMatchObject({ text: "2 m", size: 28 });
    const view = ofKind(roles(shapes, "view"), "polygon")[0]!;
    const [cx, cy] = ofKind(roles(shapes, "camera"), "circle")[0]!.at;
    const k = 960 / 20 - (2 * 12 * 2) / 20; // the canvas's width less the room, by the area's width
    expect(Math.hypot(view.points[9]![0] - cx, view.points[9]![1] - cy) / k).toBeCloseTo(3);
    const quiet = new MapCanvas(new RecordingContext().ctx, { label: null });
    expect(roles(quiet.draw(PLACE, NOW, { focus: ["V1"] }), "label")).toEqual([]);
  });

  it("a place without metres: dots, no grid and no scale", () => {
    const relative = Place.read({ ...PLACE.raw, units: "relative" });
    const shapes = new MapCanvas(new RecordingContext().ctx).draw(relative, NOW, { focus: ["V1"] });
    expect(roles(shapes, "grid")).toEqual([]);
    expect(roles(shapes, "bar")).toEqual([]);
    expect(roles(shapes, "front")).toEqual([]);
    expect(roles(shapes, "vehicle").map((s) => s.kind)).toEqual(["circle", "circle", "circle"]);
    expect(ofKind(roles(shapes, "vehicle"), "circle")[2]).toMatchObject({ id: "V1", fill: TEAL });
    expect(ofKind(roles(shapes, "label"), "label")[0]!.text).toBe("semi-trailer");
  });

  it("without a place: where things are; without either: only the background", () => {
    const map = new MapCanvas(new RecordingContext().ctx);
    const shapes = map.draw(null, nowOf([vehicle("V1", 1, 1)]));
    expect(map.area).toEqual([-7, -7, 9, 9]);
    expect(roles(shapes, "vehicle")).toHaveLength(1);
    expect(ofKind(roles(shapes, "bar"), "text")[0]!.text).toBe("2 m");
    const c = new RecordingContext();
    const empty = new MapCanvas(c.ctx);
    expect(empty.draw(null, null).map((s) => s.role)).toEqual(["background"]);
    expect(empty.area).toBeNull();
    expect(c.of("fill")).toHaveLength(1);
    // a tiny area: the scale bar is 1 m
    const tiny = new MapCanvas(new RecordingContext().ctx, { area: [0, 0, 3, 3] });
    expect(ofKind(roles(tiny.draw(null, null), "bar"), "text")[0]!.text).toBe("1 m");
    // an area of no size, or one turned round: no point that is no number
    const numbersIn = (v: unknown): number[] =>
      typeof v === "number"
        ? [v]
        : typeof v === "object" && v !== null
          ? Object.values(v as Record<string, unknown>).flatMap(numbersIn)
          : [];
    for (const area of [
      [5, 5, 5, 5],
      [10, 0, 0, 10],
    ] as const) {
      const numbers = numbersIn(new MapCanvas(new RecordingContext().ctx, { area }).draw(PLACE, NOW));
      expect(numbers.length).toBeGreaterThan(100);
      expect(
        numbers.filter((n) => !Number.isFinite(n)),
        JSON.stringify(area),
      ).toEqual([]);
    }
  });

  it("its size: the canvas's, else as told, else 960 x 540; show() draws a moment", () => {
    const c = new RecordingContext();
    c.canvas = undefined;
    expect(new MapCanvas(c.ctx).size).toEqual({ width: 960, height: 540 });
    expect(new MapCanvas(c.ctx, { width: 100, height: 50 }).size).toEqual({ width: 100, height: 50 });
    const map = new MapCanvas({ getContext: () => new RecordingContext(1000, 500) });
    expect(map.size).toEqual({ width: 1000, height: 500 });
    map.show({ place: PLACE, now: NOW, focus: ["V2"], trails: new Map(), streams: new Map() });
    expect(ofKind(roles(map.drawing, "label"), "label").map((l) => l.text)).toEqual(["car"]);
  });
});

describe("OverlayCanvas", () => {
  const picture = { width: 1280, height: 720 } as unknown as CanvasImageSource;
  const frame = Frame.read({
    stream: "cam-1",
    g: 7,
    time: TIME,
    objects: [
      { id: "t1", object: "V1", kind: "vehicle", type: "semi_trailer", box: [0.1, 0.0, 0.5, 0.6] },
      { id: "t2", object: null, kind: "vehicle", type: "car", box: [0.6, 0.5, 0.8, 0.7] },
      { id: "t3", object: "V9", kind: "vehicle", type: "car", box: [0.0, 0.8, 0.1, 1.0] },
      { id: "t4", object: "V2", kind: "vehicle", box: null },
    ],
  });

  it("draws a camera's picture with a thin box around all it found, bold ones with labels around the chosen", () => {
    const c = new RecordingContext(1280, 720);
    const overlay = new OverlayCanvas(c.ctx, { stream: "cam-1" });
    const shapes = overlay.draw(NOW, { picture, focus: ["V1"] });
    expect(shapes[0]).toEqual({ kind: "image", role: "picture", image: picture, box: [0, 0, 1280, 720] });
    const boxes = ofKind(roles(shapes, "box"), "polygon");
    expect(boxes.map((b) => [b.id, b.stroke, b.width])).toEqual([
      ["V2", DEFAULT_PALETTE.box, 2],
      ["P1", DEFAULT_PALETTE.box, 2],
      ["V1", "rgba(0, 0, 0, 0.47)", 7],
      ["V1", TEAL, 4],
    ]);
    expect(bounds(boxes[0]!.points).map(Math.round)).toEqual([768, 360, 1024, 504]);
    const [label] = ofKind(roles(shapes, "label"), "label");
    expect(label).toMatchObject({ id: "V1", text: "semi-trailer · 25-50 % full", color: TEAL, size: 19 });
    expect(label!.box[3]).toBeCloseTo(144 - 2); // above the box
    expect(c.of("drawImage")).toHaveLength(1);
    expect(overlay.objectAt(200, 300)).toBe("V1");
    expect(overlay.objectAt(1200, 100)).toBeNull();
    expect(overlay.streams).toEqual(["cam-1"]);
  });

  it("puts a label where it fits: under a box at the top, inside one that fills the picture", () => {
    const overlay = new OverlayCanvas(new RecordingContext(1280, 720).ctx, { stream: "cam-2" });
    const high = nowOf([vehicle("V1", 1, 1, { boxes: { "cam-2": [0.6, 0.02, 0.9, 0.4] } })]);
    const top = overlay.draw(high, { focus: ["V1"] });
    const [label] = ofKind(roles(top, "label"), "label");
    expect(label!.box[1]).toBeCloseTo(0.4 * 720 + 4); // no room above the box: under it
    expect(top[0]).toMatchObject({ role: "background" }); // no picture
    const [above] = ofKind(roles(overlay.draw(NOW, { focus: ["V1"] }), "label"), "label");
    expect(above!.box[3]).toBeCloseTo(0.1 * 720 - 2);
    const full = nowOf([
      vehicle("V1", 1, 1, { boxes: { "cam-2": [0, 0, 1, 1] } }),
      vehicle("V2", 1, 1, { boxes: { "cam-2": [0, 0, 1, 1] } }),
    ]);
    const labels = ofKind(roles(overlay.draw(full, { focus: ["V1", "V2"] }), "label"), "label");
    expect(labels.map((l) => l.box[1])).toEqual([6, 720 - 19 * 1.6]); // inside, then at the bottom
  });

  it("draws a frame's boxes; what is there now gives their visits and labels", () => {
    const overlay = new OverlayCanvas(new RecordingContext(1280, 720).ctx, { stream: "cam-1" });
    const shapes = overlay.draw(frame, { now: NOW, focus: ["V1", "t2", "V9"] });
    const boxes = ofKind(roles(shapes, "box"), "polygon");
    expect(boxes.map((b) => [b.id, b.width])).toEqual([
      ["V1", 7],
      ["V1", 4],
      ["t2", 7],
      ["t2", 4],
      ["V9", 7],
      ["V9", 4],
    ]);
    expect(ofKind(roles(shapes, "label"), "label").map((l) => l.text)).toEqual([
      "semi-trailer · 25-50 % full",
      "car",
      "car",
    ]);
    const alone = overlay.draw(frame, { focus: ["V1"] });
    expect(ofKind(roles(alone, "label"), "label").map((l) => l.text)).toEqual(["semi-trailer"]);
    expect(roles(overlay.draw(null), "box")).toEqual([]);
  });

  it("follows its options: scale, labels, colours; its size without a canvas", () => {
    const overlay = new OverlayCanvas(new RecordingContext(640, 360).ctx, {
      stream: "cam-1",
      label: (o) => (o.id === "V1" ? "first" : null),
      colors: { box: "#020202" },
    });
    const shapes = overlay.draw(NOW, { focus: ["V1", "V2"] });
    expect(ofKind(roles(shapes, "label"), "label").map((l) => [l.text, l.size])).toEqual([["first", 9.5]]);
    expect(ofKind(roles(shapes, "box"), "polygon")[0]).toMatchObject({ stroke: "#020202", width: 1 });
    const bare = new OverlayCanvas(new RecordingContext(640, 360).ctx, { stream: "cam-1", label: null, scale: 2 });
    const drawn = bare.draw(NOW, { focus: ["V1"] });
    expect(roles(drawn, "label")).toEqual([]);
    expect(ofKind(roles(drawn, "box"), "polygon").at(-1)!.width).toBe(8);
    const c = new RecordingContext();
    c.canvas = undefined;
    expect(new OverlayCanvas(c.ctx).size).toEqual({ width: 1280, height: 720 });
    expect(new OverlayCanvas(c.ctx, { width: 10, height: 20 }).size).toEqual({ width: 10, height: 20 });
  });

  it("show(): the place's first camera, its frame, else what is there now, and its picture", () => {
    const overlay = new OverlayCanvas(new RecordingContext(1280, 720).ctx);
    expect(overlay.streams).toEqual([]);
    const moment = { place: PLACE, now: NOW, frames: new Map(), pictures: new Map([["cam-1", picture]]), focus: null };
    overlay.show(moment);
    expect(overlay.stream).toBe("cam-1");
    expect(overlay.drawing[0]).toMatchObject({ role: "picture" });
    expect(roles(overlay.drawing, "box")).toHaveLength(3);
    overlay.show({ ...moment, frames: new Map([["cam-1", frame]]) });
    expect(roles(overlay.drawing, "box").map((b) => b.id)).toEqual(["V1", "t2", "V9"]);
    const nowhere = new OverlayCanvas(new RecordingContext(1280, 720).ctx);
    nowhere.show({ ...moment, place: null });
    expect(nowhere.stream).toBeNull();
    expect(roles(nowhere.drawing, "box")).toEqual([]);
    expect(nowhere.drawing[0]).toMatchObject({ role: "background" });
  });
});

describe("EventFeed", () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  afterAll(() => window.happyDOM.close());

  const replay = Replay.ofLines(text("recordings", "yard-synthetic.ndjson").split("\n"));

  it("adds lines on top in the SDK's words, marks them, keeps so many", () => {
    const element = document.createElement("div");
    const feed = new EventFeed(element, { max: 3 });
    expect(element.classList.contains("pdigger-feed")).toBe(true);
    const event = Event.read(makeEvent("stopped", { visit: "V1" }));
    const line = feed.add(event, "#abcdef")!;
    expect(line.className).toBe("pdigger-feed-line");
    expect(line.textContent).toBe(event.describe());
    expect({ ...line.dataset }).toEqual({ kind: "event", what: "stopped", visit: "V1" });
    expect(line.style.borderLeft).toContain("4px solid");
    feed.add("hello");
    expect(feed.lines).toEqual(["hello", event.describe()]);
    const closed = Visit.read(makeVisit("V2"));
    feed.add(new VisitReport(closed));
    feed.add(closed);
    expect(feed.size).toBe(3);
    expect(feed.lines[0]).toMatch(/^visit closed: semi-trailer V2, /);
    const marked = element.children[0] as HTMLElement;
    expect({ ...marked.dataset }).toEqual({ kind: "visit", what: "closed", visit: "V2" });
    expect(marked.style.borderLeft).toContain("4px solid");
    feed.clear();
    expect(feed.size).toBe(0);
  });

  it("messages: visits by their change, events, the others by their kind; some left out", () => {
    const feed = new EventFeed(document.createElement("div"));
    const lines = replay.messages.map((m) => feed.add(m)).filter((l) => l !== null);
    const kinds = new Set(lines.map((l) => `${l.dataset.kind}/${l.dataset.what}`));
    expect([...kinds].sort()).toEqual(
      expect.arrayContaining([
        "alignment/alignment",
        "event/stream_up",
        "stream/stream",
        "visit/opened",
        "visit/closed",
      ]),
    );
    expect([...kinds].some((k) => k.endsWith("/updated") || k.startsWith("now/"))).toBe(false);
    const visit = makeVisit("V1", { end: null });
    const plain = readMessage("visit", { change: null, visit }) as VisitMessage;
    expect(feed.add(plain)!.dataset.what).toBe("open");
    const event = readMessage("event", makeEvent("arrived", { visit: "V1" }));
    expect(feed.add(event)!.dataset).toMatchObject({ kind: "event", what: "arrived", visit: "V1" });
    expect(feed.add(readMessage("visit", { change: "updated", visit }))).toBeNull();
  });

  it("only some kinds, or none left out", () => {
    const only = new EventFeed(document.createElement("div"), { only: ["arrived", "closed"] });
    expect(only.add(Event.read(makeEvent("arrived")))).not.toBeNull();
    expect(only.add(Event.read(makeEvent("left")))).toBeNull();
    expect(only.add(Visit.read(makeVisit("V1")))).not.toBeNull();
    expect(only.add("words")).toBeNull();
    const all = new EventFeed(document.createElement("div"), { skip: [] });
    const visit = makeVisit("V1", { end: null });
    expect(all.add(readMessage("visit", { change: "updated", visit }))).not.toBeNull();
    // with `only` nothing is skipped unless said so: `updated` and `now` are kinds like the others
    const updated = readMessage("visit", { change: "updated", visit });
    const now = readMessage("now", NOW.raw);
    expect(new EventFeed(document.createElement("div"), { only: ["updated"] }).add(updated)).not.toBeNull();
    expect(new EventFeed(document.createElement("div"), { only: ["now"] }).add(now)).not.toBeNull();
    const visits = new EventFeed(document.createElement("div"), { only: ["visit"], skip: ["updated"] });
    expect([visits.add(updated), visits.add(Visit.read(visit))].map((line) => line !== null)).toEqual([false, true]);
  });

  it("show(): what happened, oldest first so that the newest ends on top, chosen visits in their colours", () => {
    const element = document.createElement("div");
    const feed = new EventFeed(element, { colors: { dim: "#999999" } });
    const first = Event.read(makeEvent("arrived", { visit: "V1", time: "2026-12-03T05:31:00Z" }));
    const second = Event.read(makeEvent("stopped", { visit: "V2", time: "2026-12-03T05:32:00Z" }));
    feed.show({ news: [first, second, "the end"], focus: ["V2"] });
    expect(feed.lines).toEqual(["the end", second.describe(), first.describe()]);
    const [end, two, one] = [...element.children] as HTMLElement[];
    expect(two!.style.borderLeft).toBe(`4px solid ${TEAL}`);
    expect(one!.style.borderLeft).toBe("4px solid #999999");
    expect(end!.style.borderLeft).toBe("4px solid #999999");
    feed.show({ news: [] });
    expect(feed.size).toBe(3);
  });
});

describe("SceneView", () => {
  const world = (o: THREE.Object3D): THREE.Vector3 => o.getWorldPosition(new THREE.Vector3());
  const hex = (m: THREE.Material | THREE.Material[]): string =>
    `#${(m as THREE.MeshBasicMaterial).color.getHexString()}`;

  it("builds the place: ground, grid, zones, gates, cameras with their views, in three.js's axes", () => {
    const view = new SceneView();
    view.setPlace(PLACE, [Stream.read({ id: "cam-1", name: "Scale north" })]);
    expect(view.group.name).toBe("pdigger-outdoors-scene");
    expect(view.world.children.map((c) => c.name)).toEqual([
      "ground",
      "zones",
      "gates",
      "cameras",
      "trails",
      "objects",
    ]);
    expect(view.area).toEqual([-30, -18, 30, 27]);
    expect(view.ground.children.map((c) => c.name)).toEqual(["ground-plane", "ground-grid"]);
    expect(view.zones.children.map((c) => c.name)).toEqual(["zone-scale", "zone-queue"]);
    expect(view.gates.children.map((c) => c.name)).toEqual(["gate-barrier", "gate-exit"]);
    expect(view.gates.children[0]!.children).toHaveLength(3); // the line and a post at each end
    expect(view.cameras.children.map((c) => c.name)).toEqual(["camera-cam-1", "camera-cam-2"]);
    const [pole, head, seen] = view.cameras.children[0]!.children as THREE.Mesh[];
    expect(pole!.scale.z).toBe(6);
    expect(head!.rotation.z).toBeCloseTo(Math.PI / 2);
    expect(hex(head!.material)).toBe(BLUE);
    expect(hex(seen!.material)).toBe(BLUE);
    expect((seen!.material as THREE.Material).opacity).toBeCloseTo(0.18);
    // the place's x, y and up are three.js's x, -z and y
    view.group.updateMatrixWorld(true);
    const top = world(head!);
    expect([top.x, top.y, top.z].map((v) => Math.round(v * 100) / 100)).toEqual([0, 6, 10]);
    expect(view.cameras.children[1]!.children[0]!.scale.z).toBe(4); // a camera of no height: 4 m
  });

  it("puts vehicles and people where the unit says, turned to their headings, in their colours", () => {
    const view = new SceneView();
    view.setPlace(PLACE);
    view.update(NOW, { focus: ["V1"] });
    expect(view.objectCount).toBe(3); // V3 is nowhere, V4 outside the area
    const v1 = view.object("V1")!;
    view.group.updateMatrixWorld(true);
    const at = world(v1);
    expect([at.x, at.y, at.z].map((v) => Math.round(v * 100) / 100)).toEqual([10, 0, -2]);
    const [body, front] = v1.children as THREE.Mesh[];
    expect(body!.scale.toArray()).toEqual([16, 2.5, 3.5]);
    expect(body!.position.z).toBe(1.75);
    expect(hex(body!.material)).toBe(TEAL);
    expect(front!.visible).toBe(true);
    const v2 = view.object("V2")!;
    expect(hex((v2.children[0] as THREE.Mesh).material)).toBe(DEFAULT_PALETTE.vehicle);
    expect(v2.children[1]!.visible).toBe(false);
    // its heading not known: an eight-sided block as wide as a car, never a box at 0°
    const round = v2.children[0] as THREE.Mesh;
    expect(round.geometry.type).toBe("ExtrudeGeometry");
    expect((round.children[0] as THREE.LineSegments).geometry.type).toBe("EdgesGeometry");
    expect(round.scale.toArray()).toEqual([1.8, 1.8, 1.6]);
    round.geometry.computeBoundingBox();
    const box = round.geometry.boundingBox!;
    expect([box.max.x - box.min.x, box.max.z - box.min.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 1]);
    expect(box.min.z).toBeCloseTo(-0.5);
    expect(body!.geometry.type).toBe("BoxGeometry");
    const p1 = view.object("P1")!;
    expect(p1.children).toHaveLength(1);
    expect(hex((p1.children[0] as THREE.Mesh).material)).toBe(DEFAULT_PALETTE.person);
    // the next moment: V1 turned and moved, P1 gone, a new one
    view.update(nowOf([vehicle("V1", 12, 3, { heading_deg: 90 }), vehicle("V5", 0, 0)]), { focus: ["V5"] });
    expect(view.object("V1")).toBe(v1);
    expect(v1.position.toArray()).toEqual([12, 3, 0]);
    expect(v1.rotation.z).toBeCloseTo(Math.PI / 2);
    expect(hex(body!.material)).toBe(DEFAULT_PALETTE.vehicle);
    expect(view.object("P1")).toBeUndefined();
    expect(hex((view.object("V5")!.children[0] as THREE.Mesh).material)).toBe(TEAL);
    // one that turns out to be a person
    view.update(nowOf([{ id: "V1", kind: "person", position: { x: 1, y: 1 } }]));
    expect(view.object("V1")).not.toBe(v1);
    expect(view.object("V1")!.children).toHaveLength(1);
    view.update(null);
    expect(view.objectCount).toBe(0);
    expect(view.time).toBeNull();
  });

  it("a vehicle whose heading is not known: an eight-sided block; once it has one, a box again", () => {
    const view = new SceneView();
    view.setPlace(PLACE);
    view.update(nowOf([vehicle("V2", -10, 2, { type: "car", size_m: null, heading_deg: null })]));
    const v2 = view.object("V2")!;
    const body = v2.children[0] as THREE.Mesh;
    expect([body.geometry.type, v2.children[1]!.visible]).toEqual(["ExtrudeGeometry", false]);
    view.update(nowOf([vehicle("V2", -10, 2, { type: "car", size_m: null, heading_deg: 30 })]));
    expect(view.object("V2")).toBe(v2);
    expect(body.geometry.type).toBe("BoxGeometry");
    expect((body.children[0] as THREE.LineSegments).geometry.type).toBe("EdgesGeometry");
    expect(body.scale.toArray()).toEqual([4.5, 1.8, 1.6]);
    expect(v2.children[1]!.visible).toBe(true);
    expect(v2.rotation.z).toBeCloseTo(Math.PI / 6);
  });

  it("draws trails, and the labels of names and chosen visits", () => {
    const view = new SceneView({ colors: { vehicle: "#030303" } });
    view.setPlace(PLACE, [Stream.read({ id: "cam-1", name: "Scale north" })]);
    const trails = new Map<string, [number, number][]>([
      [
        "V1",
        [
          [0, 2],
          [10, 2],
        ],
      ],
      [
        "V2",
        [
          [-15, 2],
          [-10, 2],
        ],
      ],
      ["short", [[1, 1]]],
      [
        "gone",
        [
          [1, 1],
          [2, 2],
        ],
      ],
    ]);
    view.update(NOW, { focus: { V1: "#abcdef" }, trails });
    expect(view.trails.children.map((t) => [t.name, t.userData.visit])).toEqual([
      ["trail-V1", "V1"],
      ["trail-V2", "V2"],
      ["trail-gone", "gone"],
    ]);
    const [bold, thin] = view.trails.children as THREE.Line[];
    expect(hex(bold!.material)).toBe("#abcdef");
    expect(hex(thin!.material)).toBe("#030303");
    expect((thin!.material as THREE.Material).opacity).toBe(0.5);
    const labels = view.labels();
    expect(labels.map((l) => [l.of, l.id, l.text])).toEqual([
      ["zone", "scale", "Scale"],
      ["zone", "queue", "queue"],
      ["gate", "barrier", "Barrier"],
      ["gate", "exit", "exit"],
      ["camera", "cam-1", "Scale north"],
      ["camera", "cam-2", "cam-2"],
      ["object", "V1", "semi-trailer"],
    ]);
    expect(labels[0]!.position.toArray()).toEqual([10, 0.1, -2]);
    expect(labels[2]!.position.toArray()).toEqual([22, 1.5, 2]);
    expect(labels[4]!.position.toArray().map((v) => Math.round(v * 10) / 10)).toEqual([0, 6.8, 10]);
    expect(labels[6]!.color).toBe("#abcdef");
    expect(labels[6]!.position.y).toBeCloseTo(3.5 + 0.6);
    const quiet = new SceneView({ label: null });
    quiet.setPlace(PLACE);
    quiet.update(NOW, { focus: ["V1"] });
    expect(quiet.labels().filter((l) => l.of === "object")).toEqual([]);
    const some = new SceneView({ label: (o) => (o.id === "V1" ? "first" : null) });
    some.setPlace(null);
    some.update(NOW, { focus: ["V1", "V2"] });
    expect(some.labels().map((l) => l.text)).toEqual(["first"]);
  });

  it("show(): builds the place once, again when it changes; the cameras there were at the time", () => {
    const view = new SceneView();
    const streams = new Map([
      [
        "cam-1",
        Stream.read({ id: "cam-1", state: "stored", from: "2026-12-03T05:00:00Z", to: "2026-12-03T06:00:00Z" }),
      ],
    ]);
    view.show({ place: PLACE, streams, now: nowOf([], "2026-12-03T05:30:00Z") });
    const plane = view.ground.children[0];
    expect(view.cameras.children.map((c) => c.name)).toEqual(["camera-cam-1", "camera-cam-2"]);
    const cameras = view.cameras.children[0];
    view.show({ place: PLACE, streams, now: nowOf([], "2026-12-03T05:40:00Z") });
    expect(view.ground.children[0]).toBe(plane);
    expect(view.cameras.children[0]).toBe(cameras); // the same cameras: not built again
    view.show({ place: PLACE, streams, now: NOW, focus: ["V1"] });
    expect(view.cameras.children.map((c) => c.name)).toEqual(["camera-cam-2"]);
    const other = Place.read({ ...PLACE.raw, id: "other" });
    view.show({ place: other, now: null });
    expect(view.objectCount).toBe(0);
    view.show({ place: other, now: NOW });
    expect(view.place).toBe(other);
    expect(view.ground.children[0]).not.toBe(plane);
    expect(view.cameras.children).toHaveLength(2);
  });

  it("without a place: the area of what is there; other units: no grid, things as small posts", () => {
    const view = new SceneView({ grid: 0 });
    view.update(nowOf([vehicle("V1", 0, 0), vehicle("V2", 20, 0)]));
    expect(view.area).toEqual([-8, -8, 28, 8]);
    expect(view.ground.children.map((c) => c.name)).toEqual(["ground-plane"]);
    expect(view.objectCount).toBe(2);
    const empty = new SceneView();
    empty.update(null);
    expect(empty.area).toBeNull();
    expect(empty.ground.children).toEqual([]);
    const relative = new SceneView({ area: [0, 0, 60, 60] });
    relative.setPlace(Place.read({ ...PLACE.raw, units: "relative" }));
    expect(relative.ground.children.map((c) => c.name)).toEqual(["ground-plane"]);
    relative.update(nowOf([vehicle("V1", 30, 30)]));
    const part = relative.object("V1")!;
    expect(part.children).toHaveLength(1);
    expect(part.children[0]!.scale.toArray()).toEqual([1, 1, 1]);
  });

  it("points a camera: a three-quarter view from the south, or straight down with north up", () => {
    const view = new SceneView();
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    view.applyCamera(camera); // no area yet: 20 m around the middle
    expect(camera.position.y).toBeGreaterThan(0);
    view.setPlace(PLACE);
    view.applyCamera(camera, "top");
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.z).toBeCloseTo(-4.5);
    expect(camera.up.toArray()).toEqual([0, 0, -1]);
    const corners = [
      [-30, -18],
      [30, -18],
      [30, 27],
      [-30, 27],
    ];
    const seen = (cam: THREE.PerspectiveCamera): boolean =>
      corners.every(([x, y]) => {
        const p = new THREE.Vector3(x, 0, -y!).project(cam);
        return Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1;
      });
    expect(seen(camera)).toBe(true);
    view.applyCamera(camera, "three");
    expect(camera.position.z).toBeGreaterThan(4.5); // to the south
    expect(camera.up.toArray()).toEqual([0, 1, 0]);
    expect(seen(camera)).toBe(true);
    const shown = corners.map(([x, y]) => new THREE.Vector3(x, 0, -y!).project(camera));
    const ys = shown.map((p) => p.y);
    expect(Math.max(...ys) + Math.min(...ys)).toBeCloseTo(0, 1); // in the middle of the picture
    expect(Math.max(...shown.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]))).toBeGreaterThan(0.9); // as large as fits
    expect(camera.far).toBeGreaterThan(camera.near);
  });

  it("points a camera, whatever its area: one of no size, one turned round, one that is no number", () => {
    for (const area of [
      [5, 5, 5, 5],
      [10, 0, 0, 10],
      [NaN, 0, 10, 10],
    ] as const) {
      for (const preset of ["three", "top"] as const) {
        const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
        const view = new SceneView({ area });
        view.setPlace(PLACE); // the area given is the one shown
        view.applyCamera(camera, preset);
        expect(
          camera.position.toArray().every((v) => Number.isFinite(v)),
          JSON.stringify(area),
        ).toBe(true);
        expect(camera.position.y).toBeGreaterThan(0);
      }
    }
  });

  it("a canvas of no size, or a field of view of nothing: the camera stays where it is", () => {
    for (const [aspect, fov] of [
      [0, 50],
      [Infinity, 50],
      [NaN, 50],
      [16 / 9, 0],
    ]) {
      const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 1000);
      camera.position.set(1, 2, 3);
      new SceneView({ area: [0, 0, 10, 10] }).applyCamera(camera);
      expect(camera.position.toArray(), `${aspect} ${fov}`).toEqual([1, 2, 3]);
    }
  });

  it("a camera's head above the camera is behind it, not in sight: the camera goes higher", () => {
    const mast = { stream: "cam-1", x: 0, y: 0, height: 150, fov_deg: 90, looks_deg: 90 };
    const view = new SceneView({ area: [-10, -10, 10, 10] });
    view.setPlace(Place.read({ ...PLACE.raw, cameras: [mast] }));
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    view.applyCamera(camera, "top");
    expect(camera.position.y).toBeGreaterThan(150.8);
    expect(Math.abs(new THREE.Vector3(0, 150.8, 0).project(camera).z)).toBeLessThanOrEqual(1);
  });

  it("frees what it made", () => {
    const view = new SceneView();
    view.setPlace(PLACE);
    view.update(NOW, {
      trails: new Map([
        [
          "V1",
          [
            [0, 0],
            [1, 1],
          ] as [number, number][],
        ],
      ]),
    });
    let freed = 0;
    view.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      m?.addEventListener("dispose", () => freed++);
    });
    view.dispose();
    expect(freed).toBeGreaterThan(0);
    expect(view.group.children).toEqual([]);
    expect(view.world.children).toEqual([]);
  });
});
