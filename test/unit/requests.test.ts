// What every call asks the unit for: all that it was given, and nothing else.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OutdoorsClient,
  Yard,
  type Api,
  type CountsOptions,
  type EventsOptions,
  type ExportLogParams,
  type ExportOptions,
  type FollowOptions,
  type FollowVisitsOptions,
  type FrameHistoryOptions,
  type FramesOptions,
  type GetCountsParams,
  type GetNowParams,
  type ListEventsOptions,
  type ListEventsParams,
  type ListStreamFramesParams,
  type ListStreamsParams,
  type ListVisitsOptions,
  type ListVisitsParams,
  type LiveOptions,
  type LiveParams,
  type MomentOptions,
  type PacketsOptions,
  type PictureOptions,
  type RecordOptions,
  type SaveOptions,
  type StreamFramesParams,
  type VisitsOptions,
  type WaitForOptions,
  type WatchOptions,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";
import type { FetchLike } from "../../src/internal/defaults.js";
import { OPERATIONS } from "../../src/testing/params.js";
import { clientOf, errorOf, inFolder } from "../helpers/support.js";

type Query = Record<string, string>;
/** Everything a call can be given, apart from what is no business of the unit. */
type Given<T> = Required<Omit<T, "signal" | "lastId" | "resume" | "maxReconnects" | "timeoutMs">>;

const PLACE = { place: "p", stream: "s" };
const WHEN = { from: "-1h", to: "2026-12-03" };
const SPAN = { since: "-1h", until: "2026-12-03" };
const DAYS = { since: "-1h", until: "2026-12-03", last: null, day: null };
const SEEN = { kind: "vehicle", zone: "z 1", minS: 2.5 } as const;
const SENT_SEEN = { kind: "vehicle", zone: "z 1", min_s: "2.5" };
const SORT = { type: "car", load: "none", state: "open", complete: false };
const SENT_SORT = { type: "car", load: "none", state: "open", complete: "false" };
const PAGED = { order: "desc", limit: 7, cursor: "a+b=" };
const SENT_PAGED = { order: "desc", limit: "7", cursor: "a+b=" };
const NEWEST = { order: "desc", limit: "200" };
const OLDEST = { order: "asc", limit: "200" };

const EVENTS = { "Content-Type": "text/event-stream" };
const HELLO = 'event: hello\ndata: {"id": 1, "time": "2026-12-03T05:00:00Z"}\n\n';

/** What is sent for a call that fails at its last request; with `hello` its live stream opens first. */
async function sentBy(
  work: (fetch: FetchLike) => unknown,
  hello = false,
): Promise<{ first: URL; last: URL; headers: Headers }> {
  const sent: [url: URL, headers: Headers][] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    expect(init?.method ?? "GET").toBe("GET");
    sent.push([url, new Headers(init?.headers)]);
    const names = ["/api/v3/places", "/api/v3/streams"].includes(url.pathname) && url.search === "";
    if (names) return Response.json({ items: [] });
    if (hello && url.pathname === "/api/v3/live") return new Response(HELLO, { headers: EVENTS });
    return Response.json({ error: { code: "x" } }, { status: 404 });
  };
  expect((await errorOf(() => work(fetch))).code).toBe("x");
  const [last, headers] = sent.at(-1)!;
  return { first: sent[0]![0], last, headers };
}

/** The parameters of a request, each once. */
function queryOf(url: URL): Query {
  const pairs = [...url.searchParams];
  expect(new Set(pairs.map(([name]) => name)).size).toBe(pairs.length);
  return Object.fromEntries(pairs);
}

describe("an operation", () => {
  const sends: Record<string, readonly [ask: (api: Api) => unknown, path: string, query?: Query]> = {
    getRoot: [(api) => api.getRoot(), "/"],
    getOpenApi: [(api) => api.getOpenApi(), "/openapi.json"],
    getHealth: [(api) => api.getHealth(), "/health"],
    getMetrics: [(api) => api.getMetrics(), "/metrics"],
    listStreams: [
      (api) => api.listStreams({ place: "p", kind: "camera" } satisfies Given<ListStreamsParams>),
      "/streams",
      { place: "p", kind: "camera" },
    ],
    getStream: [(api) => api.getStream("a/b c"), "/streams/a%2Fb%20c"],
    listStreamFrames: [
      (api) =>
        api.listStreamFrames("a/b", {
          ...WHEN,
          limit: 7,
          cursor: "a+b=",
          layers: ["clean", "raw"],
          every: 0.4,
        } satisfies Given<ListStreamFramesParams>),
      "/streams/a%2Fb/frames",
      { ...WHEN, limit: "7", cursor: "a+b=", layers: "clean,raw", every: "0.4" },
    ],
    getFrame: [(api) => api.getFrame("a/b", 5, { layers: ["raw"] }), "/streams/a%2Fb/frames/5", { layers: "raw" }],
    streamFrames: [
      (api) => api.streamFrames("a/b", { layers: ["raw"], maxS: 60 } satisfies Given<StreamFramesParams>).next(),
      "/streams/a%2Fb/live",
      { layers: "raw", max_s: "60" },
    ],
    getStreamPicture: [(api) => api.getStreamPicture("a/b", { at: "now" }), "/streams/a%2Fb/picture", { at: "now" }],
    listPlaces: [(api) => api.listPlaces(), "/places"],
    getPlace: [(api) => api.getPlace("a/b"), "/places/a%2Fb"],
    getNow: [
      (api) => api.getNow("a/b", { at: "-5m", kind: "person" } satisfies Given<GetNowParams>),
      "/places/a%2Fb/now",
      { at: "-5m", kind: "person" },
    ],
    getAlignment: [(api) => api.getAlignment("a/b"), "/places/a%2Fb/alignment"],
    listVisits: [
      (api) => api.listVisits({ ...PLACE, ...SORT, ...SEEN, ...WHEN, ...PAGED } satisfies Given<ListVisitsParams>),
      "/visits",
      { ...PLACE, ...SENT_SORT, ...SENT_SEEN, ...WHEN, ...SENT_PAGED },
    ],
    getVisit: [(api) => api.getVisit("a/b"), "/visits/a%2Fb"],
    getVisitPath: [(api) => api.getVisitPath("a/b", { step: 2 }), "/visits/a%2Fb/path", { step: "2" }],
    getVisitPicture: [(api) => api.getVisitPicture("a/b", { when: "left" }), "/visits/a%2Fb/picture", { when: "left" }],
    listEvents: [
      (api) =>
        api.listEvents({ ...PLACE, visit: "v", kind: "left", ...WHEN, ...PAGED } satisfies Given<ListEventsParams>),
      "/events",
      { ...PLACE, visit: "v", kind: "left", ...WHEN, ...SENT_PAGED },
    ],
    getCounts: [
      (api) => api.getCounts({ place: "p", ...SEEN, ...WHEN, bucket: "day" } satisfies Given<GetCountsParams>),
      "/counts",
      { place: "p", ...SENT_SEEN, ...WHEN, bucket: "day" },
    ],
    live: [
      (api) =>
        api
          .live({
            ...PLACE,
            kinds: ["visit", "now"],
            since: "-1h",
            maxS: 60,
            lastEventId: 5,
          } satisfies Given<LiveParams>)
          .next(),
      "/live",
      { ...PLACE, kinds: "visit,now", since: "-1h", max_s: "60" },
    ],
    exportLog: [
      (api) => api.exportLog({ place: "p", ...WHEN, kinds: ["event"] } satisfies Given<ExportLogParams>).next(),
      "/export",
      { place: "p", ...WHEN, kinds: "event" },
    ],
  };

  it("has a method", () => expect(Object.keys(sends)).toEqual(Object.keys(OPERATIONS)));

  for (const [operation, [ask, path, query = {}]] of Object.entries(sends)) {
    it(operation, async () => {
      const { last, headers } = await sentBy((fetch) => ask(new OutdoorsClient("http://unit/prefix", { fetch }).api));
      expect([last.pathname, queryOf(last)]).toEqual([`/prefix/api/v3${path}`, query]);
      expect(headers.get("Last-Event-ID")).toBe(operation === "live" ? "5" : null);
      // an error says what was asked
      const { api } = new OutdoorsClient("http://x", { fetch: () => Promise.reject(new Error("gone")), retries: 0 });
      expect((await errorOf(() => ask(api))).message).toBe(`${operation}: Error: gone`);
    });
  }
});

describe("a call of the client", () => {
  const passes: Record<
    string,
    readonly [ask: (unit: OutdoorsClient, to: string) => unknown, path: string, query: Query]
  > = {
    live: [
      (unit) => unit.live({ ...PLACE, kinds: ["now", "visit"], since: "-1h" } satisfies Given<LiveOptions>).next(),
      "/live",
      { ...PLACE, kinds: "now,visit", since: "-1h" },
    ],
    follow: [
      (unit) =>
        unit.follow({ ...PLACE, kind: "person", zone: "z", since: "-1h" } satisfies Given<FollowVisitsOptions>).next(),
      "/visits",
      { ...PLACE, kind: "person", zone: "z", state: "closed", from: "-1h", ...OLDEST },
    ],
    watch: [
      (unit) => unit.watch("p", { kind: "person", stream: "s" } satisfies Given<WatchOptions>).next(),
      "/live",
      { place: "p", kinds: "now" },
    ],
    waitFor: [
      (unit) =>
        unit.waitFor("left", {
          ...PLACE,
          kinds: ["event", "visit"],
          since: "-1h",
        } satisfies Given<WaitForOptions>),
      "/live",
      { ...PLACE, kinds: "event,visit", since: "-1h" },
    ],
    visits: [
      (unit) =>
        unit
          .visits({
            ...PLACE,
            ...SORT,
            ...SEEN,
            ...SPAN,
            order: "desc",
            limit: null,
          } satisfies Given<ListVisitsOptions>)
          .next(),
      "/visits",
      { ...PLACE, ...SENT_SORT, ...SENT_SEEN, ...WHEN, ...NEWEST },
    ],
    events: [
      (unit) =>
        unit
          .events({
            ...PLACE,
            visit: "v",
            kind: "left",
            ...SPAN,
            order: "desc",
            limit: 300,
          } satisfies Given<ListEventsOptions>)
          .next(),
      "/events",
      { ...PLACE, visit: "v", kind: "left", ...WHEN, ...NEWEST },
    ],
    path: [(unit) => unit.path("v", { step: 0.5 }), "/visits/v/path", { step: "0.5" }],
    export: [
      (unit) => unit.export({ place: "p", ...SPAN, kinds: ["event", "visit"] } satisfies Given<ExportOptions>).next(),
      "/export",
      { place: "p", ...WHEN, kinds: "event,visit" },
    ],
    save: [
      (unit, to) => unit.save(to, { place: "p", ...SPAN, kinds: ["event"] } satisfies Given<ExportOptions>),
      "/export",
      { place: "p", ...WHEN, kinds: "event" },
    ],
    "streams.list": [
      (unit) => unit.streams.list({ place: "p", kind: "camera" } satisfies Given<ListStreamsParams>),
      "/streams",
      { place: "p", kind: "camera" },
    ],
    "streams.frames": [
      (unit) =>
        unit.streams.frames("s", { since: "-1h", layers: ["raw"], every: 0.5 } satisfies Given<FramesOptions>).next(),
      "/streams/s/frames",
      { from: "-1h", layers: "raw", every: "0.5", limit: "200" },
    ],
    "streams.history": [
      (unit) =>
        unit.streams
          .history("s", { ...SPAN, layers: ["raw"], every: 0.5, limit: 7 } satisfies Given<FrameHistoryOptions>)
          .next(),
      "/streams/s/frames",
      { ...WHEN, layers: "raw", every: "0.5", limit: "7" },
    ],
    "streams.packets": [
      (unit) => unit.streams.packets("s", { since: "-1h" } satisfies Given<PacketsOptions>).next(),
      "/streams/s/frames",
      { from: "-1h", layers: "clean,raw", limit: "200" },
    ],
    "streams.picture": [(unit) => unit.streams.picture("s", { at: "-5m" }), "/streams/s/picture", { at: "-5m" }],
  };

  it("is in the list", () => {
    const methods = (of: object): string[] =>
      Object.getOwnPropertyNames(Object.getPrototypeOf(of)).filter((name) => name !== "constructor");
    const unit = new OutdoorsClient("http://x");
    const known = [...methods(unit), ...methods(unit.streams).map((name) => `streams.${name}`)];
    const others = ["close", "names", "record"];
    expect(known.filter((name) => !others.includes(name)).sort()).toEqual(Object.keys(passes).sort());
  });

  for (const [call, [ask, path, query]] of Object.entries(passes)) {
    it(call, () =>
      inFolder(async (folder) => {
        const to = join(folder, "x.ndjson");
        const follows = call === "follow";
        const { first, last } = await sentBy((fetch) => ask(new OutdoorsClient("http://unit", { fetch }), to), follows);
        expect([last.pathname, queryOf(last)]).toEqual([`/api/v3${path}`, query]);
        if (follows) expect([first.pathname, queryOf(first)]).toEqual(["/api/v3/live", { ...PLACE, kinds: "visit" }]);
      }),
    );
  }

  it("record", () =>
    inFolder(async (folder) => {
      const fake = new FakeUnit();
      fake.closeVisit(makeVisit());
      const ask = { place: "weighbridge", stream: "cam-a", kinds: ["visit", "now"], since: "-1h" };
      const until = { seconds: 60, messages: 1 };
      await clientOf(fake).record(join(folder, "x.ndjson"), { ...ask, ...until } satisfies Given<RecordOptions>);
      const { params } = fake.requests.find((r) => r.operation === "live")!;
      expect(params).toEqual({ ...ask, kinds: "visit,now" });
    }));
});

describe("a call of the yard", () => {
  const passes: Record<string, readonly [ask: (yard: Yard, to: string) => unknown, path: string, query: Query]> = {
    about: [(yard) => yard.about(), "/", {}],
    streams: [(yard) => yard.place("p").streams(), "/streams", { place: "p" }],
    alignment: [(yard) => yard.alignment("p"), "/places/p/alignment", {}],
    now: [
      (yard) => yard.now({ place: "p", kind: "person" } satisfies Given<MomentOptions>),
      "/places/p/now",
      { kind: "person" },
    ],
    at: [
      (yard) => yard.at("-5m", { place: "p", kind: "person" } satisfies Given<MomentOptions>),
      "/places/p/now",
      { at: "-5m", kind: "person" },
    ],
    watch: [
      (yard) => yard.watch({ place: "p", kind: "person" } satisfies Given<MomentOptions>).next(),
      "/live",
      { place: "p", kinds: "now" },
    ],
    visits: [
      (yard) => yard.visits({ ...PLACE, ...SORT, ...SEEN, ...DAYS, limit: 300 } satisfies Given<VisitsOptions>),
      "/visits",
      { ...PLACE, ...SENT_SORT, ...SENT_SEEN, ...WHEN, ...NEWEST },
    ],
    visit: [(yard) => yard.visit("v"), "/visits/v", {}],
    follow: [
      (yard) =>
        yard.follow({ ...PLACE, kind: "person", zone: "z", since: "-1h" } satisfies Given<FollowOptions>).next(),
      "/visits",
      { ...PLACE, kind: "person", zone: "z", state: "closed", from: "-1h", ...OLDEST },
    ],
    events: [
      (yard) => yard.events({ ...PLACE, visit: "v", kind: "left", ...DAYS, limit: 7 } satisfies Given<EventsOptions>),
      "/events",
      { ...PLACE, visit: "v", kind: "left", ...WHEN, order: "desc", limit: "7" },
    ],
    counts: [
      (yard) => yard.counts({ place: "p", ...SEEN, ...DAYS, bucket: "day" } satisfies Given<CountsOptions>),
      "/counts",
      { place: "p", ...SENT_SEEN, ...WHEN, bucket: "day" },
    ],
    picture: [
      (yard) => yard.picture({ stream: "s", at: "-5m", visit: null, when: null } satisfies Given<PictureOptions>),
      "/streams/s/picture",
      { at: "-5m" },
    ],
    save: [
      (yard, to) => yard.save(to, { place: "p", ...DAYS, kinds: ["event"] } satisfies Given<SaveOptions>),
      "/export",
      { place: "p", ...WHEN, kinds: "event" },
    ],
  };

  for (const [call, [ask, path, query]] of Object.entries(passes)) {
    it(call, () =>
      inFolder(async (folder) => {
        const to = join(folder, "x.ndjson");
        const { last } = await sentBy((fetch) => ask(new Yard("http://unit", { fetch }), to), call === "follow");
        expect([last.pathname, queryOf(last)]).toEqual([`/api/v3${path}`, query]);
      }),
    );
  }
});
