// Advanced mode on a fake unit.
import { describe, expect, it } from "vitest";
import {
  AlignmentMessage,
  ByeMessage,
  EventMessage,
  GapMessage,
  HelloMessage,
  NowMessage,
  OtherMessage,
  OutdoorsClient,
  StreamMessage,
  VisitMessage,
  type AsyncStream,
  type FetchLike,
  type Message,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeEvent, makeVisit, useFake } from "pdigger-outdoors-sdk/testing";
import { Cursor, Remembered } from "../../src/internal/live.js";
import { readMessage } from "../../src/messages.js";
import { OPERATIONS } from "../../src/testing/params.js";
import { VISIT, all, clientOf, errorOf, everything, frames, yardUnit } from "../helpers/support.js";

describe("operations", () => {
  it("every one", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    const { api } = clientOf(fake);
    expect((await api.getRoot()).boot).toBe(fake.boot);
    expect(Object.keys((await api.getOpenApi()).paths as object)).toHaveLength(22);
    expect((await api.getHealth()).status).toBe("ok");
    const metrics = await api.getMetrics();
    expect(metrics.items[0]).toEqual({ name: "outdoors_visits", labels: {}, value: 19 });
    expect(metrics.items[1]).toEqual({ name: "outdoors_stream_live", labels: { stream: "cam-a" }, value: 1 });
    expect(metrics.text).toContain("# TYPE outdoors_visits gauge\n");
    expect(await api.listStreams({ place: "weighbridge", kind: "camera" })).toHaveLength(3);
    expect((await api.getStream("cam-a")).name).toBe("Gatehouse");
    const asked = { from: "2026-12-03T06:57:00Z", to: "now", every: 0.5 };
    const page = await api.listStreamFrames("cam-a", { ...asked, limit: 5 });
    expect(page.items.map((f) => f.g)).toEqual([26341, 26344, 26347, 26350, 26353]);
    const next = await api.listStreamFrames("cam-a", { ...asked, cursor: page.next });
    expect(next.items.map((f) => f.g)).toEqual([26356, 26359]);
    expect(next.next).toBeNull();
    expect((await api.getFrame("cam-a")).g).toBe(26360);
    const frame = await api.getFrame("cam-a", 26350, { layers: ["clean", "raw"] });
    expect([frame.g, frame.packet !== null]).toEqual([26350, true]);
    const live = await api.streamFrames("cam-a", { layers: ["clean"], maxS: 60 }).take(2);
    expect(live.map((f) => f.g)).toEqual([26361, 26362]);
    expect((await api.getStreamPicture("cam-a", { at: "now" })).time).not.toBeNull();
    expect(await api.listPlaces()).toHaveLength(3);
    expect((await api.getPlace("weighbridge")).units).toBe("m");
    const now = await api.getNow("weighbridge", { at: "2026-12-03T05:33:00Z", kind: "vehicle" });
    expect([now.vehicles, now.people]).toEqual([1, 0]);
    expect((await api.getAlignment("weighbridge")).reference).toBe("cam-a");
    const visits = await api.listVisits({
      place: "weighbridge",
      stream: "cam-a",
      kind: "vehicle",
      type: "semi_trailer",
      load: "loaded",
      state: "closed",
      zone: "scale",
      complete: true,
      minS: 1,
      from: "2026-12-03",
      to: "2026-12-03",
      order: "desc",
      limit: 1,
    });
    expect(visits.items.map((v) => v.id)).toEqual(["weighbridge-V000018"]);
    expect(visits.next).not.toBeNull();
    expect((await api.getVisit(VISIT)).id).toBe(VISIT);
    expect((await api.getVisitPath(VISIT, { step: 1 })).points).toHaveLength(2);
    expect((await api.getVisitPicture(VISIT, { when: "best" })).jpeg.length).toBeGreaterThan(100);
    const events = await api.listEvents({
      place: "weighbridge",
      stream: "cam-b",
      visit: VISIT,
      kind: "left",
      from: "2026-12-03",
      to: "now",
      order: "asc",
      limit: 9,
    });
    expect(events.items.map((e) => e.id)).toEqual([`${VISIT}-e11`]);
    const counted = { place: "weighbridge", kind: "vehicle", from: "-3d", to: "now", bucket: "day" };
    expect((await api.getCounts(counted)).buckets.length).toBeGreaterThan(1);
    const some = (await api.getCounts({ zone: "scale", minS: 100 })).total.arrived;
    const onScale = (await api.getCounts({ zone: "scale" })).total.arrived;
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(onScale);
    expect((await api.getCounts()).total.arrived).toBeGreaterThan(onScale);
    const [hello] = await api.live({ place: "weighbridge", kinds: ["visit"], since: "-1h", maxS: 60 }).take(1);
    expect(hello).toBeInstanceOf(HelloMessage);
    const more = await api.live({ stream: "cam-a", kinds: "visit", lastEventId: 50 }).take(3);
    expect(more.map((m) => m.kind)).toEqual(["hello", "visit", "visit"]);
    expect(more.slice(1).every((m) => (m.id as number) > 50)).toBe(true);
    const exported = { place: "weighbridge", from: "2026-12-03", to: "now", kinds: ["event"] };
    const lines = await api.exportLog(exported).take(2);
    expect((JSON.parse(lines[0]!) as { schema: string }).schema).toBe("om3-record-1");
    expect(new Set(fake.requests.map((r) => r.operation))).toEqual(new Set(Object.keys(OPERATIONS)));
    expect(fake.openStreams).toBe(0);
  });

  it("errors of the unit", async () => {
    const { api } = clientOf(yardUnit());
    const error = await errorOf(() => api.getVisit("nothing"));
    expect([error.code, error.status, error.field]).toEqual(["not_found", 404, "visit"]);
  });

  it("wrong times are refused before anything is sent", async () => {
    const fake = yardUnit();
    const unit = clientOf(fake);
    const wrong = true as unknown as number;
    for (const [work, field] of [
      [() => unit.api.listEvents({ from: wrong }), "from"],
      [() => unit.api.listVisits({ to: NaN }), "to"],
      [() => unit.api.getNow("weighbridge", { at: 1e12 }), "at"],
      [() => unit.api.live({ since: wrong }), "since"],
      [() => unit.live({ since: wrong }), "since"],
      [() => unit.follow({ since: wrong }), "since"],
      [() => unit.visits({ until: wrong }), "until"],
      [() => unit.events({ since: wrong }), "since"],
      [() => unit.export({ until: wrong }), "until"],
      [() => unit.streams.frames("cam-a", { since: wrong }), "since"],
      [() => unit.streams.packets("cam-a", { since: wrong }), "since"],
      [() => unit.streams.history("cam-a", { until: wrong }), "until"],
      [() => unit.streams.picture("cam-a", { at: wrong }), "at"],
      [() => unit.waitFor("stopped", { since: wrong }), "since"],
      [() => unit.save("/nowhere/x", { since: wrong }), "since"],
      [() => unit.record("/nowhere/x", { since: wrong }), "since"],
    ] as const) {
      const error = await errorOf(work);
      expect([error.code, error.field]).toEqual(["invalid_param", field]);
    }
    expect(fake.requests).toEqual([]);
  });

  it("a document that is none", async () => {
    const fake = new FakeUnit();
    fake.reply("getOpenApi", Response.json([]));
    expect((await errorOf(() => clientOf(fake).api.getOpenApi())).code).toBe("decode");
  });

  it("names are read once", async () => {
    const fake = yardUnit();
    const unit = clientOf(fake);
    fake.fail("listPlaces", { status: 404, code: "not_found" });
    expect((await unit.names()).zone("weighbridge", "scale")).toBe("scale");
    expect((await unit.names()).zone("weighbridge", "scale")).toBe("Scale");
    expect((await unit.names()).gate("weighbridge", "barrier")).toBe("Barrier");
    expect(fake.requests.filter((r) => r.operation === "listPlaces")).toHaveLength(2);
  });
});

describe("a closed client", () => {
  it("says so", async () => {
    const unit = clientOf(yardUnit());
    unit.close();
    const error = await errorOf(() => unit.api.getRoot());
    expect([error.code, error.message]).toEqual(["stream_closed", "getRoot: the client is closed"]);
    expect((await errorOf(() => unit.live().next())).code).toBe("stream_closed");
  });

  it("ends its streams", async () => {
    const fake = new FakeUnit();
    fake.closeVisit(makeVisit());
    const unit = clientOf(fake);
    fake.onIdle = () => unit.close();
    const error = await errorOf(() => all(unit.live({ since: "-1h", kinds: "visit" })));
    expect([error.code, error.message]).toEqual(["stream_closed", "the client is closed"]);
    expect([fake.openStreams, fake.time.slept]).toEqual([0, []]);
  });
});

describe("live", () => {
  it("every kind of message", async () => {
    const messages = await everything(clientOf(yardUnit({ stored: 15 })).live({ place: "weighbridge" }));
    const types = [VisitMessage, EventMessage, NowMessage, AlignmentMessage, StreamMessage];
    expect(new Set(messages.map((m) => m.constructor))).toEqual(new Set(types));
    const ids = messages.flatMap((m) => m.id ?? []);
    expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b));
    expect(Math.min(...ids)).toBeGreaterThan(15);
    const event = messages.find((m) => m instanceof EventMessage)!;
    expect(event.event.names.zone("weighbridge", "scale")).toBe("Scale");
  });

  it("survives everything", async () => {
    const fake = yardUnit({ stored: 30, chunk: 7 });
    fake.breakAfter(4);
    fake.byeAfter(5);
    fake.inject("event: odd_kind\ndata: {}\n\nevent: visit\nid: 9999\ndata: {}\n\n: hb\n\n", { after: 3 });
    const messages = await everything(clientOf(fake, { log: () => undefined }).live({ since: "2026-12-03T05:00:00Z" }));
    const ids = messages.flatMap((m) => m.id ?? []);
    expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b));
    const logged = (fake as unknown as { log: { id: number }[] }).log.map((m) => m.id);
    expect(ids).toEqual(logged.filter((id) => id >= ids[0]!));
    expect(messages.filter((m) => m instanceof OtherMessage)).toHaveLength(1);
    expect(messages.some((m) => m instanceof HelloMessage || m instanceof ByeMessage)).toBe(false);
    expect(messages.some((m) => m instanceof NowMessage)).toBe(true);
    expect(fake.time.slept).toHaveLength(2);
    expect(fake.openStreams).toBe(0);
  });

  it("tells of what was lost and what broke", async () => {
    const fake = new FakeUnit();
    fake.inject("event: visit\nid: 9\ndata: {}\n\nevent: now\ndata: no json\n\n", { after: 1 });
    fake.breakAfter(1);
    const notes: [string, string][] = [];
    const unit = clientOf(fake, { log: (level, message) => void notes.push([level, message]) });
    fake.fail("listPlaces", { status: 500, code: "internal" });
    fake.fail("live", { retryMs: 100 });
    await everything(unit.live());
    const [names, again, visit, now, broke] = notes;
    expect(names).toEqual(["debug", "no names: HTTP 500 internal: the unit is starting"]);
    const tried = /^live: HTTP 503 not_ready: the unit is starting; try 2 of 4 in 0\.\d\d s$/;
    expect(again).toEqual(["debug", expect.stringMatching(tried)]);
    expect(visit).toEqual(["warning", "a 'visit' message was skipped: decode: Visit: not a JSON object"]);
    expect(now).toEqual(["warning", expect.stringMatching(/^a 'now' message was skipped: SyntaxError: /)]);
    const broken = /^the stream broke \(transport: live: TypeError: terminated\); connecting again in 0\.\d\d s$/;
    expect(broke).toEqual(["warning", expect.stringMatching(broken)]);
    expect(notes).toHaveLength(5);
  });

  it("stream states", async () => {
    const [message] = await clientOf(yardUnit({ stored: 0 }))
      .live({ kinds: ["stream"] })
      .take(1);
    expect((message as StreamMessage).stream.id).toBe("cam-c");
  });

  it("a log that forgot", async () => {
    const fake = yardUnit({ stored: 40 });
    fake.forget(20);
    const [gap] = await everything(clientOf(fake).live({ lastId: 5, kinds: ["visit", "event"] }));
    expect(gap).toBeInstanceOf(GapMessage);
    expect((gap as GapMessage).missed).toBe(15);
    expect(gap!.describe()).toBe("15 messages missed");
  });

  it("without resuming it ends", async () => {
    const fake = yardUnit({ stored: 40 });
    fake.byeAfter(3);
    const unit = clientOf(fake);
    expect(await all(unit.live({ resume: false }))).toHaveLength(2);
    fake.breakAfter(1);
    expect((await errorOf(() => unit.live({ resume: false }).take(1))).code).toBe("transport");
    fake.fail("live", { status: 403, code: "forbidden" });
    expect((await errorOf(() => unit.live().take(1))).code).toBe("forbidden");
    expect(fake.time.slept).toEqual([]);
  });

  it("giving up", async () => {
    const breaking = new FakeUnit();
    breaking.breakAfter(1, { times: 9 });
    const broken = await errorOf(() =>
      clientOf(breaking, { log: () => undefined })
        .live({ maxReconnects: 2 })
        .take(1),
    );
    expect(broken.code).toBe("stream_closed");
    expect(broken.message).toBe("gave up after 2 reconnects: transport: live: TypeError: terminated");
    expect((broken.cause as Error).message).toBe("live: TypeError: terminated");
    const ending = new FakeUnit();
    ending.byeAfter(1, { times: 9 });
    const ended = await errorOf(() => clientOf(ending).live({ maxReconnects: 0 }).take(1));
    expect(ended.message).toBe("gave up after 0 reconnects: the unit ends every connection at once");
    expect(ended.cause).toBeUndefined();
  });
});

describe("leaving a stream", () => {
  it("closes its connection", async () => {
    const fake = yardUnit({ stored: 40 });
    const unit = clientOf(fake);
    for await (const _ of unit.live()) {
      expect(fake.openStreams).toBe(1);
      break;
    }
    expect(fake.openStreams).toBe(0);
    expect(await unit.live().take(3)).toHaveLength(3);
    expect(fake.openStreams).toBe(0);
    const stream = unit.live();
    await stream.next();
    await stream.close();
    expect(fake.openStreams).toBe(0);
    expect(await stream.take(1)).toEqual([]);
    expect(await stream.next()).toEqual({ done: true, value: undefined });
  });

  it("aborting ends it with the reason", async () => {
    const fake = yardUnit({ stored: 40 });
    const unit = clientOf(fake);
    const controller = new AbortController();
    const reason = new Error("enough");
    const seen: Message[] = [];
    const reading = errorOfAny(async () => {
      for await (const message of unit.live({ signal: controller.signal })) {
        seen.push(message);
        controller.abort(reason);
      }
    });
    expect(await reading).toBe(reason);
    expect([seen.length, fake.openStreams, fake.time.slept]).toEqual([1, 0, []]);
    const late = unit.api.getRoot({ signal: controller.signal });
    expect(await errorOfAny(() => late)).toBe(reason);
    expect(await errorOfAny(() => unit.live({ signal: controller.signal }).next())).toBe(reason);
    expect(fake.requests.filter((r) => r.operation === "getRoot")).toEqual([]);
  });
});

async function errorOfAny(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (e) {
    return e;
  }
  throw new Error("nothing was thrown");
}

describe("follow", () => {
  it("every visit once, whatever breaks", async () => {
    const fake = yardUnit({ stored: 40 });
    fake.breakAfter(5, { times: 3 });
    const unit = clientOf(fake, { log: () => undefined });
    const reports = await everything(unit.follow({ since: "2026-10-27" }));
    expect(reports).toHaveLength(17);
    expect(new Set(reports.map((r) => r.id)).size).toBe(17);
    expect((await errorOf(() => unit.follow({ kind: "boat" as "all" }))).field).toBe("kind");
    const one = clientOf(yardUnit({ stored: 10 })).follow({ place: "weighbridge", stream: "cam-c", kind: "vehicle" });
    const ids = (await everything(one)).map((r) => r.id);
    expect(ids).toEqual(["weighbridge-V000018", "weighbridge-V000022", "weighbridge-V000021"]);
  });

  it("when the unit ends the first connection", async () => {
    const fake = new FakeUnit();
    fake.byeAfter(0);
    fake.closeVisit(makeVisit());
    const reports = await everything(clientOf(fake).follow({ since: "-1h" }));
    expect(reports.map((r) => r.id)).toEqual(["weighbridge-V000001"]);
  });

  it("when the first connection says nothing", async () => {
    const fake = new FakeUnit();
    fake.closeVisit(makeVisit());
    fake.reply("live", new Response("", { headers: { "Content-Type": "text/event-stream" } }));
    const reports = await everything(clientOf(fake).follow({ since: "-1h", kind: "all" }));
    expect(reports.map((r) => r.id)).toEqual(["weighbridge-V000001"]);
  });

  it("a client that is closed while the first connection is read", async () => {
    const fake = new FakeUnit();
    const unit = clientOf(fake);
    const body = new ReadableStream<Uint8Array>({ pull: () => unit.close() }, { highWaterMark: 0 });
    fake.reply("live", new Response(body));
    const error = await errorOf(() => unit.follow({ since: "-1h" }).next());
    expect([error.code, error.message]).toEqual(["stream_closed", "the client is closed"]);
  });
});

it("watch", async () => {
  const seen = await everything(clientOf(yardUnit({ stored: 60 })).watch("weighbridge", { kind: "person" }));
  expect(seen).toHaveLength(6);
  expect(seen.every((n) => n.vehicles === 0)).toBe(true);
  const [now] = await clientOf(yardUnit()).watch("weighbridge", { stream: "cam-c" }).take(1);
  expect(now!.objects.every((o) => o.cameras.includes("cam-c"))).toBe(true);
});

describe("waitFor", () => {
  it("a kind of event, a kind of message, and a function", async () => {
    const fake = new FakeUnit();
    fake.onIdle = () => fake.publish("event", makeEvent("stopped", { zone: "scale" }));
    const unit = clientOf(fake);
    const stopped = await unit.waitFor("stopped");
    expect(stopped.describe()).toBe("2026-12-03 05:32:00Z weighbridge-V000001 stopped on Scale");
    fake.onIdle = () => fake.closeVisit(makeVisit());
    expect(await unit.waitFor("visit", { place: "weighbridge" })).toBeInstanceOf(VisitMessage);
    const isSemi = (m: Message): boolean => m instanceof VisitMessage && m.visit.type === "semi_trailer";
    const options = { kinds: ["visit"], since: "2026-12-03", stream: "cam-a", timeoutMs: 5000 };
    expect(await unit.waitFor(isSemi, options)).toBeInstanceOf(VisitMessage);
    fake.onIdle = () => fake.publish("event", makeEvent("left"));
    expect(await unit.waitFor("left", { kinds: [] })).toBeInstanceOf(EventMessage);
    expect(fake.openStreams).toBe(0);
    const asked = fake.requests.filter((r) => r.operation === "live").map((r) => r.params.kinds);
    expect(asked).toEqual(["event", "visit", "visit", "event"]);
  });

  it("among messages of other kinds", async () => {
    const fake = new FakeUnit();
    fake.onIdle = () => {
      fake.closeVisit(makeVisit());
      fake.publish("event", makeEvent("stopped"));
    };
    for (const what of ["stopped", "event"]) {
      expect((await clientOf(fake).waitFor(what, { kinds: ["visit", "event"] })).kind).toBe("event");
    }
    const asked = fake.requests.filter((r) => r.operation === "live").map((r) => r.params.kinds);
    expect(asked).toEqual(["visit,event", "visit,event"]);
  });

  it("only what it waits for", async () => {
    const fake = new FakeUnit();
    let n = 0;
    fake.onIdle = () => fake.publish("event", makeEvent(n++ < 3 ? "moving" : "stopped", { id: `e${n}` }));
    expect((await clientOf(fake).waitFor("stopped")) as EventMessage).toHaveProperty("event.id", "e4");
  });

  for (const [what, words] of [
    ["stopped", "a 'stopped' event"],
    ["now", "a now message"],
    [(): boolean => false, "a message that fits"],
  ] as const) {
    it(`in vain, ${words}`, async () => {
      const fake = new FakeUnit();
      fake.onIdle = () => fake.publish("event", makeEvent("moving"));
      const error = await errorOf(() => clientOf(fake).waitFor(what, { timeoutMs: 50 }));
      expect([error.code, error.message]).toEqual(["timeout", `waited 0.05 s for ${words}`]);
      expect(fake.openStreams).toBe(0);
    });
  }

  it("until the signal is aborted", async () => {
    const fake = new FakeUnit();
    const controller = new AbortController();
    fake.onIdle = () => {
      controller.abort("enough");
      fake.publish("event", makeEvent("moving"));
    };
    const { signal } = controller;
    expect(await errorOfAny(() => clientOf(fake).waitFor("stopped", { signal, timeoutMs: 60_000 }))).toBe("enough");
  });
});

describe("history", () => {
  it("visits, events, paths and exports", async () => {
    const unit = clientOf(yardUnit());
    const some = await all(
      unit.visits({
        place: "weighbridge",
        stream: "cam-a",
        kind: "all",
        state: "closed",
        complete: true,
        since: "2026-12-03",
        until: "2026-12-03",
        order: "desc",
        limit: 3,
      }),
    );
    expect(some.map((v) => v.id)).toEqual(["weighbridge-V000020", "weighbridge-V000018", "weighbridge-P000003"]);
    expect(await all(unit.visits({ type: "semi_trailer", load: "loaded", minS: 0 }))).toHaveLength(3);
    const onScale = await all(unit.visits({ zone: "scale" }));
    expect(onScale.length).toBeGreaterThan(0);
    expect(onScale.every((v) => v.zones.some((z) => z.zone === "scale"))).toBe(true);
    const stops = await all(unit.events({ visit: VISIT, kind: "stopped", place: "weighbridge" }));
    expect(stops.map((e) => e.describe())).toEqual(["2026-12-03 05:31:40Z weighbridge-V000017 stopped on Scale"]);
    const last = { stream: "cam-b", since: "-3d", until: "now", order: "desc", limit: 1 };
    expect(await all(unit.events(last))).toHaveLength(1);
    expect((await unit.path(VISIT, { step: 2.5 })).units).toBe("m");
    const lines = await all(unit.export({ place: "weighbridge", since: "-1h", until: "now", kinds: ["event"] }));
    expect((JSON.parse(lines[0]!) as { kinds: string[] }).kinds).toEqual(["event"]);
    expect(lines.length).toBeGreaterThan(2);
    for (const work of [
      () => unit.visits({ limit: 0 }),
      () => unit.events({ limit: 0.5 }),
      () => unit.streams.history("cam-a", { limit: NaN }),
    ]) {
      expect((await errorOf(work)).field).toBe("limit");
    }
  });

  it("no more than asked for, even when the unit sends more", async () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => makeVisit(id));
    const asked: string[] = [];
    const fetch: FetchLike = async (input) => {
      const query = new URL(String(input)).searchParams;
      asked.push(`${query.get("limit")} ${query.get("cursor")}`);
      return Response.json({ items, next: `after ${asked.length}` });
    };
    const unit = new OutdoorsClient("http://x", { fetch });
    const ids = async (limit: number): Promise<string> => (await all(unit.visits({ limit }))).map((v) => v.id).join("");
    expect([await ids(2), await ids(5), await ids(7)]).toEqual(["ab", "abcde", "abcdeab"]);
    expect(asked).toEqual(["2 null", "5 null", "7 null", "2 after 3"]);
  });

  it("an export without a last line end", async () => {
    const fake = new FakeUnit();
    fake.reply("exportLog", new Response(new TextEncoder().encode("a\nb")));
    expect(await all(clientOf(fake).export())).toEqual(["a", "b"]);
  });
});

describe("frames", () => {
  it("stored and live ones, none missing and none twice", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 8 });
    fake.breakAfter(4, { operation: "streamFrames" });
    const unit = clientOf(fake, { log: () => undefined });
    const streams = await unit.streams.list({ place: "north-gate", kind: "recording" });
    expect(streams.map((s) => s.id)).toEqual(["gate-b"]);
    const seen = await everything(unit.streams.frames("cam-a", { since: "2026-12-03T06:57:00Z" }));
    expect(seen.map((f) => f.g)).toEqual(Array.from({ length: 25 }, (_, i) => 26341 + i));
    const some = { since: "2026-12-03", until: "now", every: 1, limit: 3 };
    const stored = await all(unit.streams.history("cam-a", some));
    expect(stored.map((f) => f.g)).toEqual([26341, 26346, 26351]);
    const packets = await everything(unit.streams.packets("cam-a", { since: "2026-12-03T06:57:04Z" }));
    expect(packets.map((p) => p.g)).toEqual([26361, 26362, 26363, 26364, 26365]);
    expect((await unit.streams.picture("cam-a", { at: "now" })).source).toBe("cam-a");
  });

  it("those that are none", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    fake.inject("event: frame\ndata: x\n\nevent: odd\ndata: {}\n\n", { operation: "streamFrames" });
    fake.byeAfter(3, { operation: "streamFrames" });
    const notes: string[] = [];
    const unit = clientOf(fake, { log: (_, message) => void notes.push(message) });
    expect((await all(unit.api.streamFrames("cam-a"))).map((f) => f.g)).toEqual([26361, 26362]);
    expect(notes).toEqual([expect.stringMatching(/^a frame was skipped: SyntaxError: /)]);
    expect(await everything(unit.streams.packets("cam-a"))).toHaveLength(3);
  });

  it("without resuming they end", async () => {
    const fake = yardUnit({ frames: { "cam-a": frames() }, storedFrames: 20 });
    fake.byeAfter(2, { operation: "streamFrames" });
    const seen = await all(clientOf(fake).streams.frames("cam-a", { resume: false }));
    expect(seen.map((f) => f.g)).toEqual([26361]);
  });

  it("without packets", async () => {
    const plain = frames().map(({ raw: _, ...frame }) => frame);
    const unit = clientOf(yardUnit({ frames: { "cam-a": plain } }));
    expect(await everything(unit.streams.packets("cam-a", { since: "2026-12-03T06:57:00Z" }))).toEqual([]);
  });
});

it("code that makes its own client", async () => {
  const fake = yardUnit();
  fake.fail("getRoot");
  await useFake(fake, async () => {
    const unit = new OutdoorsClient();
    expect(unit.url).toBe("http://outdoors-orin.local:8130");
    expect((await unit.api.getRoot()).unitId).toBe("yard-unit");
  });
  expect(fake.time.slept).toHaveLength(1);
});

describe("what a reader of the log has seen", () => {
  it("a unit that does not number its log", () => {
    const cursor = new Cursor();
    cursor.hello(readMessage("hello", { boot: "b" }) as HelloMessage, false);
    expect(cursor.lastId).toBeNull();
    const { rev: _, ...visit } = makeVisit();
    const message = readMessage("visit", { visit });
    expect([cursor.isNew(message), cursor.isNew(message)]).toEqual([true, true]);
  });

  it("where it goes on", () => {
    const hello = (id: number): HelloMessage => readMessage("hello", { id }) as HelloMessage;
    const replaying = new Cursor();
    replaying.hello(hello(7), true);
    expect(replaying.lastId).toBeNull();
    const cursor = new Cursor();
    cursor.hello(hello(7), false);
    expect(cursor.lastId).toBe(7);
    cursor.hello(hello(9), false);
    expect(cursor.lastId).toBe(7);
    const visit = (id: number, rev: number): Message =>
      readMessage("visit", { visit: makeVisit("v", { rev }) }, { id });
    expect([7, 8, 8].map((id) => cursor.isNew(visit(id, 5)))).toEqual([false, true, false]);
    expect([cursor.isNew(visit(9, 5)), cursor.isNew(visit(10, 6))]).toEqual([false, true]);
    cursor.hello(hello(3), true); // another log
    expect(cursor.lastId).toBe(3);
    expect(cursor.isNew(visit(4, 1))).toBe(true);
  });

  it("only so many are remembered, those met last", () => {
    const known = new Remembered<number>(2);
    for (const [id, n] of Object.entries({ a: 1, b: 2 })) known.set(id, n);
    known.set("a", 3);
    known.set("c", 4);
    expect(["a", "b", "c"].map((id) => known.get(id))).toEqual([3, undefined, 4]);
    known.clear();
    expect(known.get("a")).toBeUndefined();
    const usual = new Remembered<number>();
    for (let n = 0; n <= 100_000; n++) usual.set(String(n), n);
    expect([usual.get("0"), usual.get("1")]).toEqual([undefined, 1]);
  });

  it("those met last are the ones remembered, whatever comes in which order", () => {
    let seed = 1;
    const below = (n: number): number => (seed = (seed * 48271) % 0x7fffffff) % n;
    for (let most = 0; most < 12; most++) {
      const known = new Remembered<number>(most);
      let last: [string, number][] = [];
      for (let n = 0; n < 1500; n++) {
        const id = `v${below(1 + below(30))}`;
        if (below(400) === 0) {
          known.clear();
          last = [];
        }
        known.set(id, n);
        last = [...last.filter(([other]) => other !== id), [id, n]];
        last = last.slice(Math.max(0, last.length - most));
        const ids = Array.from({ length: 30 }, (_, k) => `v${k}`).filter((other) => known.get(other) !== undefined);
        expect(Object.fromEntries(ids.map((other) => [other, known.get(other)]))).toEqual(Object.fromEntries(last));
      }
    }
  });

  it("is as quick when very many have come", () => {
    const known = new Remembered<true>();
    const begin = performance.now();
    for (let n = 0; n < 600_000; n++) known.set(`weighbridge-V${n}`, true);
    expect(performance.now() - begin).toBeLessThan(5000);
    expect([499_999, 500_000, 599_999].map((n) => known.get(`weighbridge-V${n}`))).toEqual([undefined, true, true]);
  });
});

it("a stream can be gone through once", async () => {
  const stream: AsyncStream<string> = clientOf(yardUnit()).export();
  expect((await all(stream)).length).toBeGreaterThan(1);
  expect(await all(stream)).toEqual([]);
});
