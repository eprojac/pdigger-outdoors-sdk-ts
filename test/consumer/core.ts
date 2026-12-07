/**
 * A program that uses the built package (dist/, imported by its name), type-checked as its author would do it, with
 * `skipLibCheck` off (`npm run typecheck:consumer`, after `npm run build`). The configs here are a browser project (no
 * Node types), a Node project (no DOM) and one for the newest JavaScript.
 */
import {
  EventMessage,
  ErrorCode,
  OutdoorsClient,
  Replay,
  VisitMessage,
  Yard,
  isOutdoorsError,
  type ClientOptions,
  type Frame,
  type Message,
  type Now,
  type VisitReport,
  type Visits,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";

const options: ClientOptions = {
  token: "t",
  timeoutMs: 5000,
  streamTimeoutMs: 20_000,
  retries: 1,
  headers: { a: "b" },
};

export async function trucks(url: string): Promise<string[]> {
  const yard = new Yard(url, { ...options, log: (level, message) => console.log(level, message) });
  const visits: Visits = await yard.visits("weighbridge", { last: "2h", type: "semi_trailer", minS: 10, limit: 5 });
  const lines = visits.map(
    (report: VisitReport) => `${report.id} ${report.start.toISOString()} ${report.loadCame ?? "?"}`,
  );
  const { arrived } = (await yard.counts({ day: new Date() })).total ?? { arrived: 0 };
  const summary: string = visits.summary().describe();
  yard.close();
  return [...lines, String(arrived), summary, JSON.stringify(visits)];
}

export async function firstStop(url: string, signal: AbortSignal): Promise<Message | null> {
  const unit = new OutdoorsClient(url);
  try {
    return await unit.waitFor("stopped", { place: "weighbridge", timeoutMs: 60_000, signal });
  } catch (error) {
    if (isOutdoorsError(error, ErrorCode.Timeout) || isOutdoorsError(error, "stream_closed")) return null;
    throw error;
  } finally {
    unit.close();
  }
}

export async function messages(unit: OutdoorsClient): Promise<string[]> {
  const out: string[] = [];
  for await (const message of unit.live({ kinds: ["visit", "event"], since: "-1h", resume: false })) {
    if (message instanceof VisitMessage) out.push(message.visit.id);
    else if (message instanceof EventMessage) out.push(message.event.kind);
  }
  const frames: Frame[] = await unit.streams.frames("cam-a", { every: 1 }).take(3);
  return [...out, ...frames.flatMap((frame) => frame.objects.map((o) => `${o.id} ${o.box?.[0] ?? 0}`))];
}

export async function recording(bytes: Uint8Array): Promise<string> {
  const replay = await Replay.open(bytes);
  const now: Now = await replay.now("weighbridge");
  return `${replay.describe()} ${now.describe()} ${(await replay.summary()).describe()}`;
}

export async function fake(): Promise<string> {
  const unit = new FakeUnit();
  unit.closeVisit(makeVisit("weighbridge-V000001", { type: "car", stops: [] }));
  unit.fail("listVisits", { status: 503, code: "not_ready", retryMs: 500 });
  const yard = new Yard("http://fake", { fetch: unit.fetch, sleep: unit.time.sleep });
  return (await yard.visits()).describe();
}
