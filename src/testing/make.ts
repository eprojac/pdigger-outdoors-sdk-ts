/** Visits and events as the unit sends them, for tests. */
import { copyJson, type JsonObject, type JsonValue } from "../internal/json.js";
import { DOUBT_TEXT, NOTES, NOUNS } from "../text.js";
import { iso, parseTime } from "../times.js";

/** What matters of a made visit; any other field of a visit may be given too. */
export interface MakeVisit {
  place?: string;
  kind?: string;
  type?: string | null;
  state?: string;
  start?: string;
  /** Null: it is still open. */
  end?: string | null;
  cameras?: readonly string[];
  doubts?: readonly string[];
  rev?: number;
  [field: string]: unknown;
}

/**
 * A visit as the unit sends it: say what matters to your test, the rest is filled in (a vehicle is a semi-trailer, a person
 * has the type `human`).
 */
export function makeVisit(id = "weighbridge-V000001", fields: MakeVisit = {}): JsonObject {
  const {
    place = "weighbridge",
    kind = "vehicle",
    type = kind === "person" ? "human" : "semi_trailer",
    start = "2026-12-03T05:31:20.000Z",
    end = "2026-12-03T05:34:02.000Z",
    state = end === null ? "open" : "closed",
    cameras = ["cam-a"],
    doubts: given = [],
    rev = 1,
    ...more
  } = fields;
  const doubts = state === "open" ? [...given, "still_here"] : given;
  const [first, last] = [parseTime(start), parseTime(end ?? start)];
  const stay = typeof more.duration_s === "number" ? Math.round(1000 * more.duration_s) : 0;
  const seen = end ?? (first === null ? start : iso(first + stay));
  const sighting = (time: string | null, edge: string, stream: string | undefined): JsonObject => {
    return { time, seen: true, edge, stream: stream ?? null, load: null };
  };
  return {
    id,
    place,
    kind,
    state,
    merged_into: null,
    start,
    end,
    duration_s: first === null || last === null ? null : (last - first) / 1000,
    type,
    label: capitalized(NOUNS.get(type ?? "")?.[0] ?? "vehicle"),
    type_sure: type === null ? null : 0.95,
    description: null,
    colors: { cab: null, body: null },
    trailers: null,
    arrived: sighting(start, "left", cameras[0]),
    left: end === null ? null : sighting(end, "right", cameras.at(-1)),
    load: null,
    load_change: null,
    cargo: null,
    stops: [],
    zones: [],
    gates: [],
    cameras: cameras.map((stream) => ({ stream, start, end: seen, tracks: ["v1"], share: 1 })),
    path_m: null,
    top_speed_mps: null,
    complete: state === "closed" && doubts.every((d) => NOTES.has(d)),
    doubts: doubts.map((code) => ({ code, text: DOUBT_TEXT.get(code) ?? code })),
    person: null,
    source: "unit",
    model: null,
    picture: false,
    rev,
    ...copied(more),
  };
}

/** What matters of a made event; any other field of an event may be given too. */
export interface MakeEvent {
  time?: string;
  id?: string;
  place?: string;
  visit?: string | null;
  [field: string]: unknown;
}

/** An event as the unit sends it. */
export function makeEvent(kind = "stopped", fields: MakeEvent = {}): JsonObject {
  const {
    time = "2026-12-03T05:32:00.000Z",
    place = "weighbridge",
    visit = "weighbridge-V000001",
    id,
    ...more
  } = fields;
  return {
    id: id ?? `${visit ?? place}-${kind}-${time}`,
    time,
    place,
    visit,
    object: visit,
    kind,
    zone: null,
    gate: null,
    stream: null,
    text: kind.replaceAll("_", " "),
    data: {},
    ...copied(more),
  };
}

/** Other fields that were given, as JSON says them. */
function copied(more: Record<string, unknown>): JsonObject {
  return copyJson(more as Record<string, JsonValue>);
}

function capitalized(word: string): string {
  return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
}
