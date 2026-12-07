// How a client talks to its unit: the address, what it tries again and when, how long it waits, how it stops.
import { getEventListeners } from "node:events";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  OutdoorsClient,
  OutdoorsError,
  Replay,
  Yard,
  readRecording,
  type ClientOptions,
  type FetchLike,
} from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";
import { abortReason, after, orAborted, pause } from "../../src/internal/abort.js";
import { Incoming } from "../../src/internal/http.js";
import { Policy, seeded } from "../../src/internal/policy.js";
import { settingsOf } from "../../src/internal/settings.js";
import { all, clientOf, deferred, errorOf, everything, thrown, yardOf, yardUnit } from "../helpers/support.js";

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

describe("the address", () => {
  it("what is given, else the environment's, else the usual one", () => {
    expect(new Yard().url).toBe("http://outdoors-orin.local:8130");
    vi.stubEnv("PDIGGER_OUTDOORS_URL", "unit:8131/api/v3/");
    try {
      for (const none of [undefined, null, ""]) expect(new Yard(none).url).toBe("http://unit:8131");
      expect(new OutdoorsClient().url).toBe("http://unit:8131");
      expect(new Yard("http://other").url).toBe("http://other");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  for (const [words, url] of [
    ["https://unit/behind/proxy/", "https://unit/behind/proxy"],
    [" http://unit// \n", "http://unit"],
    ["unit", "http://unit"],
    ["127.0.0.1:8130", "http://127.0.0.1:8130"],
    ["[::1]:8130", "http://[::1]:8130"],
    ["HTTP://Unit/api/v3", "HTTP://Unit"],
    ["http://unit/api/v3/api/v3", "http://unit/api/v3"],
    ["http://unit/api/v3/more", "http://unit/api/v3/more"],
  ] as const) {
    it(JSON.stringify(words), () => {
      expect(new Yard(words).url).toBe(url);
    });
  }

  for (const wrong of [
    ...[
      "ftp://unit",
      "ftp://http://unit",
      "http://",
      "http:///x",
      "http://unit?x=1",
      "http://unit#x",
      "http://unit?",
      "http://unit#",
    ],
    ...["http://unit/x?", "http://unit/#", "http://uni t:port", "http://unit:abc", "http://unit:99999", "://unit", "/"],
    ...["http://uni\u0001t", "http://unit/\u007f", "http://\\unit"],
  ]) {
    it(`wrong: ${JSON.stringify(wrong)}`, async () => {
      const error = await errorOf(() => new Yard(wrong));
      expect([error.code, error.field]).toEqual(["invalid_param", "url"]);
      expect(error.message).toMatch(/^not an address like http:\/\/outdoors-orin\.local:8130: '/);
    });
  }

  for (const [wrong, part] of [
    ["http://unit:abc/x?key=hidden", "http://unit:abc/x"],
    ["ftp://unit#hidden", "ftp://unit"],
    ["http://uni t", "http://uni t"],
  ]) {
    it(`a message does not show what follows ? or #: ${wrong}`, async () => {
      const error = await errorOf(() => new Yard(wrong));
      expect(error.message).toBe(`not an address like http://outdoors-orin.local:8130: '${part}'`);
    });
  }

  for (const secret of [
    `http://me:hidden${"@"}unit`,
    `me:hidden${"@"}unit:8130`,
    `http://hidden${"@"}uni t:port/x`,
    `ftp://me:hid${"@"}den${"@"}x`,
    `http://%zz:hidden${"@"}unit`,
    `http://me:hid/den${"@"}unit:8130`,
    `http://unit/a${"@"}b`,
    `http://unit/?me=hid${"@"}den`,
  ]) {
    it(`a user name or a password is not taken and not shown: ${secret}`, async () => {
      const error = await errorOf(() => new Yard(secret));
      const said = "no user or password in the address: use token or headers";
      expect([error.code, error.field, error.message]).toEqual(["invalid_param", "url", said]);
    });
  }
});

describe("options", () => {
  it("what is usual", () => {
    const settings = settingsOf(null, {});
    expect([settings.timeoutMs, settings.streamTimeoutMs, settings.policy.retries]).toEqual([10_000, 15_000, 3]);
    expect([settings.fetch, settings.sleep]).toEqual([globalThis.fetch, pause]);
    expect(settings.policy.random).toBe(Math.random); // so that not all come back at the same moment
    expect(Object.fromEntries(settings.headers)).toEqual({ "user-agent": "pdigger-outdoors-sdk-ts/0.1.0" });
    expect(settingsOf(null, { retries: -5 }).policy.retries).toBe(0);
    expect(settingsOf(null, { retries: NaN }).policy.retries).toBe(0); // and not tries without end
    expect(settingsOf(null, { retries: Infinity }).policy.retries).toBe(0);
    expect(settingsOf(null, { token: "" }).headers.has("Authorization")).toBe(false);
    const odd = settingsOf(null, { timeoutMs: NaN, streamTimeoutMs: NaN }); // not a timer of 0 ms
    expect([odd.timeoutMs, odd.streamTimeoutMs]).toEqual([10_000, 15_000]);
  });

  it("warnings go to the console, the rest is not shown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const fake = new FakeUnit();
      fake.fail("live");
      fake.breakAfter(1);
      await thrown(() => yardOf(fake).follow().next());
      expect(warn.mock.calls).toEqual([
        [expect.stringMatching(/^pdigger-outdoors-sdk: the stream broke \(transport: /)],
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("the same seed, the same numbers", () => {
    const numbers = (seed: number): number[] => Array.from({ length: 1000 }, seeded(seed));
    expect(numbers(7)).toEqual(numbers(7));
    expect(numbers(7)).not.toEqual(numbers(8));
    expect(numbers(7).every((x) => x >= 0 && x < 1)).toBe(true);
    expect(new Set(numbers(7)).size).toBe(1000);
    const mean = numbers(7).reduce((a, b) => a + b) / 1000;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.05);
  });
});

describe("trying again", () => {
  /** A unit that answers with these, one after the other, then well. */
  function unit(...replies: (Response | Error)[]): {
    yard: (options?: ClientOptions) => Yard;
    waits: number[];
    asked: () => number;
  } {
    const waits: number[] = [];
    let asked = 0;
    const fetch: FetchLike = async () => {
      asked++;
      const reply = replies.shift() ?? Response.json({ unit: { name: "Yard unit" } });
      if (reply instanceof Error) throw reply;
      return reply;
    };
    const sleep = (ms: number): void => void waits.push(ms);
    return {
      yard: (options) => new Yard("http://x", { fetch, sleep, seed: 1, ...options }),
      waits,
      asked: () => asked,
    };
  }

  function refusal(status: number, retry: Record<string, string> = {}, error: object | null = null): Response {
    return Response.json(error === null ? "x" : { error: { code: "not_ready", ...error } }, { status, headers: retry });
  }

  for (const [words, reply] of [
    ["no connection", () => new TypeError("fetch failed")],
    ["429", () => refusal(429)],
    ["502", () => refusal(502)],
    ["503", () => refusal(503)],
    ["504", () => refusal(504)],
  ] as const) {
    it(`helps: ${words}`, async () => {
      const { yard, waits, asked } = unit(reply(), reply(), reply());
      expect((await yard().about()).unitName).toBe("Yard unit");
      expect([waits.length, asked()]).toEqual([3, 4]);
      [250, 500, 1000].forEach((most, n) => {
        expect(waits[n]!).toBeGreaterThanOrEqual(0);
        expect(waits[n]!).toBeLessThan(most);
      });
    });
  }

  for (const status of [400, 401, 403, 404, 405, 410, 418, 500, 501, 505]) {
    it(`does not help: ${status}`, async () => {
      const { yard, waits, asked } = unit(refusal(status));
      expect((await errorOf(() => yard().about())).status).toBe(status);
      expect([waits, asked()]).toEqual([[], 1]);
    });
  }

  it("so many times", async () => {
    for (const retries of [0, 1, 5]) {
      const gone = Array.from({ length: 9 }, () => new TypeError("fetch failed"));
      const { yard, waits, asked } = unit(...gone);
      const error = await errorOf(() => yard({ retries }).about());
      expect([error.code, error.message]).toEqual(["transport", "getRoot: TypeError: fetch failed"]);
      expect(error.cause).toBe(gone[retries]); // the last one
      expect([waits.length, asked()]).toEqual([retries, retries + 1]);
    }
  });

  it("the waits double up to five seconds", () => {
    const most = new Policy(9, () => 1);
    expect([0, 1, 2, 3, 4, 5, 60, 5000].map((n) => most.delay(n, null))).toEqual([
      ...[250, 500, 1000, 2000, 4000, 5000, 5000, 5000],
    ]);
    expect(new Policy(9, () => 0).delay(3, null)).toBe(0);
    expect(most.once().retries).toBe(0);
    expect(most.once().delay(0, new OutdoorsError("not_ready", "x", { retryMs: 700 }))).toBe(950);
  });

  for (const [words, reply, asks] of [
    ["in the body", () => refusal(503, {}, { retry_ms: 1500 }), 1500],
    ["in the head", () => refusal(503, { "Retry-After": "2" }), 2000],
    ["in both", () => refusal(503, { "Retry-After": "2" }, { retry_ms: 1500 }), 1500],
    ["thirty seconds", () => refusal(429, { "Retry-After": "30" }), 30_000],
  ] as const) {
    it(`the unit says when: ${words}`, async () => {
      const { yard, waits } = unit(reply());
      await yard().about();
      expect(waits).toHaveLength(1);
      expect(waits[0]!).toBeGreaterThan(asks);
      expect(waits[0]!).toBeLessThan(asks + 250);
    });
  }

  it("not when the unit asks for more than thirty seconds", async () => {
    const { yard, waits, asked } = unit(refusal(503, {}, { retry_ms: 30_001 }));
    const error = await errorOf(() => yard().about());
    expect([error.code, error.retryMs]).toEqual(["not_ready", 30_001]);
    expect([waits, asked()]).toEqual([[], 1]);
  });

  it("really waits", async () => {
    const { yard } = unit(refusal(503, {}, { retry_ms: 60 }));
    const start = performance.now();
    await yard({ sleep: undefined, seed: 1 }).about();
    expect(performance.now() - start).toBeGreaterThan(55);
  });

  it("a wait that fails", async () => {
    const own = new Error("no time");
    const { yard } = unit(refusal(503));
    const sleep = (): never => {
      throw own;
    };
    expect(await thrown(() => yard({ sleep }).about())).toBe(own);
  });
});

describe("replies that break", () => {
  function breaking(status: number, text = "{"): Response {
    const pieces = [bytes(text)];
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const piece = pieces.shift();
          if (piece === undefined) controller.error(new TypeError("terminated"));
          else controller.enqueue(piece);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status });
  }

  it("a good one is asked for again", async () => {
    const replies = [breaking(200), breaking(200)];
    const fetch: FetchLike = async () => replies.shift() ?? Response.json({});
    const waits: number[] = [];
    const yard = new Yard("http://x", { fetch, sleep: (ms) => void waits.push(ms), retries: 1 });
    const error = await errorOf(() => yard.about());
    expect([error.code, error.status, error.message]).toEqual(["transport", null, "getRoot: TypeError: terminated"]);
    expect(waits).toHaveLength(1);
    await yard.about();
  });

  for (const [status, code] of [
    [400, "invalid_param"],
    [404, "not_found"],
    [403, "forbidden"],
    [500, "internal"],
  ] as const) {
    it(`a refusal counts as empty: ${status}`, async () => {
      const unit = new OutdoorsClient("http://x", { fetch: async () => breaking(status, '{"error":{"code":"x"}}') });
      for (const ask of [() => unit.api.getRoot(), () => unit.live({ lastId: 5 }).next()]) {
        const error = await errorOf(ask);
        expect([error.code, error.status, error.message]).toEqual([code, status, `HTTP ${status}`]);
      }
    });
  }

  it("empty pieces are no end", async () => {
    const pieces = ["", '{"unit":', "", '{"name":"x"}}', ""];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of pieces) controller.enqueue(bytes(piece));
        controller.close();
      },
    });
    expect((await new Yard("http://x", { fetch: async () => new Response(body) }).about()).unitName).toBe("x");
    const said = ["", "event: odd\ndata: ", "", "{}\n\n", "", "event: rare\ndata: {}\n\nevent: bye\ndata: {}\n\n"];
    const live = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const piece of said) controller.enqueue(bytes(piece));
      },
    });
    const fetch: FetchLike = async (input) =>
      String(input).includes("/live") ? new Response(live) : Response.json({ items: [], next: null });
    const unit = new OutdoorsClient("http://x", { fetch });
    expect((await all(unit.live({ resume: false }))).map((m) => m.kind)).toEqual(["odd", "rare"]);
  });

  it("no body at all", async () => {
    const error = await errorOf(() => new Yard("http://x", { fetch: async () => new Response(null) }).about());
    expect([error.code, error.message.startsWith("getRoot: the reply is not JSON (")]).toEqual(["decode", true]);
  });

  it("bytes that are no text", async () => {
    const reply = new Response(Uint8Array.from([0x22, 0xff, 0x22]));
    expect((await errorOf(() => new Yard("http://x", { fetch: async () => reply }).about())).code).toBe("decode");
  });

  it("something odd that is thrown", async () => {
    const odd = (what: unknown): Yard => new Yard("http://x", { fetch: () => Promise.reject(what), retries: 0 });
    expect((await errorOf(() => odd("words").about())).message).toBe("getRoot: words");
    expect((await errorOf(() => odd(null).about())).message).toBe("getRoot: null");
    const own = new OutdoorsError("odd", "mine");
    expect(await thrown(() => odd(own).about())).toBe(own);
  });

  it("a fetch that does not even begin", async () => {
    const fetch = (): never => {
      throw new TypeError("Failed to parse URL");
    };
    const error = await errorOf(() => new Yard("http://x", { fetch, retries: 0 }).about());
    expect([error.code, error.message]).toEqual(["transport", "getRoot: TypeError: Failed to parse URL"]);
  });

  it("a library's error that names an address with secrets is not kept, nor are those it wraps", async () => {
    const url = "https://me:hidden@files.example/x?sig=SECRET";
    for (const library of [
      new TypeError("fetch failed", { cause: new Error(`connect refused ${url}`) }),
      new TypeError(`fetch failed: ${url}`),
      new TypeError("fetch failed", { cause: `refused ${url}` }),
      new TypeError("fetch failed", { cause: { message: `refused ${url}` } }),
      new TypeError("fetch failed", { cause: new AggregateError([new Error("a"), new Error(`b ${url}`)]) }),
    ]) {
      const error = await errorOf(() =>
        new Yard("http://x", { fetch: () => Promise.reject(library), retries: 0 }).about(),
      );
      expect([error.code, error.cause]).toEqual(["transport", undefined]);
      expect(inspect(error, { depth: 9 })).not.toMatch(/hidden|SECRET/);
    }
  });

  it("one that names none is kept as the cause, also when its causes go round", async () => {
    const looped = new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:9") });
    (looped.cause as Error).cause = looped;
    for (const library of [looped, new TypeError("x", { cause: null }), new TypeError("x", { cause: 5 })]) {
      const error = await errorOf(() =>
        new Yard("http://x", { fetch: () => Promise.reject(library), retries: 0 }).about(),
      );
      expect([error.code, error.cause]).toEqual(["transport", library]);
    }
  });
});

describe("silence", () => {
  const never: FetchLike = (_, init) =>
    new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signal.addEventListener("abort", () => reject(signal.reason as Error));
    });

  it("a request that is not answered", async () => {
    const yard = new Yard("http://x", { fetch: never, timeoutMs: 30, retries: 0 });
    const error = await errorOf(() => yard.about());
    expect([error.code, error.message]).toEqual(["transport", "getRoot: no news for 30 ms"]);
    expect(error.isRetryable).toBe(true);
  });

  it("a reply that stops coming", async () => {
    const stuck = (): Response =>
      new Response(new ReadableStream({ start: (controller) => controller.enqueue(bytes("{")) }));
    const yard = new Yard("http://x", { fetch: async () => stuck(), timeoutMs: 30, retries: 0 });
    expect((await errorOf(() => yard.about())).message).toBe("getRoot: no news for 30 ms");
  });

  it("a reply that comes slowly is fine", async () => {
    const pieces = ['{"unit":', '{"name":', '"x"', "}}"];
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const piece = pieces.shift();
          if (piece === undefined) return controller.close();
          await pause(25);
          controller.enqueue(bytes(piece));
        },
      },
      { highWaterMark: 0 },
    );
    const yard = new Yard("http://x", { fetch: async () => new Response(body), timeoutMs: 90, retries: 0 });
    vi.useFakeTimers();
    try {
      const asking = yard.about();
      await vi.advanceTimersByTimeAsync(100); // 100 ms in all, but never 90 ms of silence
      expect((await asking).unitName).toBe("x");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a live stream without a sign of life is opened again", async () => {
    const fake = new FakeUnit();
    let opened = 0;
    const fetch: FetchLike = async (input, init) => {
      if (String(input).includes("/live") && opened++ === 0) {
        const hello = 'event: hello\ndata: {"boot":"b","id":0}\n\n';
        return new Response(new ReadableStream({ start: (controller) => controller.enqueue(bytes(hello)) }));
      }
      return fake.fetch(input, init);
    };
    const notes: string[] = [];
    const options = { fetch, streamTimeoutMs: 100, log: (_: string, words: string) => void notes.push(words) };
    fake.onIdle = () => {
      fake.onIdle = null;
      fake.closeVisit(makeVisit());
    };
    const [report] = await yardOf(fake, options).follow().take(1);
    expect(report!.id).toBe("weighbridge-V000001");
    expect(opened).toBeGreaterThan(1); // once more, or more often on a machine that is very busy
    expect(notes[0]).toMatch(/^the stream broke \(transport: live: no news for 100 ms\); connecting again in /);
  });

  it("a live stream that has gone silent is let go before another one is opened", async () => {
    const log: string[] = [];
    const fetch: FetchLike = async (input) => {
      if (!String(input).includes("/live")) return Response.json({ items: [], next: null });
      log.push("opened");
      const start = (controller: ReadableStreamDefaultController<Uint8Array>): void =>
        controller.enqueue(bytes("event: odd\ndata: {}\n\n"));
      return new Response(new ReadableStream({ start, cancel: () => void log.push("let go") }));
    };
    const options = { fetch, streamTimeoutMs: 30, sleep: async () => undefined, log: () => undefined };
    expect(await new OutdoorsClient("http://x", options).live().take(3)).toHaveLength(3);
    expect(log).toEqual(["opened", "let go", "opened", "let go", "opened", "let go"]);
  });

  it("the stream that only told where the log is, is let go before the history is read", async () => {
    const log: string[] = [];
    const fetch: FetchLike = async (input) => {
      const path = new URL(String(input)).pathname.replace("/api/v3", "");
      log.push(path);
      if (path !== "/live") return Response.json({ items: [], next: null });
      const start = (controller: ReadableStreamDefaultController<Uint8Array>): void =>
        controller.enqueue(bytes('event: hello\ndata: {"id":5,"boot":"b1"}\n\n'));
      return new Response(new ReadableStream({ start, cancel: () => void log.push("let go") }));
    };
    const reports = new OutdoorsClient("http://x", { fetch, streamTimeoutMs: 30 }).follow({
      since: "-1h",
      maxReconnects: 0,
    });
    expect(await thrown(() => all(reports))).toMatchObject({ code: "stream_closed" });
    expect(log).toEqual(["/live", "let go", "/places", "/streams", "/visits", "/live", "let go"]);
  });

  it("a live stream that says bye is let go before the wait", async () => {
    const log: string[] = [];
    const fetch: FetchLike = async (input) => {
      if (!String(input).includes("/live")) return Response.json({ items: [], next: null });
      log.push("opened");
      const start = (controller: ReadableStreamDefaultController<Uint8Array>): void =>
        controller.enqueue(bytes("event: odd\ndata: {}\n\nevent: bye\ndata: {}\n\n"));
      return new Response(new ReadableStream({ start, cancel: () => void log.push("let go") }));
    };
    const sleep = async (): Promise<void> => void log.push("wait");
    expect(await new OutdoorsClient("http://x", { fetch, sleep }).live().take(2)).toHaveLength(2);
    expect(log).toEqual(["opened", "let go", "wait", "opened", "let go"]);
  });

  it("a live stream is let go before the wait, also when what is done with its events fails", async () => {
    // a gap makes follow read the history again; that read is refused (503, no retries): the stream breaks. The
    // next connection ends at once, and follow gives up
    const log: string[] = [];
    let opened = 0;
    const fetch: FetchLike = async (input) => {
      const path = new URL(String(input)).pathname.replace("/api/v3", "");
      if (path === "/visits") {
        log.push("history");
        return Response.json({ error: { code: "not_ready", message: "x", retry_ms: 1000 } }, { status: 503 });
      }
      if (path !== "/live") return Response.json({ items: [], next: null });
      log.push("opened");
      const hello = 'event: hello\ndata: {"id":5,"boot":"b1","time":"2026-12-03T06:00:00Z"}\n\n';
      const gap = opened++ === 0 ? 'event: gap\ndata: {"missed":3}\n\n' : null;
      const start = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
        controller.enqueue(bytes(`${hello}${gap ?? ""}`));
        if (gap === null) controller.close();
      };
      return new Response(new ReadableStream({ start, cancel: () => void log.push("let go") }), {
        headers: { "Content-Type": "text/event-stream" },
      });
    };
    const sleep = async (): Promise<void> => void log.push("wait");
    const client = new OutdoorsClient("http://x", { fetch, sleep, retries: 0, log: () => undefined });
    const error = await errorOf(() => all(client.follow({ maxReconnects: 1 })));
    expect(error.code).toBe("stream_closed");
    expect(log).toEqual(["opened", "history", "let go", "wait", "opened"]);
  });

  it("an answer that comes too late is let go", async () => {
    const late = deferred<Response>();
    const yard = new Yard("http://x", { fetch: () => late.promise, timeoutMs: 20, retries: 0 });
    expect((await errorOf(() => yard.about())).code).toBe("transport");
    const gone = deferred<unknown>();
    late.resolve(new Response(new ReadableStream({ cancel: (reason) => gone.resolve(reason ?? "cancelled") })));
    expect(await gone.promise).toBe("cancelled");
  });

  it("a reply that is given up is let go, even when its fetch does not listen to the signal", async () => {
    for (const status of [200, 404]) {
      const gone: string[] = [];
      const fetch: FetchLike = async () => {
        const start = (controller: ReadableStreamDefaultController<Uint8Array>): void => controller.enqueue(bytes("{"));
        return new Response(new ReadableStream({ start, cancel: () => void gone.push("a reply") }), { status });
      };
      const silent = new Yard("http://x", { fetch, timeoutMs: 20, retries: 0 });
      expect((await errorOf(() => silent.about())).status).toBe(status === 200 ? null : status);
      expect(gone).toHaveLength(1);
      const yard = new Yard("http://x", { fetch, retries: 0 });
      setTimeout(() => yard.close(), 20);
      expect((await errorOf(() => yard.about())).code).toBe("stream_closed");
      expect(gone).toHaveLength(2);
      if (status !== 200) continue;
      const controller = new AbortController();
      setTimeout(() => controller.abort("enough"), 20);
      const { signal } = controller;
      expect(await thrown(() => readRecording("http://files/x", { fetch, signal }))).toBe("enough");
      expect(gone).toHaveLength(3);
    }
  });

  it("an answer without a body, or one that cannot be let go, that comes too late", async () => {
    for (const reply of [
      new Response(null),
      new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("no")) })),
    ]) {
      const late = deferred<Response>();
      const yard = new Yard("http://x", { fetch: () => late.promise, timeoutMs: 5, retries: 0 });
      expect((await errorOf(() => yard.about())).code).toBe("transport");
      late.resolve(reply);
      await pause(5);
    }
  });
});

describe("stopping", () => {
  it("before anything is sent", async () => {
    const fake = yardUnit();
    const reason = new Error("enough");
    const signal = AbortSignal.abort(reason);
    const [yard, unit] = [yardOf(fake), clientOf(fake)];
    for (const work of [
      () => yard.about({ signal }),
      () => yard.visits({ signal }),
      () => yard.follow({ signal }).next(),
      () => unit.names({ signal }),
      () => unit.live({ signal }).take(1),
      () => unit.waitFor("stopped", { signal }),
      () => unit.save("/nowhere/x.ndjson", { signal }),
      () => unit.record("/nowhere/x.ndjson", { signal }),
      () => Replay.open("http://files/x", { signal, fetch: fake.fetch }),
    ]) {
      expect(await thrown(work)).toBe(reason);
    }
    expect(fake.requests).toEqual([]);
    const usual = await thrown(() => yard.about({ signal: AbortSignal.abort() }));
    expect((usual as Error).name).toBe("AbortError");
  });

  it("while a request is under way", async () => {
    const controller = new AbortController();
    const heard = deferred();
    const fetch: FetchLike = (_, init) => {
      const { signal } = init!;
      heard.resolve();
      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason as Error));
      });
    };
    const reason = new Error("enough");
    const asking = thrown(() => new Yard("http://x", { fetch }).about({ signal: controller.signal }));
    await heard.promise;
    controller.abort(reason);
    expect(await asking).toBe(reason);
  });

  it("while it waits to try again", async () => {
    const controller = new AbortController();
    const reason = new Error("enough");
    const fake = new FakeUnit();
    fake.fail("getRoot", { times: 9 });
    const sleep = (): Promise<void> => {
      controller.abort(reason);
      return new Promise(() => undefined); // it does not listen
    };
    expect(await thrown(() => yardOf(fake, { sleep }).about({ signal: controller.signal }))).toBe(reason);
    expect(fake.requests).toHaveLength(1);
  });

  it("the real wait stops at once", async () => {
    const controller = new AbortController();
    const fake = new FakeUnit();
    fake.fail("getRoot", { retryMs: 20_000 });
    const asking = thrown(() => yardOf(fake, { sleep: undefined }).about({ signal: controller.signal }));
    await pause(20);
    controller.abort(5);
    expect(await asking).toBe(5);
  });

  it("leaves nothing behind at the signal", async () => {
    const controller = new AbortController();
    const { signal } = controller;
    let listeners = 0;
    for (const [name, step] of [
      ["addEventListener", 1],
      ["removeEventListener", -1],
    ] as const) {
      const real = signal[name].bind(signal) as (...args: unknown[]) => void;
      signal[name] = (...args: unknown[]) => {
        listeners += step;
        real(...args);
      };
    }
    const fake = yardUnit({ stored: 60 });
    const yard = yardOf(fake);
    await yard.visits({ signal });
    await yard.visit("weighbridge-V000017", { signal });
    await errorOf(() => yard.visit("nothing", { signal }));
    await yard.watch("weighbridge", { signal }).take(2);
    expect(listeners).toBe(0);
  });

  it("leaves nothing behind at any signal inside, however long it goes on", async () => {
    const listened = vi.spyOn(EventTarget.prototype, "addEventListener");
    /** The most that listen to one signal now. */
    const most = (): number => {
      const signals = [...new Set(listened.mock.contexts)].filter((x) => x instanceof AbortSignal);
      return Math.max(...signals.map((signal) => getEventListeners(signal, "abort").length));
    };
    let n = 0;
    const fetch: FetchLike = async (input) => {
      n++;
      if (n % 5 === 0) throw new TypeError("fetch failed");
      if (n % 7 === 0) return new Response("{}", { status: 503 });
      if (!String(input).includes("/live")) {
        return Response.json({ items: [makeVisit(`v${n}`)], next: n < 60 ? `cursor ${n}` : null });
      }
      const said = [
        'event: hello\ndata: {"boot":"b","id":0}\n\n',
        ...Array<string>(20).fill("event: odd\ndata: {}\n\n"),
      ];
      const pull = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
        const next = said.shift();
        if (next === undefined) controller.error(new TypeError("terminated"));
        else controller.enqueue(bytes(next));
      };
      return new Response(new ReadableStream({ pull }, { highWaterMark: 0 }));
    };
    const log = (): void => undefined;
    const unit = new OutdoorsClient("http://x", { fetch, sleep: async () => undefined, log });
    const seen: number[] = [];
    try {
      for await (const visit of unit.visits()) {
        expect(visit.id).toBe(`v${n}`);
        seen.push(most());
      }
      expect(n).toBeGreaterThanOrEqual(60);
      const live = unit.live();
      for (let i = 0; i < 300; i++) {
        expect((await live.next()).done).toBe(false);
        seen.push(most());
      }
      await live.close();
      expect(Math.max(...seen)).toBe(1);
      expect(most()).toBe(0);
    } finally {
      listened.mockRestore();
    }
  });

  it("a client keeps nothing of what is over", async () => {
    const fake = yardUnit({ stored: 60 });
    const unit = clientOf(fake);
    const { wires } = (unit as unknown as { link: { wires: Set<unknown> } }).link;
    const open = unit.live();
    await open.next();
    expect(wires.size).toBe(1);
    await unit.api.getRoot();
    await errorOf(() => unit.api.getVisit("nothing"));
    expect(await all(unit.visits({ limit: 2 }))).toHaveLength(2);
    await unit.live({ since: "-1h" }).take(1);
    await everything(unit.live({ since: "-1h" }));
    expect(wires.size).toBe(1);
    await open.close();
    expect(wires.size).toBe(0);
  });
});

describe("the small parts", () => {
  it("a reason", () => {
    const signal = { aborted: true, reason: undefined } as unknown as AbortSignal; // an old runtime's
    expect(abortReason(signal)).toMatchObject({ name: "AbortError", message: "This operation was aborted" });
  });

  it("what is aborted already", async () => {
    const reason = new Error("enough");
    const late: number[] = [];
    const work = Promise.resolve(5);
    expect(await thrown(() => orAborted(work, AbortSignal.abort(reason), (n) => void late.push(n)))).toBe(reason);
    expect(late).toEqual([5]);
    const { signal } = new AbortController();
    await orAborted(work, signal, (n) => void late.push(n));
    expect(late).toEqual([5]);
    expect(await thrown(() => orAborted(Promise.reject(reason), signal))).toBe(reason);
    expect(getEventListeners(signal, "abort")).toEqual([]);
    expect(await thrown(() => orAborted(Promise.reject(reason), AbortSignal.abort("first")))).toBe("first");
  });

  it("waiting", async () => {
    expect(await thrown(() => pause(60_000, AbortSignal.abort("no")))).toBe("no");
    await pause(1);
    const controller = new AbortController();
    await pause(1, controller.signal);
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
    vi.useFakeTimers();
    try {
      const waiting = thrown(() => pause(60_000, controller.signal));
      controller.abort("now");
      expect(await waiting).toBe("now");
      expect(vi.getTimerCount()).toBe(0); // a timer would keep the program running
    } finally {
      vi.useRealTimers();
    }
  });

  it("a wait longer than a timer takes is the longest one, not one that comes at once", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    const controller = new AbortController();
    try {
      const waiting = thrown(() => pause(2 ** 40, controller.signal));
      expect(timer.mock.calls.at(-1)![1]).toBe(2 ** 31 - 1);
      controller.abort("enough");
      expect(await waiting).toBe("enough");
    } finally {
      timer.mockRestore();
    }
  });

  it("timers that are called off, or would come at once because they are too long", async () => {
    const longest = 2 ** 31 - 1; // what a timer takes; a longer one comes at once
    const said: string[] = [];
    vi.useFakeTimers();
    try {
      after(1, () => void said.push("soon"));
      after(1, () => void said.push("called off"))();
      after(longest, () => void said.push("in 25 days"));
      const stops = [longest + 1, Infinity, null].map((ms) => after(ms, () => void said.push("never")));
      expect(vi.getTimerCount()).toBe(2);
      await vi.advanceTimersByTimeAsync(longest - 1);
      expect(said).toEqual(["soon"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(said).toEqual(["soon", "in 25 days"]);
      for (const stop of stops) stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reply that is closed twice", async () => {
    let cancelled = 0;
    const body = new ReadableStream({ cancel: () => void cancelled++ });
    const incoming = await Incoming.open(async () => new Response(body), {
      what: "x",
      url: "http://x",
      headers: new Headers(),
      redirect: "manual",
      silenceMs: 1000,
      signal: new AbortController().signal,
    });
    incoming.close();
    incoming.close();
    await pause(1);
    expect(cancelled).toBe(1);
    expect((await thrown(() => incoming.read())) as Error).toMatchObject({ name: "AbortError" });
  });
});
