// The golden files: every recording, every reply of the API, every damaged file, and the manifest (SDK-DESIGN.md, 9).
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as sdk from "pdigger-outdoors-sdk";
import { Replay, readRecording } from "pdigger-outdoors-sdk";
import { goldens, page } from "../scripts/goldens.mjs";
import { read } from "./helpers/replies.js";
import { FIXTURES, errorOf, file, load, text } from "./helpers/support.js";

const RECORDINGS = readdirSync(file("recordings")).sort();

function folderOf(recording: string): string {
  return recording.replace(/(\.ndjson)?(\.gz)?$/, "");
}

it("the fixtures are the ones listed", () => {
  const made: Record<string, unknown> = {};
  for (const entry of readdirSync(FIXTURES, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === "MANIFEST.json") continue;
    const path = `${entry.parentPath}/${entry.name}`;
    const bytes = readFileSync(path);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    made[relative(FIXTURES, path).replaceAll("\\", "/")] = { bytes: bytes.length, sha256 };
  }
  expect(made).toEqual(load("MANIFEST.json").files);
});

describe("recordings", () => {
  for (const recording of RECORDINGS) {
    it(recording, async () => {
      const replay = await Replay.open(file("recordings", recording));
      const made = await goldens(sdk, replay);
      expect(Object.keys(made).sort()).toEqual(readdirSync(file("golden", folderOf(recording))).sort());
      for (const [name, value] of Object.entries(made)) {
        const golden = text("golden", folderOf(recording), name);
        if (name.endsWith(".txt")) expect(value, name).toBe(golden);
        else expect(JSON.parse(JSON.stringify(value)), name).toEqual(JSON.parse(golden));
      }
      const texts = Object.keys(made).filter((name) => name.endsWith(".txt"));
      const all = texts.map((name) => `== ${name}\n${text("golden", folderOf(recording), name)}`);
      expect(await page(sdk, replay)).toBe(all.join(""));
    });
  }
});

describe("replies", () => {
  const replies = load("api", "INDEX.json").replies as {
    name: string;
    operation: string;
    path: string;
    status: number;
    reply_headers: Record<string, string>;
    file: string;
  }[];
  const readings = load("golden", "api.json");
  for (const reply of replies) {
    it(reply.name, () => {
      const content = new Uint8Array(readFileSync(file("api", reply.file)));
      const whole = { status: reply.status, headers: new Headers(reply.reply_headers), content };
      const got = read(reply.operation, reply.path.replace("/api/v3", ""), whole);
      expect(JSON.parse(JSON.stringify(got))).toEqual(readings[reply.name]);
    });
  }

  it("every reply has its reading", () => {
    expect(Object.keys(readings).sort()).toEqual(replies.map((r) => r.name).sort());
  });
});

describe("damaged files", () => {
  const damaged = load("vectors", "recordings.json") as Record<
    string,
    { error?: string; text?: string; raw?: string[] }
  >;
  for (const [name, expected] of Object.entries(damaged)) {
    it(name, async () => {
      if (expected.error !== undefined) {
        const e = await errorOf(() => readRecording(file(name)));
        expect({ error: e.code, text: e.toString().replace(file(name), "{path}") }).toEqual(expected);
        return;
      }
      const { header, messages, skipped } = await readRecording(file(name));
      expect({
        header: header && {
          unit_id: header.unitId,
          boot: header.boot,
          time: header.time && header.time.toISOString(),
          kinds: header.kinds,
          places: header.places.map((p) => p.id),
          streams: header.streams.map((s) => s.id),
          alignments: header.alignments.map((a) => a.place),
        },
        messages: messages.length,
        skipped,
        kinds: messages.slice(0, 12).map((m) => m.kind),
        ids: messages.slice(0, 12).map((m) => m.id),
        texts: messages.slice(0, 12).map((m) => m.describe()),
        ...(name.endsWith("huge-numbers.ndjson") ? { raw: messages.slice(0, 2).map((m) => m.toDict()) } : {}),
      }).toEqual({
        ...expected,
        ...(expected.raw === undefined ? {} : { raw: expected.raw.map((x) => JSON.parse(x)) }),
      });
    });
  }

  it("all of them are tried", () => {
    const there = ["damaged", "recordings"].flatMap((folder) => readdirSync(file(folder)).map((n) => `${folder}/${n}`));
    expect(Object.keys(damaged).sort()).toEqual(there.sort());
  });
});
