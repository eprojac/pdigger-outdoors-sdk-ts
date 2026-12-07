// What the SDK reads in a reply of the unit, as plain data (SDK-DESIGN.md, 9.2).
import {
  Frame,
  Health,
  OutdoorsError,
  Page,
  Path,
  Picture,
  type Described,
  type Metrics,
  type Model,
} from "pdigger-outdoors-sdk";
import * as calls from "../../src/internal/calls.js";
import { readEvent, readFrame } from "../../src/internal/events.js";
import { NO_NAMES } from "../../src/text.js";
import type { Wire } from "../../src/internal/link.js";
import { SseParser } from "../../src/internal/sse.js";

const CALLS: Record<string, (parts: string[]) => calls.Call<unknown>> = {
  getRoot: () => calls.getRoot(),
  getOpenApi: () => calls.getOpenApi(),
  getHealth: () => calls.getHealth(),
  getMetrics: () => calls.getMetrics(),
  listStreams: () => calls.listStreams(),
  getStream: ([, id = ""]) => calls.getStream(id),
  listStreamFrames: ([, id = ""]) => calls.listStreamFrames(id),
  getFrame: ([, id = "", , g = ""]) => calls.getFrame(id, g === "latest" ? g : Number(g)),
  getStreamPicture: ([, id = ""]) => calls.getStreamPicture(id),
  listPlaces: () => calls.listPlaces(),
  getPlace: ([, id = ""]) => calls.getPlace(id),
  getNow: ([, id = ""]) => calls.getNow(id),
  getAlignment: ([, id = ""]) => calls.getAlignment(id),
  listVisits: () => calls.listVisits(),
  getVisit: ([, id = ""]) => calls.getVisit(id),
  getVisitPath: ([, id = ""]) => calls.getVisitPath(id),
  getVisitPicture: ([, id = ""]) => calls.getVisitPicture(id),
  listEvents: () => calls.listEvents(),
  getCounts: () => calls.getCounts(),
};

/** A wire that nothing is sent on. */
export const SILENT = { log: () => undefined } as unknown as Wire;

/** What the SDK reads in a reply. */
export function read(operation: string, path: string, reply: calls.Reply): unknown {
  const { status, headers, content } = reply;
  try {
    if (status >= 400) throw OutdoorsError.fromReply(status, content, headers);
    if (operation === "exportLog") return { lines: new TextDecoder().decode(content).trimEnd().split("\n") };
    if (operation === "live" || operation === "streamFrames") return events(operation, content);
    const call = CALLS[operation] as (typeof CALLS)[string];
    return plain(call(path.split("/").slice(1)).read(reply));
  } catch (e) {
    if (!(e instanceof OutdoorsError)) throw e;
    const { code, field, retryMs, isRetryable } = e;
    return { error: { code, status: e.status, field, retry_ms: retryMs, retryable: isRetryable } };
  }
}

function events(operation: string, body: Uint8Array): unknown {
  const parser = new SseParser();
  const said = parser.feed(body).map((event) => {
    if (operation === "live") {
      const message = readEvent(SILENT, event, NO_NAMES);
      return message && { id: message.id, describe: message.describe() };
    }
    const frame = readFrame(SILENT, event);
    return frame === null ? event.event : plain(frame);
  });
  return { events: said, comments: parser.comments };
}

function isoOf(t: Date | null): string | null {
  return t && t.toISOString();
}

function plain(value: unknown): unknown {
  if (value instanceof Health) return { status: value.status, boot: value.boot, uptime_s: value.uptimeS };
  if (value instanceof Path) {
    const points = value.points.map((p) => [isoOf(p.time), p.x, p.y, p.cameras, p.mode]);
    return { visit: value.visit, units: value.units, points };
  }
  if (value instanceof Frame) {
    const { g, run, time, objects, packet } = value;
    return { frame: g, run, time: isoOf(time), objects: objects.map((o) => o.id), packet: packet !== null };
  }
  if (value instanceof Page) {
    const { items, next, start, end } = value;
    return { items: items.map(plain), next, from: isoOf(start), to: isoOf(end) };
  }
  if (value instanceof Picture) return { describe: value.describe(), to_dict: value.toDict() };
  if (Array.isArray(value)) return { items: value.map(plain) };
  if (Object.getPrototypeOf(value) !== Object.prototype) return { describe: (value as Model & Described).describe() };
  const { items, paths } = value as Metrics & { paths: object };
  if (paths !== undefined) return { operations: Object.keys(paths).length };
  return { metrics: items.map((m) => [m.name, m.labels, Number.isFinite(m.value) ? m.value : null]) };
}
