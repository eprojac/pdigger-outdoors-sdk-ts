// attach(): what it asks a unit or a recording for, and what it shows the views.
import { describe, expect, it, vi, type Mock } from "vitest";
import type { Event } from "pdigger-outdoors-sdk";
import {
  Now,
  OutdoorsError,
  Place,
  Replay,
  VisitMessage,
  VisitReport,
  type JsonObject,
  type Picture,
  type Yard,
} from "pdigger-outdoors-sdk";
import { FakeUnit } from "pdigger-outdoors-sdk/testing";
import { MapCanvas, OverlayCanvas, attach, type Attachment, type Moment, type View } from "pdigger-outdoors-sdk/viz";
import { RecordingContext } from "../helpers/context2d.js";
import { clientOf, deferred, errorOf, file, frames, pause, text, yardOf, yardUnit } from "../helpers/support.js";

const PLACE = "weighbridge";
const V27 = "weighbridge-V000027";
const P5 = "weighbridge-P000005";
/** How many of the recording's messages come before its first `now`: the others come live. */
const BEFORE_NOWS = 63;
const LAST_NOW = "2026-12-03T06:59:59.500Z";

/** A view that keeps what it is shown. */
class Kept implements View {
  readonly moments: Moment[] = [];
  show(moment: Moment): void {
    this.moments.push(moment);
  }
}

/** A picture as something a canvas draws: here, the time it is of. */
const image = (p: Picture): CanvasImageSource => ({ of: p.time?.toISOString() }) as unknown as CanvasImageSource;
const pictureOf = (m: Moment, stream: string): unknown => (m.pictures.get(stream) as { of?: string } | undefined)?.of;
const timeOf = (m: Moment): string | undefined => m.now?.time?.toISOString();
const asked = (fake: FakeUnit, operation: string): Readonly<Record<string, string>>[] =>
  fake.requests.filter((r) => r.operation === operation).map((r) => r.params);
const overlay = (stream: string | null = null): OverlayCanvas =>
  new OverlayCanvas(new RecordingContext(1280, 720).ctx, { stream });

/** Shows moments until `enough` says so and stops; meanwhile the fake waits when it has nothing new to send. */
async function until(
  fake: FakeUnit,
  start: (onUpdate: (m: Moment) => void) => Attachment,
  enough: (seen: readonly Moment[]) => boolean,
): Promise<{ shown: Attachment; moments: Moment[] }> {
  const moments: Moment[] = [];
  const stopped = deferred();
  fake.onIdle = () => stopped.promise;
  const shown = start((m) => {
    moments.push(m);
    if (!enough(moments)) return;
    shown.stop();
    stopped.resolve();
  });
  await shown.done;
  return { shown, moments };
}

describe("at a moment", () => {
  it("from a yard: what was there, what happened before, the cameras' pictures; once", async () => {
    const fake = yardUnit();
    const kept = new Kept();
    const boxes = overlay();
    const updates: Moment[] = [];
    const shown = attach([kept, boxes], yardOf(fake), {
      place: PLACE,
      at: LAST_NOW,
      feedS: 3600,
      image,
      focus: [V27],
      onUpdate: (m) => updates.push(m),
    });
    await shown.done;
    expect(shown.count).toBe(1);
    const [m] = kept.moments;
    expect(updates).toEqual([m]);
    expect(shown.moment).toBe(m);
    expect(m!.place!.id).toBe(PLACE);
    expect([...m!.streams.keys()]).toEqual(["cam-a", "cam-b", "cam-c"]);
    expect(timeOf(m!)).toBe(LAST_NOW);
    expect([...m!.trails]).toEqual([
      [V27, [[11.82, 0.14]]],
      [P5, [[11.82, 0.14]]],
    ]); // the fake's history before it knows no positions
    expect(m!.news.map((e) => (e as Event).kind)).toEqual([
      "load",
      "arrived",
      "reversing",
      "stream_down",
      "left",
      "alignment_weak",
    ]);
    expect([...m!.pictures.keys()]).toEqual(["cam-a"]); // the overlay's: the place's first camera
    expect(pictureOf(m!, "cam-a")).toBe(LAST_NOW);
    expect(m!.frames.size).toBe(0);
    expect(m!.focus).toEqual([V27]);
    expect(boxes.stream).toBe("cam-a");
    expect(boxes.drawing.filter((s) => s.role === "box").map((s) => s.id)).toEqual([V27, V27]); // bold: chosen
    const back = Array.from({ length: 10 }, (_, i) => new Date(Date.parse(LAST_NOW) - (10 - i) * 2000).toISOString());
    expect(asked(fake, "getNow").map((p) => p.at)).toEqual([LAST_NOW, ...back]);
    expect(asked(fake, "listEvents")).toEqual([
      { place: PLACE, from: "2026-12-03T05:59:59.500Z", to: LAST_NOW, order: "desc", limit: "200" },
    ]);
    expect(asked(fake, "getStreamPicture")).toEqual([{ at: LAST_NOW }]);
  });

  it("from a client: also each camera's frame nearest to it, and the picture of that frame", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() } });
    const kept = new Kept();
    const at = "2026-12-03T06:57:01Z";
    await attach(kept, clientOf(fake), {
      place: PLACE,
      at,
      streams: ["cam-a", "cam-b"],
      trailS: 4,
      feedS: 7200,
      image,
    }).done;
    const [m] = kept.moments;
    expect(timeOf(m!)).toBe("2026-12-03T06:57:01.000Z");
    expect(m!.frames.get("cam-a")!.time.toISOString()).toBe("2026-12-03T06:57:01.040Z");
    expect(m!.frames.has("cam-b")).toBe(false); // it has no frames: the picture of the moment
    expect(pictureOf(m!, "cam-a")).toBe("2026-12-03T06:57:01.040Z");
    expect(pictureOf(m!, "cam-b")).toBe("2026-12-03T06:57:01.000Z");
    expect([...m!.trails]).toEqual([[V27, [[11.82, 0.14]]]]);
    expect(m!.news).toHaveLength(20);
    expect([(m!.news[0] as Event).kind, (m!.news.at(-1) as Event).kind]).toEqual(["stream_up", "alignment_weak"]);
    expect(asked(fake, "getNow")).toEqual([
      { at },
      { at: "2026-12-03T06:56:57.000Z" },
      { at: "2026-12-03T06:56:59.000Z" },
    ]);
    expect(asked(fake, "listStreamFrames").map((p) => [p.from, p.to])).toEqual([
      ["2026-12-03T06:57:00.000Z", "2026-12-03T06:57:02.000Z"],
      ["2026-12-03T06:57:00.000Z", "2026-12-03T06:57:02.000Z"],
    ]);
  });

  it("from a recording: no pictures", async () => {
    const replay = Replay.ofLines(text("recordings", "yard-synthetic.ndjson").split("\n"));
    const kept = new Kept();
    await attach([kept, overlay()], replay, { place: PLACE, at: "2026-12-03T06:57:01Z", image }).done;
    expect(kept.moments[0]!.pictures.size).toBe(0);
    expect(kept.moments[0]!.now!.objects.map((o) => o.id)).toEqual([V27]);
  });

  it("near the first data, or from a recording saved without events: a shorter trail, no news", async () => {
    const kept = new Kept();
    const yard = Replay.ofLines(text("recordings", "yard-synthetic.ndjson").split("\n"));
    await attach(kept, yard, { place: PLACE, at: "2026-12-03T05:00:15Z" }).done; // its data begin at 05:00:09
    expect(timeOf(kept.moments[0]!)).toBe("2026-12-03T05:00:15.000Z");
    const visitsOnly = await Replay.open(file("replay", "visits-only-synthetic.ndjson"));
    await attach(kept, visitsOnly, { place: PLACE, at: "2026-12-03T06:30:00Z" }).done;
    expect(kept.moments[1]!.news).toEqual([]);
    expect(kept.moments[1]!.now!.objects).toHaveLength(2);
  });

  it("asks only for what it is told: no pictures, the cameras of the overlays, a kind", async () => {
    const fake = yardUnit();
    const kept = new Kept();
    await attach([kept, overlay("cam-b"), overlay()], yardOf(fake), {
      place: PLACE,
      at: LAST_NOW,
      pictures: false,
      kind: "vehicle",
      trailS: 0,
    }).done;
    expect(asked(fake, "getStreamPicture")).toEqual([]);
    expect(asked(fake, "getNow")[0]).toMatchObject({ kind: "vehicle" });
    expect(kept.moments[0]!.now!.objects.map((o) => o.id)).toEqual([V27]);
    const both = yardUnit();
    await attach([kept, overlay("cam-b"), overlay()], yardOf(both), { place: PLACE, at: LAST_NOW, image }).done;
    expect([...kept.moments[1]!.pictures.keys()]).toEqual(["cam-b", "cam-a"]);
  });

  it("makes pictures with createImageBitmap where there is one", async () => {
    const fake = yardUnit();
    const kept = new Kept();
    const options = { place: PLACE, at: LAST_NOW, streams: ["cam-a"], trailS: 0 };
    await attach(kept, yardOf(fake), options).done;
    expect(kept.moments[0]!.pictures.size).toBe(0); // Node has none
    const made: Blob[] = [];
    vi.stubGlobal("createImageBitmap", (blob: Blob) => {
      made.push(blob);
      return Promise.resolve({ made: blob.size });
    });
    try {
      await attach(kept, yardOf(fake), options).done;
    } finally {
      vi.unstubAllGlobals();
    }
    expect(made.map((b) => b.type)).toEqual(["image/jpeg"]);
    expect(kept.moments[1]!.pictures.get("cam-a")).toEqual({ made: made[0]!.size });
  });
});

describe("now, and on", () => {
  it("from a yard: what is there as it comes, with the pictures of its time, and every visit as it ends", async () => {
    const fake = yardUnit({ stored: BEFORE_NOWS });
    const map = new MapCanvas(new RecordingContext().ctx);
    const { shown, moments } = await until(
      fake,
      (onUpdate) => attach([map, overlay()], yardOf(fake), { place: PLACE, at: null, image, onUpdate }),
      (seen) => seen.some((m) => m.news.length > 0) && seen.some((m) => timeOf(m) === LAST_NOW),
    );
    expect(shown.count).toBe(moments.length);
    expect([...new Set(moments.map(timeOf))]).toEqual([
      "2026-12-03T06:52:01.400Z", // what is there when it starts
      "2026-12-03T06:57:00.000Z",
      "2026-12-03T06:57:01.000Z",
      "2026-12-03T06:57:06.000Z",
      "2026-12-03T06:59:00.000Z",
      LAST_NOW,
    ]);
    const reports = moments.flatMap((m) => m.news) as VisitReport[];
    expect(reports.map((r) => [r.constructor, r.visit.id])).toEqual([[VisitReport, "weighbridge-V000021"]]);
    // where things have been: the last 20 s
    const at = (t: string): Moment => moments.find((m) => timeOf(m) === t)!;
    expect(at("2026-12-03T06:57:00.000Z").trails.get(P5)).toHaveLength(1);
    expect(at("2026-12-03T06:57:06.000Z").trails.get(V27)).toHaveLength(2);
    expect(at("2026-12-03T06:57:06.000Z").trails.get(P5)).toHaveLength(1);
    expect(at("2026-12-03T06:59:00.000Z").trails.get(V27)).toHaveLength(1);
    expect(at("2026-12-03T06:59:00.000Z").trails.has(P5)).toBe(false);
    // the overlay's camera, a picture of each moment
    const times = asked(fake, "getStreamPicture").map((p) => p.at);
    expect(times[0]).toBe("2026-12-03T06:52:01.400Z");
    expect(times).toContain("2026-12-03T06:57:06.000Z");
    expect(map.drawing.filter((s) => s.role === "vehicle").map((s) => s.id)).toEqual([V27]);
    expect(fake.openStreams).toBe(0);
  });

  it("from a client: live messages, and each camera's frames with their pictures", async () => {
    const fake = yardUnit({ stored: BEFORE_NOWS, frames: { "cam-a": frames() }, storedFrames: 20 });
    const boxes = overlay("cam-a");
    const { moments } = await until(
      fake,
      (onUpdate) => attach(boxes, clientOf(fake), { place: PLACE, image, onUpdate }),
      (seen) => seen.some((m) => m.frames.size > 0) && seen.some((m) => timeOf(m) === LAST_NOW),
    );
    const news = moments.flatMap((m) => m.news) as VisitMessage[];
    expect(news.map((m) => [m.constructor, m.change, m.visit.id])).toEqual([
      [VisitMessage, "opened", P5],
      [VisitMessage, "closed", "weighbridge-V000021"],
      [VisitMessage, "updated", P5],
      [VisitMessage, "updated", V27],
    ]);
    const framed = moments.find((m) => m.frames.size > 0)!;
    expect(framed.frames.get("cam-a")!.g).toBe(26361);
    expect(asked(fake, "streamFrames")).toHaveLength(1);
    expect(asked(fake, "getStreamPicture").map((p) => p.at)).toContain("2026-12-03T06:57:04.040Z");
    expect(asked(fake, "live")).toEqual([{ place: PLACE, kinds: "now,visit,event" }]);
    expect(boxes.drawing[0]).toMatchObject({ role: "background" }); // the fake has no picture of then
    expect(fake.openStreams).toBe(0);
  });

  it("from a client, of one kind: the live moments too; every moment with what the zones are called", async () => {
    const fake = yardUnit({ stored: BEFORE_NOWS });
    const { moments } = await until(
      fake,
      (onUpdate) => attach(new Kept(), clientOf(fake), { place: PLACE, kind: "vehicle", onUpdate }),
      (seen) => seen.some((m) => timeOf(m) === LAST_NOW),
    );
    expect(new Set(moments.flatMap((m) => m.now!.objects.map((o) => o.kind)))).toEqual(new Set(["vehicle"]));
    expect(new Set(moments.map((m) => m.now!.names.zone(PLACE, "scale")))).toEqual(new Set(["Scale"]));
    const at = attach(new Kept(), clientOf(yardUnit()), { place: PLACE, at: LAST_NOW, trailS: 2 });
    await at.done;
    expect(at.moment!.now!.names.zone(PLACE, "queue")).toBe("Queue");
  });

  it("from a recording: to its end", async () => {
    const replay = Replay.ofLines(text("recordings", "yard-synthetic.ndjson").split("\n"));
    const kept = new Kept();
    const shown = attach(kept, replay, { place: PLACE, trailS: 600 });
    await shown.done;
    expect(shown.count).toBe(17);
    expect(timeOf(kept.moments[0]!)).toBe("2026-12-03T07:00:00.000Z"); // what is there at its end
    expect(timeOf(kept.moments[1]!)).toBe("2026-12-03T06:57:00.000Z"); // then from the start: the trails begin anew
    expect(kept.moments[1]!.trails.get(V27)).toEqual([[11.82, 0.14]]);
    expect(kept.moments.at(-1)!.trails.get(V27)).toHaveLength(4);
    const reports = kept.moments.flatMap((m) => m.news) as VisitReport[];
    expect(reports).toHaveLength(11);
    expect(reports.at(-1)!.visit.id).toBe("weighbridge-V000021");
  });
});

describe("a source of a test's own", () => {
  const thing = (id: string, x: number | null): JsonObject => ({
    id,
    kind: "vehicle",
    position: x === null ? null : { x, y: 0 },
  });
  const nowAt = (time: string | null, ...objects: JsonObject[]): Now => Now.read({ place: "p", time, objects });

  /** A yard that says what it is given, at once. */
  function own(place: Place | null, nows: Now[], more: Record<string, unknown> = {}): Yard {
    async function* items<T>(list: T[]): AsyncGenerator<T> {
      yield* list;
    }
    return {
      places: () => Promise.resolve(place === null ? [] : [place]),
      streams: () => Promise.resolve([]),
      now: () => Promise.resolve(nows[0]),
      at: () => Promise.resolve(nows[0]),
      watch: () => items(nows.slice(1)),
      follow: () => items([]),
      events: () => Promise.reject(new Error("not asked")),
      picture: (stream: string, { at }: { at: Date | null }) =>
        Promise.resolve({ stream, time: at, jpeg: new Uint8Array() }),
      ...more,
    } as unknown as Yard;
  }

  it("trails: the last 20 s by object, not of what is nowhere, not twice of a time, anew when time goes back", async () => {
    const kept = new Kept();
    const nows = [
      nowAt(null),
      nowAt("2026-12-03T06:00:00Z", thing("A", 0), thing("B", null)),
      nowAt("2026-12-03T06:00:00Z", thing("A", 0)),
      nowAt("2026-12-03T06:00:10Z", thing("A", 1)),
      nowAt("2026-12-03T06:00:25Z", thing("A", 2)),
      nowAt("2026-12-03T05:59:00Z", thing("A", 3)),
    ];
    const place = Place.read({ id: "p", streams: ["c-1"] });
    await attach([kept, overlay()], own(place, nows), { image }).done;
    expect(kept.moments.map((m) => m.trails.get("A")?.map(([x]) => x))).toEqual([
      undefined,
      [0],
      [0],
      [0, 1],
      [1, 2],
      [3],
    ]);
    expect(kept.moments.some((m) => m.trails.has("B"))).toBe(false);
    expect(pictureOf(kept.moments[0]!, "c-1")).toBeUndefined(); // of no time: the newest
    expect(pictureOf(kept.moments[1]!, "c-1")).toBe("2026-12-03T06:00:00.000Z");
  });

  it("a moment of no time: nothing before it is asked for; a place that is not listed; no camera", async () => {
    const kept = new Kept();
    await attach([kept, overlay()], own(null, [nowAt(null)]), { at: "2026-12-03T06:00:00Z" }).done;
    expect(kept.moments).toHaveLength(1);
    expect(kept.moments[0]!.place).toBeNull();
    expect(kept.moments[0]!.news).toEqual([]);
    expect(kept.moments[0]!.pictures.size).toBe(0);
  });

  it("at a moment: only a lack of data is passed over, before it or in its feed", async () => {
    const at = "2026-12-03T06:00:00Z";
    const place = Place.read({ id: "p", streams: [] });
    const nows = [nowAt(at, thing("A", 0))];
    await expect(attach(new Kept(), own(place, nows), { at, trailS: 0 }).done).rejects.toThrow("not asked");
    const broken = vi.fn().mockResolvedValueOnce(nows[0]).mockRejectedValue(new TypeError("broken"));
    await expect(attach(new Kept(), own(place, nows, { at: broken }), { at }).done).rejects.toThrow("broken");
  });
});

describe("errors and stopping", () => {
  it("fails when asking fails, or when a picture cannot be made; a picture there is not is left out", async () => {
    const fake = yardUnit();
    expect((await errorOf(() => attach(new Kept(), yardOf(fake), { place: "nowhere", at: LAST_NOW }).done)).code).toBe(
      "not_found",
    );
    expect((await errorOf(() => attach(new Kept(), clientOf(fake), { at: LAST_NOW }).done)).message).toMatch(/place/);
    const options = { place: PLACE, at: LAST_NOW, trailS: 0, streams: ["cam-a"] };
    const failing = (): never => {
      throw new TypeError("no canvas");
    };
    await expect(attach(new Kept(), yardOf(fake), { ...options, image: failing }).done).rejects.toThrow("no canvas");
    const kept = new Kept();
    await attach(kept, yardOf(fake), { ...options, image: () => null }).done;
    await attach(kept, yardOf(fake), {
      ...options,
      image: () => Promise.reject(new OutdoorsError("no_data", "no picture")),
    }).done;
    expect(kept.moments.map((m) => m.pictures.size)).toEqual([0, 0]);
  });

  it("an every outside 0-86400 or a since that is no time: done fails, and nothing is left reading", async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown): void => void unhandled.push(e);
    process.on("unhandledRejection", note);
    try {
      for (const every of [NaN, -1, 86_400.5]) {
        const fake = yardUnit();
        const error = await errorOf(() => attach(overlay("cam-a"), clientOf(fake), { place: PLACE, every }).done);
        expect([error.code, error.field, error.message]).toEqual([
          "invalid_param",
          "every",
          "every is a number of seconds from 0 to 86400",
        ]);
        expect(fake.requests).toEqual([]); // before anything is asked
      }
      const fake = yardUnit({ stored: BEFORE_NOWS });
      const error = await errorOf(() => attach(new Kept(), yardOf(fake), { place: PLACE, since: NaN }).done);
      expect([error.code, error.field]).toEqual(["invalid_param", "since"]);
      await pause(50); // a stream left reading fails by now
      expect(unhandled).toEqual([]);
      expect(fake.openStreams).toBe(0);
    } finally {
      process.off("unhandledRejection", note);
    }
    for (const every of [0, 86_400]) {
      const fake = yardUnit();
      const start = (onUpdate: (m: Moment) => void): Attachment =>
        attach(overlay("cam-a"), clientOf(fake), { place: PLACE, every, image, onUpdate });
      expect((await until(fake, start, (seen) => seen.length > 0)).moments).toHaveLength(1);
    }
    // at a moment no frames are asked for, so every is not used
    await attach(new Kept(), clientOf(yardUnit()), { place: PLACE, at: LAST_NOW, trailS: 0, every: NaN }).done;
  });

  it("the only place of a unit; a unit with no data yet", async () => {
    const fake = new FakeUnit();
    const { moments } = await until(
      fake,
      (onUpdate) => attach(overlay(), clientOf(fake), { image, onUpdate }),
      (seen) => seen.length > 0,
    );
    expect(moments[0]!.place!.id).toBe(PLACE);
    expect(moments[0]!.now!.time).toBeNull();
    expect(moments[0]!.pictures.size).toBe(0);
    expect(asked(fake, "getStreamPicture")).toEqual([{}]); // the newest: there is none
  });

  it("stops: at once, with a signal that was aborted, with one that aborts later", async () => {
    const fake = yardUnit();
    const kept = new Kept();
    const shown = attach(kept, yardOf(fake), { place: PLACE, at: LAST_NOW });
    shown.setFocus([V27]); // nothing shown yet: nothing to show again
    shown.stop();
    await shown.done;
    expect(shown.count).toBe(0);
    expect(shown.moment).toBeNull();
    const aborted = new AbortController();
    aborted.abort();
    const never = attach(kept, yardOf(fake), { place: PLACE, signal: aborted.signal });
    await never.done;
    expect(never.count).toBe(0);
    const going = yardUnit({ stored: BEFORE_NOWS });
    const later = new AbortController();
    const stopped = deferred();
    going.onIdle = () => stopped.promise;
    const on = attach(kept, yardOf(going), {
      place: PLACE,
      pictures: false,
      signal: later.signal,
      onUpdate: () => {
        if (on.count < 3) return;
        later.abort();
        stopped.resolve();
      },
    });
    await on.done;
    expect(on.count).toBe(3);
    expect(going.openStreams).toBe(0);
    expect(asked(going, "getStreamPicture")).toEqual([]);
  });

  it("setFocus(): shows the last moment again with other visits chosen", async () => {
    const kept = new Kept();
    const shown = attach(kept, yardOf(yardUnit()), { place: PLACE, at: LAST_NOW, trailS: 0 });
    await shown.done;
    shown.setFocus({ [V27]: "#123456" });
    expect(shown.count).toBe(2);
    expect(kept.moments[1]!.focus).toEqual({ [V27]: "#123456" });
    expect(kept.moments[1]!.now).toBe(kept.moments[0]!.now);
    expect(kept.moments[1]!.news).toEqual([]);
  });
});

describe("the bitmaps it makes", () => {
  type Bitmap = { close: Mock<() => void> };
  /** Runs `work` where createImageBitmap makes bitmaps whose closing is counted; `made` is told of each. */
  async function withBitmaps(
    work: (bitmaps: Bitmap[]) => Promise<void>,
    made?: (n: number) => void,
  ): Promise<Bitmap[]> {
    const bitmaps: Bitmap[] = [];
    vi.stubGlobal("createImageBitmap", () => {
      const one = { close: vi.fn() };
      const n = bitmaps.push(one); // not inside `made?.()`: without `made` that would not be done
      made?.(n);
      return Promise.resolve(one);
    });
    try {
      await work(bitmaps);
    } finally {
      vi.unstubAllGlobals();
    }
    return bitmaps;
  }
  const closed = (bitmaps: Bitmap[]): number[] => bitmaps.map((b) => b.close.mock.calls.length);

  it("now, and on: each is closed once a newer one is shown, the last one when it stops", async () => {
    const open: number[] = [];
    const bitmaps = await withBitmaps(async (made) => {
      const fake = yardUnit({ stored: BEFORE_NOWS });
      const { shown } = await until(
        fake,
        (onUpdate) =>
          attach(overlay(), yardOf(fake), {
            place: PLACE,
            onUpdate: (m) => {
              open.push(closed(made).filter((n) => n === 0).length);
              onUpdate(m);
            },
          }),
        (seen) => seen.some((m) => timeOf(m) === LAST_NOW),
      );
      expect(shown.moment!.pictures.size).toBe(0); // stopped: nothing left to draw again
    });
    expect(bitmaps.length).toBeGreaterThan(2);
    expect(new Set(open)).toEqual(new Set([1])); // only the one shown
    expect(closed(bitmaps)).toEqual(bitmaps.map(() => 1));
  });

  it("at a moment: kept for setFocus until it stops; one made too late is closed; the caller's own are not", async () => {
    const options = { place: PLACE, at: LAST_NOW, trailS: 0, streams: ["cam-a"] };
    let stopping: Attachment | null = null;
    const bitmaps = await withBitmaps(
      async (made) => {
        const shown = attach(new Kept(), yardOf(yardUnit()), options);
        await shown.done;
        expect(closed(made)).toEqual([0]); // setFocus draws it again
        shown.stop();
        expect(closed(made)).toEqual([1]);
        shown.setFocus([V27]);
        expect([shown.count, shown.moment!.pictures.size]).toEqual([2, 0]);
        stopping = attach(new Kept(), yardOf(yardUnit()), options);
        await stopping.done;
      },
      (n) => (n === 2 ? stopping!.stop() : undefined),
    );
    expect(closed(bitmaps)).toEqual([1, 1]);
    expect(stopping!.count).toBe(0); // stopped while its picture was made: nothing shown
    const mine = { close: vi.fn() };
    const own = attach(new Kept(), yardOf(yardUnit()), { ...options, image: () => mine as unknown as ImageBitmap });
    await own.done;
    own.stop();
    expect(own.moment!.pictures.size).toBe(0);
    expect(mine.close).not.toHaveBeenCalled();
    const none: Attachment = attach(new Kept(), yardOf(yardUnit()), {
      ...options,
      image: () => (none.stop(), null), // stopped while it made no picture
    });
    await none.done;
    expect(none.count).toBe(0);
  });
});
