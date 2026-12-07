// Every example runs against a fake unit, and prints what it should.
import { copyFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { format } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OutdoorsClient, isOutdoorsError, type RecordOptions } from "pdigger-outdoors-sdk";
import { FakeExhausted, FakeUnit, useFake } from "pdigger-outdoors-sdk/testing";
import { ROOT, YARD, frames, inFolder, thrown, yardUnit } from "./helpers/support.js";

/** What an example is given, and what is among that which it prints. */
const SAID: Record<string, { args?: string[]; live?: boolean; words: string[] }> = {
  quickstart: { words: ["weighbridge, 2026-12-03 07:00:00Z, live: 1 vehicle, 1 person", "still here"] },
  follow: { words: ["person weighbridge-P000004, 2026-12-03 06:12:00Z", "forklift weighbridge-V000026"] },
  watch: {
    args: ["weighbridge"],
    live: true,
    words: ["weighbridge, 2026-12-03 06:57:06Z, live: nothing there", "person weighbridge-P000005, standing for 50 s"],
  },
  "history-to-csv": { args: ["2026-10-27", "x.csv"], words: ["4 visits in x.csv"] },
  counts: { words: ["all places, vehicles, 2026-12-01 07:00:00Z to 2026-12-03 07:00:00Z: 12 came", "stay: "] },
  pictures: { words: ["picture of weighbridge-V000022 (as it came)", "weighbridge-V000026 no_data"] },
  cameras: { words: ["weighbridge: 3 cameras, aligned", "weighbridge-V000025 cam-a "] },
  replay: {
    args: ["yard.ndjson"],
    words: ["recording of yard-unit (Yard unit)", "weighbridge, 2026-12-03 07:00:00Z, from history"],
  },
  save: { args: ["2026-10-27", "x.ndjson.gz"], words: ["saved ", "4 visits (4 vehicles)"] },
  "live-messages": { live: true, words: ["visit opened: forklift weighbridge-V000026", "visit updated: "] },
  "wait-for": { live: true, words: ["weighbridge, 2026-12-03 06:57:00Z, live: 2 vehicles, 1 person", "on Scale"] },
  frames: {
    args: ["cam-a"],
    live: true,
    words: ["06:57:00 v12 Semi + trailer(s)", "06:57:04 v12 Semi + trailer(s), p3 Person"],
  },
  errors: { words: ["several places: weighbridge, loading-yard, north-gate"] },
};

const { argv } = process;
let runs = 0;

/** Runs an example as a program of its own, in this folder; what it prints. A live one ends when the fake has nothing. */
async function run(name: string, fake: FakeUnit, args: string[] = [], folder = "."): Promise<string> {
  const said: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => void said.push(`${format(...words)}\n`));
  process.argv = [argv[0]!, `${name}.ts`, ...args];
  const before = process.cwd();
  process.chdir(folder);
  try {
    const path = `${ROOT}/examples/${name}.ts?run=${++runs}`; // a new run each time: modules run once
    await useFake(fake, () => import(/* @vite-ignore */ path));
  } catch (e) {
    if (!(e instanceof FakeExhausted)) throw e;
  } finally {
    process.chdir(before);
  }
  return said.join("");
}

afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

describe("examples", () => {
  for (const [name, { args, live, words }] of Object.entries(SAID)) {
    it(name, () =>
      inFolder(async (folder) => {
        copyFileSync(YARD, `${folder}/yard.ndjson`);
        const fake = yardUnit({ stored: live ? 50 : null, frames: { "cam-a": frames() }, storedFrames: 15 });
        const said = await run(name, fake, args, folder);
        for (const some of words) expect(said).toContain(some);
        expect(fake.openStreams).toBe(0);
      }),
    );
  }

  it("the table of history-to-csv", () =>
    inFolder(async (folder) => {
      await run("history-to-csv", yardUnit(), ["2026-12-03", "x.csv"], folder);
      const [head, ...rows] = readFileSync(`${folder}/x.csv`, "utf8").trimEnd().split("\r\n");
      const table = rows.map((row) =>
        Object.fromEntries(row.split(",").map((value, i) => [head!.split(",")[i], value])),
      );
      expect(table).toHaveLength(12);
      expect(table[2]).toMatchObject({ load_came: "50-75 % full", load_left: "empty", complete: "true" });
    }));

  it("the recording of record", () =>
    inFolder(async (folder) => {
      const asked: RecordOptions[] = [];
      const real = OutdoorsClient.prototype.record;
      vi.spyOn(OutdoorsClient.prototype, "record").mockImplementation(function (this: OutdoorsClient, path, options) {
        asked.push(options!);
        return real.call(this, path, { messages: 3, since: "-1h" });
      });
      expect(await run("record", yardUnit(), ["x.ndjson", "60"], folder)).toContain("saved 3 messages to x.ndjson");
      expect(asked).toEqual([{ seconds: 60 }]);
      expect(statSync(`${folder}/x.ndjson`).size).toBeGreaterThan(100);
    }));

  it("errors, when the unit does not answer", async () => {
    const fake = new FakeUnit();
    fake.disconnect("listPlaces", { times: 4 });
    expect(await run("errors", fake)).toBe("the unit does not answer; try again later\n");
    fake.fail("listPlaces", { status: 403, code: "forbidden" });
    expect(isOutdoorsError(await thrown(() => run("errors", fake)), "forbidden")).toBe(true);
  });

  it("all of them are tried", () => {
    const there = readdirSync(`${ROOT}/examples`).sort();
    const programs = [...Object.keys(SAID), "my-program.test", "record"].map((name) => `${name}.ts`);
    expect([...programs, "browser"].sort()).toEqual(there); // browser: test/viz-example.test.ts
  });
});
