// The flow vectors (SDK-DESIGN.md, 9.4): what is asked for and given, in simple and in advanced mode. The replay vectors
// (9.5): what a recording gives, and a unit with the same recording.
import { describe, expect, it } from "vitest";
import { Replay } from "pdigger-outdoors-sdk";
import { FakeUnit } from "pdigger-outdoors-sdk/testing";
import { ask, asked, runAdvanced, runSimple, type Case, type Flow } from "./helpers/scripted.js";
import { file, load, yardOf } from "./helpers/support.js";

const FLOWS: Flow[] = load("vectors", "flows.json");
const CASES: Case[] = load("vectors", "replay.json");

describe("flows", () => {
  for (const flow of FLOWS) {
    const advanced = ["frames", "live", "record"].includes(flow.call);
    const both = ["follow", "watch", "save"].includes(flow.call);
    if (!advanced) it(`${flow.name} (simple)`, async () => expect(await runSimple(flow)).toEqual(flow.expect));
    if (advanced || both)
      it(`${flow.name} (advanced)`, async () => expect(await runAdvanced(flow)).toEqual(flow.expect));
  }

  it("a script notes what it did not expect", async () => {
    const exchanges = [{ request: { path: "/api/v3/x", query: {} }, reply: { status: 200, json: {} } }];
    const got = await runSimple({ name: "x", call: "about", exchanges, expect: {} });
    expect(got.wrong).toEqual([
      'exchange 1: expected {"path":"/api/v3/x","query":{}}, got {"path":"/api/v3/","query":{}}',
    ]);
  });

  it("requests as scripts write them", () => {
    const headers = new Headers({ "Last-Event-ID": "7" });
    const got = asked("http://unit/a/b?x=1&y=", headers);
    expect(got).toEqual({ path: "/a/b", query: { x: "1", y: "" }, last_event_id: "7" });
  });
});

describe("calls on a recording", () => {
  for (const one of CASES) {
    const { expect: expected, ...asks } = one;
    it(JSON.stringify(asks), async () => {
      const recording = file("recordings", one.recording);
      expect(await ask(await Replay.open(recording), one)).toEqual(expected);
      if (one.call === "follow" || one.unit === false) return;
      const { error } = expected as { error?: string };
      expect(await ask(yardOf(await FakeUnit.open(recording)), one)).toEqual(
        error === undefined ? expected : { error },
      );
    });
  }
});
