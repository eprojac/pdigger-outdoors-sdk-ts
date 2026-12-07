/** The flows that write recordings (SDK-DESIGN.md, 7.5). */
import { AlignmentMessage, EventMessage, NowMessage, StreamMessage, VisitMessage, type Message } from "../messages.js";
import type { Event, Visit } from "../models.js";
import { SCHEMA, lineMessage, shown } from "../recording.js";
import { iso, parseTime } from "../times.js";
import { LineCutter, decodeText, notBlank } from "./bytes.js";
import * as calls from "./calls.js";
import { pages } from "./events.js";
import { compareVersions, lastSeen, versionOf, type Version } from "./history.js";
import { isObject, parseJson, type JsonObject, type JsonValue } from "./json.js";
import type { Wire } from "./link.js";
import { NO_VERSION } from "./live.js";
import { decodeError } from "./reader.js";

/** The longest line of an export, in bytes. */
const LONGEST_LINE = 64 * 2 ** 20;

/** The lines of an export, read as a file's (7.2): no blank line, nor blanks and byte order marks at their ends. */
export async function* exportLines(wire: Wire, question: calls.Question): AsyncGenerator<string, void, undefined> {
  await wire.open(question);
  try {
    const tooLong = (): Error => decodeError(`exportLog: a line is longer than ${LONGEST_LINE} bytes`);
    const cutter = new LineCutter({ most: LONGEST_LINE, error: tooLong });
    for (let piece = await wire.receive(); piece.length > 0; piece = await wire.receive()) {
      for (const line of cutter.feed(piece)) yield* notBlank([decodeText(line)]);
    }
    yield* notBlank([decodeText(cutter.end())]);
  } finally {
    wire.disconnect(); // also when it ends early: a refused line, an error, a cancellation
  }
}

/** What is saved. */
export interface SaveAsk {
  readonly place: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly kinds: readonly string[];
}

/**
 * The lines of a recording, as objects: the unit's export, its header with the places and streams added; then the visits
 * and events of that time as the unit has them now, where the export lacks them (days imported from earlier analysis are
 * not in the unit's log) or has only an older version (a visit that went on after that time).
 */
export async function* save(wire: Wire, ask: SaveAsk): AsyncGenerator<JsonObject, void, undefined> {
  const { place, from, to, kinds } = ask;
  const logged = new Map<string, Version>();
  const events = new Set<string>();
  let first = true;
  let bounds = { from, to }; // the times as the unit worked them out, once its header came
  for await (const text of exportLines(wire, calls.exportLog({ place, from, to, kinds }))) {
    const line = readObject(text);
    if (first) {
      first = false;
      const isHeader = Object.hasOwn(line, "schema");
      if (isHeader && line.schema !== SCHEMA) {
        throw decodeError(`exportLog: not an ${SCHEMA} recording (its schema is ${shown(line.schema)})`);
      }
      if (isHeader) bounds = { from: told(line.from) ?? from, to: told(line.to) ?? to };
      yield { ...(isHeader ? line : { schema: SCHEMA }), ...(await whatThereIs(wire, place)) };
      if (isHeader) continue;
    }
    const message = lineMessage(line);
    if (message instanceof VisitMessage) {
      const [version, before] = [versionOf(message.visit), logged.get(message.visit.id)];
      const newer = before === undefined || compareVersions(version, before) > 0;
      logged.set(message.visit.id, newer ? version : before);
    } else if (message instanceof EventMessage) events.add(eventKey(message.event));
    yield line;
  }
  if (first) yield { schema: SCHEMA, ...(await whatThereIs(wire, place)) }; // not one line came
  if (kinds.includes("visit")) yield* visitsNow(wire, { ...ask, ...bounds }, logged);
  if (kinds.includes("event")) {
    for await (const e of pages(wire, calls.listEvents({ place, ...bounds, order: "asc" }))) {
      if (!events.has(eventKey(e))) yield lineOf("event", iso(e.time), e.raw);
    }
  }
}

/** A time the export's header tells, when it is one. */
function told(value: JsonValue | undefined): string | null {
  return typeof value === "string" && parseTime(value) !== null ? value : null;
}

/** The visits as the unit has them now, where they are other versions than the logged ones. */
async function* visitsNow(
  wire: Wire,
  { place, from, to }: SaveAsk,
  logged: ReadonlyMap<string, Version>,
): AsyncGenerator<JsonObject, void, undefined> {
  const listed = new Set<string>();

  function* asItIsNow(v: Visit): Generator<JsonObject, void, undefined> {
    const before = logged.get(v.id);
    if (compareVersions(versionOf(v), before ?? NO_VERSION) <= 0) return;
    const change = v.state !== "open" ? v.state : before === undefined ? "opened" : "updated";
    yield lineOf("visit", iso(lastSeen(v)), { change, visit: v.raw });
  }

  for (const state of [null, "merged"]) {
    for await (const v of pages(wire, calls.listVisits({ place, state, from, to, order: "asc" }))) {
      listed.add(v.id);
      yield* asItIsNow(v);
    }
  }
  for (const [id, [, rank]] of logged) {
    if (rank !== 0 || listed.has(id)) continue;
    // open in the log, and now it turns out that it ended before that time
    const visit = await visitOrNone(wire, id);
    if (visit !== null) yield* asItIsNow(visit);
  }
}

async function visitOrNone(wire: Wire, id: string): Promise<Visit | null> {
  try {
    return await wire.ask(calls.getVisit(id));
  } catch (e) {
    const error = wire.caught(e);
    if (error.code !== "not_found") throw error;
    return null;
  }
}

/** The header of a recording that the SDK makes itself. */
export async function recordHeader(
  wire: Wire,
  place: string | null,
  kinds: readonly string[],
  made: string,
): Promise<JsonObject> {
  const root = await wire.ask(calls.getRoot());
  return {
    schema: SCHEMA,
    unit: { id: root.unitId, name: root.unitName },
    boot: root.boot,
    time: root.time === null ? null : iso(root.time),
    place,
    from: null,
    to: null,
    kinds: [...kinds],
    ...(await whatThereIs(wire, place)),
    recorded_from: made,
  };
}

/** A live message as a line of a recording: the live stream does not say when it was logged, so with the time it tells of. */
export function recordLine(message: Message): JsonObject {
  const time = messageTime(message);
  return { ...message.toDict(), time: time === null ? null : iso(time) };
}

function messageTime(message: Message): Date | null {
  if (message instanceof VisitMessage) return new Date(lastSeen(message.visit));
  if (message instanceof EventMessage) return message.event.time;
  if (message instanceof AlignmentMessage) return message.alignment.updated;
  if (message instanceof StreamMessage) return message.stream.stateSince;
  return message instanceof NowMessage ? message.now.time : null;
}

/** The places, streams and alignments that a recording's header keeps. */
async function whatThereIs(wire: Wire, place: string | null): Promise<JsonObject> {
  const places = (await wire.ask(calls.listPlaces())).filter((p) => place === null || p.id === place);
  const streams = (await wire.ask(calls.listStreams())).filter((s) => place === null || s.place === place);
  const alignments: JsonObject[] = [];
  for (const { id } of places) {
    try {
      alignments.push((await wire.ask(calls.getAlignment(id))).raw);
    } catch (e) {
      wire.log("debug", `no alignment of ${id}: ${wire.caught(e).toString()}`);
    }
  }
  return { places: places.map((p) => p.raw), streams: streams.map((s) => s.raw), alignments };
}

/** The JSON object of a line. */
function readObject(text: string): JsonObject {
  let value: JsonValue;
  try {
    value = parseJson(text);
  } catch (e) {
    throw decodeError(`exportLog: a line is not JSON (${String(e)})`, e);
  }
  if (!isObject(value)) throw decodeError("exportLog: a line is not a JSON object");
  return value;
}

function lineOf(kind: string, time: string, data: JsonObject): JsonObject {
  return { id: null, time, kind, data };
}

/** What tells an event from the others: its id, when it has one, else its time, kind, place, stream and visit. */
function eventKey(e: Event): string {
  return e.id ? `id:${e.id}` : `no id:${JSON.stringify([iso(e.time), e.kind, e.place, e.stream, e.visit])}`;
}
