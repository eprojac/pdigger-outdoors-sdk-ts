// The input vectors (SDK-DESIGN.md, 9.4): what is checked or cut before anything is sent, and what the fake unit
// answers as the unit does.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OutdoorsClient, Yard, readRecording, type FetchLike } from "pdigger-outdoors-sdk";
import { FakeUnit } from "pdigger-outdoors-sdk/testing";
import { scrub, withoutSecrets } from "../src/internal/strings.js";
import { YARD, errorOf, file, load } from "./helpers/support.js";

interface Refused {
  code?: string;
  field?: string;
  message?: string;
}

interface Inputs {
  secrets: [string, string][];
  scrub: [string, string][];
  recording_addresses: (Refused & { source: string; read?: boolean })[];
  headers: (Refused & {
    token: string | null;
    headers: Record<string, string> | null;
    sent?: Record<string, string | null>;
  })[];
  fake: {
    recording: string | null;
    query: string;
    status: number;
    code?: string;
    field?: string;
    points?: number;
    items?: number;
    from?: string;
    to?: string;
  }[];
}

const INPUTS: Inputs = load("vectors", "inputs.json");
const DATA = Uint8Array.from(readFileSync(YARD));

describe("secrets", () => {
  for (const [given, shown] of INPUTS.secrets) {
    it(JSON.stringify(given), () => expect(withoutSecrets(given)).toBe(shown));
  }
  for (const [text, shown] of INPUTS.scrub) {
    it(`in words: ${JSON.stringify(text)}`, () => expect(scrub(text)).toBe(shown));
  }
});

describe("recording addresses", () => {
  for (const one of INPUTS.recording_addresses) {
    it(JSON.stringify(one.source), async () => {
      const asked: string[] = [];
      const fetch: FetchLike = async (url) => {
        asked.push(String(url));
        return new Response(DATA);
      };
      if (one.read === true) {
        expect((await readRecording(one.source, { fetch })).messages).toHaveLength(72);
        expect(asked).toHaveLength(1);
        return;
      }
      const error = await errorOf(() => readRecording(one.source, { fetch }));
      expect([error.code, error.field, error.message]).toEqual([one.code, one.field, one.message]);
      expect(asked).toEqual([]);
    });
  }
});

describe("headers", () => {
  for (const one of INPUTS.headers) {
    for (const Client of [Yard, OutdoorsClient]) {
      it(`${Client.name}: ${JSON.stringify([one.token, one.headers])}`, async () => {
        const fake = new FakeUnit();
        const sent: Headers[] = [];
        const fetch: FetchLike = (input, init) => {
          sent.push(new Headers(init?.headers));
          return fake.fetch(input, init);
        };
        const options = { fetch, token: one.token, ...(one.headers === null ? {} : { headers: one.headers }) };
        if (one.code !== undefined) {
          const error = await errorOf(() => new Client("http://fake", options));
          expect([error.code, error.field, error.message]).toEqual([one.code, one.field, one.message]);
          expect(sent).toEqual([]);
          return;
        }
        const client = new Client("http://fake", options);
        await (client instanceof Yard ? client.about() : client.api.getHealth()); // one request
        expect(sent).toHaveLength(1);
        const got = Object.keys(one.sent!).map((name) => [name, sent[0]!.get(name)]);
        expect(Object.fromEntries(got)).toEqual(one.sent);
      });
    }
  }
});

describe("the fake unit", () => {
  for (const one of INPUTS.fake) {
    it(`${one.recording ?? "nothing"}: ${one.query}`, async () => {
      const fake = one.recording === null ? new FakeUnit() : await FakeUnit.open(file("recordings", one.recording));
      const reply = await fake.fetch(`http://fake/api/v3${one.query}`);
      const body = (await reply.json()) as Record<string, unknown> & { error?: { code: string; field: string | null } };
      expect(reply.status).toBe(one.status);
      if (one.code !== undefined) expect(body.error).toMatchObject({ code: one.code, field: one.field ?? null });
      if (one.points !== undefined) expect(body.points).toHaveLength(one.points);
      if (one.items !== undefined) expect(body.items).toHaveLength(one.items);
      if (one.from !== undefined) expect([body.from, body.to]).toEqual([one.from, one.to]);
    });
  }
});
