// The package as a whole: its files, its names, and the contract they follow.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as sdk from "pdigger-outdoors-sdk";
import {
  Api,
  ErrorCode,
  OutdoorsClient,
  Replay,
  Streams,
  VERSION,
  Visit,
  VisitReport,
  Yard,
  type ClientOptions,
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
  type PlaceOptions,
  type RecordOptions,
  type SaveOptions,
  type StreamFramesParams,
  type VisitsOptions,
  type WaitForOptions,
  type WatchOptions,
} from "pdigger-outdoors-sdk";
import * as testing from "pdigger-outdoors-sdk/testing";
import * as viz from "pdigger-outdoors-sdk/viz";
import { DEFAULT_URL, ENV_URL } from "../src/internal/settings.js";
import * as messages from "../src/messages.js";
import * as models from "../src/models.js";
import * as words from "../src/text.js";
import { USER_AGENT } from "../src/version.js";
import { ROOT, load } from "./helpers/support.js";

const SPEC = readFileSync(join(ROOT, "spec", "SDK-DESIGN.md"), "utf8");
const FLAT = SPEC.replace(/\s+/g, " ");
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

/** A part of the contract. */
function section(from: string, to: string): string {
  return SPEC.slice(SPEC.indexOf(from), SPEC.indexOf(to));
}

/** A name as TypeScript writes it. */
function camel(name: string): string {
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/** The calls in the first column of a part's table, with what they take. */
function callsIn(part: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of part.matchAll(/^\| ((?:`[\w.]+\([^`]*\)`(?:, | or )?)+)/gm)) {
    for (const [, name, args] of row[1]!.matchAll(/`([\w.]+)\(([^`]*)\)`/g)) {
      const names = args!.split(",").map((arg) => camel(arg.trim().split("=")[0]!));
      out.set(camel(name!), [...(out.get(camel(name!)) ?? []), ...names.filter(Boolean)]);
    }
  }
  return out;
}

/** The methods of a class, and what it makes instances with. */
function methodsOf(made: { prototype: object }): string[] {
  const names = Object.entries(Object.getOwnPropertyDescriptors(made.prototype));
  return names
    .filter(([name, { value }]) => name !== "constructor" && typeof value === "function")
    .map(([name]) => name);
}

/** The keys of a type; TypeScript sees to it that these are all of them. */
function keys<T>(all: Record<keyof T, 1>): string[] {
  return Object.keys(all).sort();
}

/** What a unit and a recording can both be asked. TypeScript sees to it that one can stand for the other. */
type Shared = Exclude<keyof Yard & keyof Replay, "place" | "stream">;
export const asUnit = (replay: Pick<Replay, Shared>): Pick<Yard, Shared> => replay;
export const asRecording = (yard: Pick<Yard, Shared>): Pick<Replay, Shared> => yard;

const within = { since: 1, until: 1, last: 1, day: 1 } as const;
const signal = { signal: 1 } as const;

describe("the package", () => {
  it("its version", () => {
    expect(PACKAGE.version).toBe(VERSION);
    expect(USER_AGENT).toBe(`pdigger-outdoors-sdk-ts/${VERSION}`);
    expect(SPEC).toContain(`\`${USER_AGENT}\``);
    expect(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8")).toContain(`## ${VERSION} `);
  });

  it("its files", () => {
    expect(PACKAGE.files).toEqual(["dist", "src", "README.md", "LICENSE", "NOTICE", "CHANGELOG.md"]);
    for (const name of PACKAGE.files.slice(1)) expect(existsSync(join(ROOT, name)), name).toBe(true);
    for (const name of ["LICENSE", "NOTICE"]) {
      expect(readFileSync(join(ROOT, name), "utf8")).toContain("Apache License");
    }
    expect(Object.keys(PACKAGE.exports)).toEqual([".", "./viz", "./testing", "./package.json"]);
    for (const { types, default: code } of [
      PACKAGE.exports["."],
      PACKAGE.exports["./viz"],
      PACKAGE.exports["./testing"],
    ]) {
      expect(existsSync(join(ROOT, code.replace("./dist", "src").replace(".js", ".ts"))), code).toBe(true);
      expect(types).toBe(code.replace(".js", ".d.ts"));
    }
  });

  it("needs nothing; its views for a web page need three.js", () => {
    const needs = ["dependencies", "optionalDependencies", "bundledDependencies"];
    for (const name of needs) expect(PACKAGE[name], name).toBeUndefined();
    expect(PACKAGE.peerDependencies).toEqual({ "@types/three": ">=0.150.0", three: ">=0.150.0" });
    expect(PACKAGE.peerDependenciesMeta).toEqual({ "@types/three": { optional: true }, three: { optional: true } });
    expect(PACKAGE.engines).toEqual({ node: ">=18" });
  });

  it("loads in a browser: Node's modules come only when they are asked for", () => {
    const sources = readdirSync(join(ROOT, "src"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(sources.length).toBeGreaterThan(30);
    for (const { parentPath, name } of sources) {
      const code = readFileSync(join(parentPath, name), "utf8");
      const from = [...code.matchAll(/^(?:import|export|\}) [^;]*?from "([^"]+)"/gm)].map((m) => m[1]!);
      for (const module of from)
        expect(module, name).toMatch(name === "scene.ts" ? /^(?:\.{1,2}\/|three$)/ : /^\.{1,2}\//);
      if (name !== "platform.ts") expect(code, name).not.toMatch(/["'`]node:|\bprocess\.\w|\bBuffer\.\w/);
    }
  });

  it("every model and message has a public name", () => {
    for (const module of [models, messages]) {
      const made = Object.entries(module).filter(
        ([name, value]) => /^[A-Z][a-z]/.test(name) && typeof value === "function",
      );
      expect(made.length).toBeGreaterThan(5);
      for (const [name, value] of made) expect((sdk as Record<string, unknown>)[name], name).toBe(value);
    }
  });

  it("its views", () => {
    const names = ["DEFAULT_PALETTE", "EventFeed", "MapCanvas", "OverlayCanvas", "SceneView", "areaOf", "attach"];
    const more = ["cameraColors", "facts", "fan", "focusColors", "footprint", "objectAt", "palette"];
    const apart = ["APART_STEP_M", "CROSS_M", "OVERLAP", "crossDepth", "keptApart", "overlapShare", "placedObjects"];
    expect(Object.keys(viz).sort()).toEqual([...names, ...more, ...apart, "trailerFacts"].sort());
  });

  it("what is for tests", () => {
    const names = ["FakeExhausted", "FakeTime", "FakeUnit", "makeEvent", "makeVisit", "useFake"];
    expect(Object.keys(testing).sort()).toEqual(names);
  });
});

describe("the contract", () => {
  it("every operation, with what it takes", () => {
    const table = [...section("### 3.3 ", "### 3.4 ").matchAll(/^\| (\w+) \| `(\/[^`]*)`[^|]*\|([^|]*)\|/gm)];
    expect(table).toHaveLength(22);
    expect(methodsOf(Api).sort()).toEqual(table.map(([, name]) => name).sort());
    const replies = new Set((load("api", "INDEX.json").replies as { operation: string }[]).map((r) => r.operation));
    for (const [, name] of table) expect(replies, name).toContain(name);
    const listed = Object.fromEntries(
      table.map(([, name, , takes]) => [name, [...takes!.matchAll(/`(\w+)`/g)].map((m) => camel(m[1]!)).sort()]),
    );
    const when = { from: 1, to: 1 } as const;
    expect(listed).toMatchObject({
      listStreams: keys<ListStreamsParams>({ place: 1, kind: 1 }),
      listStreamFrames: keys<ListStreamFramesParams>({ ...when, limit: 1, cursor: 1, layers: 1, every: 1 }),
      streamFrames: keys<StreamFramesParams>({ layers: 1, maxS: 1 }),
      getNow: keys<GetNowParams>({ at: 1, kind: 1 }),
      listVisits: keys<ListVisitsParams>({
        ...{ place: 1, stream: 1, kind: 1, type: 1, load: 1, state: 1, zone: 1, complete: 1, minS: 1 },
        ...{ ...when, order: 1, limit: 1, cursor: 1 },
      }),
      listEvents: keys<ListEventsParams>({
        ...{ place: 1, stream: 1, visit: 1, kind: 1, ...when, order: 1, limit: 1, cursor: 1 },
      }),
      getCounts: keys<GetCountsParams>({ place: 1, kind: 1, zone: 1, minS: 1, ...when, bucket: 1 }),
      live: keys<Omit<LiveParams, "lastEventId">>({ place: 1, stream: 1, kinds: 1, since: 1, maxS: 1 }),
      exportLog: keys<ExportLogParams>({ place: 1, ...when, kinds: 1 }),
    });
  });

  it("simple mode, the same for a unit and a recording", () => {
    const calls = callsIn(section("### 2.1 ", "### 2.2 "));
    const both = [...calls.keys()].filter((name) => !["about", "save", "summary"].includes(name));
    const own = (made: { prototype: object }): string[] =>
      methodsOf(made).filter((name) => !/^(?:onePlace|listStreams|narrowedTo|moment)$/.test(name));
    expect(own(Yard).sort()).toEqual([...both, "about", "save", "close"].sort());
    expect(own(Replay)).toEqual(expect.arrayContaining([...both, "summary", "describe", "toDict"]));
    const takes = (call: string, ...first: string[]): string[] =>
      [...new Set(calls.get(call))]
        .filter((name) => !first.includes(name))
        .concat("signal")
        .sort();
    const place = { place: 1 } as const;
    expect(keys<PlaceOptions>({ ...place, ...signal })).toEqual(takes("alignment"));
    expect(keys<MomentOptions>({ ...place, kind: 1, ...signal })).toEqual(takes("now"));
    expect(takes("at", "time")).toEqual(takes("now"));
    expect(takes("watch")).toEqual(takes("now"));
    expect(
      keys<VisitsOptions>({
        ...{ ...place, stream: 1, kind: 1, ...within, type: 1, load: 1, zone: 1, state: 1, complete: 1, minS: 1 },
        ...{ limit: 1, ...signal },
      }),
    ).toEqual(takes("visits"));
    expect(keys<FollowOptions>({ ...place, stream: 1, kind: 1, zone: 1, since: 1, ...signal })).toEqual(
      takes("follow"),
    );
    expect(keys<EventsOptions>({ ...place, stream: 1, visit: 1, kind: 1, ...within, limit: 1, ...signal })).toEqual(
      takes("events"),
    );
    expect(keys<CountsOptions>({ ...place, kind: 1, zone: 1, minS: 1, ...within, bucket: 1, ...signal })).toEqual(
      takes("counts"),
    );
    expect(keys<PictureOptions>({ stream: 1, at: 1, visit: 1, when: 1, ...signal })).toEqual(takes("picture"));
    expect(keys<SaveOptions>({ ...place, ...within, kinds: 1, ...signal })).toEqual(takes("save", "path"));
  });

  it("advanced mode", () => {
    const calls = callsIn(section("## 3. ", "### 3.1 "));
    const takes = (call: string, ...first: string[]): string[] =>
      calls
        .get(call)!
        .filter((name) => !first.includes(name))
        .map((name) => (name === "timeout" ? "timeoutMs" : name))
        .concat("signal")
        .sort();
    const of = { place: 1, stream: 1 } as const;
    const again = { resume: 1, maxReconnects: 1 } as const;
    const live = { ...of, kinds: 1, since: 1, lastId: 1, ...again, ...signal } as const;
    expect(keys<LiveOptions>(live)).toEqual(takes("live"));
    const follow = { ...of, kind: 1, zone: 1, since: 1, maxReconnects: 1, ...signal } as const;
    expect(keys<FollowVisitsOptions>(follow)).toEqual(takes("follow"));
    expect(keys<WatchOptions>({ kind: 1, stream: 1, ...signal })).toEqual(takes("watch", "place"));
    expect(keys<WaitForOptions>({ ...of, kinds: 1, since: 1, timeoutMs: 1, ...signal })).toEqual(
      takes("waitFor", "what"),
    );
    expect(keys<ExportOptions>({ place: 1, since: 1, until: 1, kinds: 1, ...signal })).toEqual(takes("export"));
    expect(takes("save", "path")).toEqual(takes("export"));
    const record = { ...of, seconds: 1, messages: 1, kinds: 1, since: 1, ...signal } as const;
    expect(keys<RecordOptions>(record)).toEqual(takes("record", "path"));
    const frames = { since: 1, layers: 1, every: 1, ...again, ...signal } as const;
    expect(keys<FramesOptions>(frames)).toEqual(takes("streams.frames", "stream"));
    expect(keys<FrameHistoryOptions>({ since: 1, until: 1, layers: 1, every: 1, limit: 1, ...signal })).toEqual(
      takes("streams.history", "stream"),
    );
    expect(keys<PacketsOptions>({ since: 1, ...again, ...signal })).toEqual(takes("streams.packets", "stream"));
    const listed = (params: string[]): string[] =>
      params
        .filter((name) => !["from", "to", "cursor"].includes(name))
        .concat("since", "until", "signal")
        .sort();
    const visits = { ...of, kind: 1, type: 1, load: 1, state: 1, zone: 1, complete: 1, minS: 1, order: 1 } as const;
    expect(keys<ListVisitsOptions>({ ...visits, limit: 1, since: 1, until: 1, ...signal })).toEqual(
      listed(keys<ListVisitsParams>({ ...visits, limit: 1, from: 1, to: 1, cursor: 1 })),
    );
    const events = { ...of, visit: 1, kind: 1, order: 1, limit: 1 } as const;
    expect(keys<ListEventsOptions>({ ...events, since: 1, until: 1, ...signal })).toEqual(
      listed(keys<ListEventsParams>({ ...events, from: 1, to: 1, cursor: 1 })),
    );
    const names = [...calls.keys()];
    const streams = names.filter((name) => name.startsWith("streams.")).map((name) => name.slice("streams.".length));
    expect(methodsOf(Streams).sort()).toEqual(streams.sort());
    expect(methodsOf(OutdoorsClient).sort()).toEqual([...names.filter((n) => !n.includes(".")), "close"].sort());
  });

  it("what both clients take", () => {
    const given = keys<ClientOptions>({
      ...{ token: 1, timeoutMs: 1, streamTimeoutMs: 1, retries: 1, headers: 1, fetch: 1, sleep: 1, seed: 1, log: 1 },
    });
    expect(given).toHaveLength(9);
    for (const made of [Yard, OutdoorsClient]) expect(made).toHaveLength(1);
  });

  it("every word", () => {
    for (const [code, [one, several]] of words.NOUNS)
      expect(SPEC, code).toContain(`\`${code}\` | ${one} | ${several} |`);
    const said = [
      ...[words.DOUBT_TEXT, words.ALIGNMENT_WORDS, words.CARGO_WORDS, words.CHANGE_WORDS, words.REASON_WORDS],
    ].flatMap((some) => [...some]);
    expect(said.length).toBeGreaterThan(30);
    for (const [code, text] of said) {
      const there = [";", ",", ".", " "].some((end) => FLAT.includes(`\`${code}\` ${text}${end}`));
      expect(there, code).toBe(true);
    }
    for (const code of words.NOTES) expect(words.DOUBT_TEXT.has(code), code).toBe(true);
    for (const code of Object.values(ErrorCode)) expect(SPEC).toContain(`\`${code}\``);
  });

  it("every column of a report's row", () => {
    const table = section("**The row**", "### 6.3 ");
    const columns = [...table.matchAll(/^\| (`[^|]*) \|/gm)].flatMap(([, cell]) => [...cell!.matchAll(/`(\w+)`/g)]);
    const row = new VisitReport(Visit.read(testing.makeVisit())).toDict();
    expect(Object.keys(row).sort()).toEqual(columns.map(([, name]) => name).sort());
  });

  it("the usual address", () => {
    expect([DEFAULT_URL, ENV_URL]).toEqual(["http://outdoors-orin.local:8130", "PDIGGER_OUTDOORS_URL"]);
    for (const name of [DEFAULT_URL, ENV_URL]) expect(SPEC).toContain(`\`${name}\``);
  });
});
