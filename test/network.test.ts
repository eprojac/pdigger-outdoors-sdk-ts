// The runtime's own `fetch` over real connections on this machine: what breaks, hangs or is cut on the way.
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { OutdoorsClient, Replay, VisitMessage, Yard, type ClientOptions } from "pdigger-outdoors-sdk";
import { FakeExhausted, type FakeUnit } from "pdigger-outdoors-sdk/testing";
import { VISIT, all, errorOf, inFolder, pause, pieces, text, yardUnit } from "./helpers/support.js";

type Answer = (request: IncomingMessage, reply: ServerResponse) => unknown;

/** A server on this machine, while something is done with its address. `open`: the requests that are not over yet. */
async function served(answer: Answer, work: (url: string, open: Set<string>) => Promise<void>): Promise<void> {
  const open = new Set<string>();
  const sockets = new Set<Socket>();
  const server = createServer((request, reply) => {
    open.add(request.url!);
    reply.on("close", () => open.delete(request.url!));
    void answer(request, reply);
  });
  server.on("connection", (socket) => sockets.add(socket));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, open);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}

/** A fake unit behind a server; every connection is cut after so many bytes of a live stream. */
function unitBehind(fake: FakeUnit, { cutAfter = Infinity }: { cutAfter?: number } = {}): Answer {
  return async (request, reply) => {
    const gone = new AbortController();
    reply.on("close", () => gone.abort());
    const headers = request.headers as Record<string, string>;
    const answer = await fake.fetch(`http://fake${request.url}`, { headers, signal: gone.signal });
    const live = answer.headers.get("Content-Type") === "text/event-stream";
    reply.writeHead(answer.status, Object.fromEntries(answer.headers));
    let left = live ? cutAfter : Infinity;
    try {
      for await (const piece of pieces(answer)) {
        reply.write(piece.subarray(0, left));
        left -= piece.length;
        if (left <= 0) break;
      }
      if (left > 0) reply.end();
      else setTimeout(() => reply.destroy(), 5); // what was written goes out first
    } catch (e) {
      if (!(e instanceof FakeExhausted) && !gone.signal.aborted) reply.destroy(e as Error); // nothing more comes
    }
  };
}

/** What something fails with. */
function errorLike(work: Promise<unknown>): Promise<string> {
  return work.then(() => "no error", String);
}

const quick: ClientOptions = { sleep: () => {}, seed: 1, log: () => {} };

describe("over real connections", () => {
  it("simple mode", () => {
    const fake = yardUnit();
    return served(unitBehind(fake), async (url, open) => {
      const yard = new Yard(url, quick);
      const replay = await Replay.open(new TextEncoder().encode(text("recordings", "yard-synthetic.ndjson")));
      expect((await yard.visits({ kind: "all" })).describe()).toBe((await replay.visits({ kind: "all" })).describe());
      expect((await yard.visit(VISIT)).describe()).toBe((await replay.visit(VISIT)).describe());
      expect((await yard.counts()).describe()).toBe((await replay.counts()).describe());
      expect((await yard.picture("cam-a")).jpeg.length).toBeGreaterThan(100);
      expect((await errorOf(() => yard.visit("x-V000001"))).code).toBe("not_found");
      expect((await yard.watch("weighbridge").take(1))[0]!.vehicles).toBe(1);
      const ended = (await replay.visits({ kind: "all", since: "-30m" })).filter((r) => r.state === "closed");
      const followed = await yard.follow({ kind: "all", since: "-30m" }).take(ended.length);
      expect(followed.map((r) => r.id).sort()).toEqual(ended.map((r) => r.id).sort());
      expect(ended.length).toBeGreaterThan(2);
      await inFolder(async (folder) => {
        const path = join(folder, "saved.ndjson.gz");
        await yard.save(path, { place: "weighbridge" });
        const saved = await Replay.open(path);
        expect((await saved.visits()).describe()).toBe((await yard.visits("weighbridge")).describe());
      });
      yard.close();
      await expect.poll(() => [fake.openStreams, open.size]).toEqual([0, 0]);
      expect((await errorOf(() => yard.places())).code).toBe("stream_closed");
    });
  });

  it("a line that is cut again and again loses nothing and gives nothing twice", () => {
    const fake = yardUnit();
    return served(unitBehind(fake, { cutAfter: 9000 }), async (url) => {
      const messages = await new OutdoorsClient(url, quick)
        .live({ since: "2026-10-01", kinds: "visit,event,alignment,stream" })
        .take(60);
      expect(messages.map((m) => m.id)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
      expect(fake.requests.filter((r) => r.operation === "live").length).toBeGreaterThan(4);
    });
  });

  it("frames over such a line", () => {
    const frames = text("frames", "cam-a.ndjson").trimEnd().split("\n");
    const fake = yardUnit({ frames: { "cam-a": frames.map((line) => JSON.parse(line)) }, storedFrames: 3 });
    return served(unitBehind(fake, { cutAfter: 3000 }), async (url) => {
      const unit = new OutdoorsClient(url, quick);
      const got = await unit.streams.frames("cam-a", { since: "2026-12-03T06:00:00Z" }).take(frames.length);
      expect(got.map((f) => f.g)).toEqual(frames.map((line) => (JSON.parse(line) as { g: number }).g));
      expect(fake.requests.filter((r) => r.operation === "streamFrames").length).toBeGreaterThan(1);
    });
  });

  it("leaving a loop closes the connection", () =>
    served(unitBehind(yardUnit()), async (url, open) => {
      const unit = new OutdoorsClient(url, quick);
      for await (const message of unit.live({ since: "-1h" })) {
        expect([...open].filter((path) => path.startsWith("/api/v3/live"))).toHaveLength(1);
        if (message instanceof VisitMessage) break;
      }
      await expect.poll(() => open.size).toBe(0);
    }));

  it("a signal ends a stream and a request", () =>
    served(
      (request, reply) => {
        if (!request.url!.startsWith("/api/v3/live")) return;
        reply.writeHead(200, { "Content-Type": "text/event-stream" }).write(": x\n\n");
      },
      async (url, open) => {
        const { api } = new OutdoorsClient(url, quick);
        for (const work of [
          (signal: AbortSignal): Promise<unknown> => all(api.live({ signal })),
          (signal: AbortSignal): Promise<unknown> => api.getRoot({ signal }),
        ]) {
          const stop = new AbortController();
          const end = errorLike(work(stop.signal));
          await expect.poll(() => open.size).toBe(1);
          stop.abort(new Error("enough"));
          expect(await end).toBe("Error: enough");
          await expect.poll(() => open.size).toBe(0);
        }
      },
    ));

  it("nobody answers", async () => {
    let url = "";
    await served(
      () => {},
      async (its) => void (url = its),
    );
    const error = await errorOf(() => new Yard(url, quick).about());
    expect(error).toMatchObject({ code: "transport", status: null, isRetryable: true });
    expect(error.message).toMatch(/^getRoot: TypeError: fetch failed/);
  });

  it("somebody does not go on", () =>
    served(
      (request, reply) => {
        if (request.url!.endsWith("/places")) reply.writeHead(200, { "Content-Type": "application/json" }).write("{");
      },
      async (url, open) => {
        const yard = new Yard(url, { ...quick, timeoutMs: 40, retries: 1 });
        for (const work of [() => yard.about(), () => yard.places()]) {
          expect(await errorOf(work)).toMatchObject({ code: "transport" });
        }
        await expect.poll(() => open.size).toBe(0);
      },
    ));

  it("a reply that is cut is asked for again", () => {
    let n = 0;
    const whole = JSON.stringify({ items: [{ id: "weighbridge" }] });
    return served(
      (_, reply) => {
        reply.writeHead(200, { "Content-Type": "application/json", "Content-Length": whole.length });
        if (n++ < 2) {
          reply.write(whole.slice(0, 9));
          setTimeout(() => reply.destroy(), 5);
        } else reply.end(whole);
      },
      async (url) => {
        expect((await new Yard(url, quick).places()).map((p) => p.id)).toEqual(["weighbridge"]);
        expect(n).toBe(3);
      },
    );
  });

  it("a reply that is packed", () =>
    served(
      (_, reply) => {
        reply.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip" });
        reply.end(gzipSync(JSON.stringify({ items: [{ id: "weighbridge" }] })));
      },
      async (url) => expect((await new Yard(url, quick).places())[0]!.id).toBe("weighbridge"),
    ));

  it("a reply that leads elsewhere is not followed; a recording's address is", () => {
    const answer: Answer = (request, reply) => {
      if (request.url === "/there") reply.end(text("recordings", "yard-synthetic.ndjson"));
      else reply.writeHead(302, { Location: "/there" }).end();
    };
    return served(answer, async (url) => {
      expect(await errorOf(() => new Yard(url, quick).places())).toMatchObject({ code: "decode", status: 302 });
      expect((await Replay.open(`${url}/here`)).messages).toHaveLength(72);
      expect((await Replay.open(new URL(`${url}/here`))).messages).toHaveLength(72);
    });
  });

  it("what is sent", () =>
    served(
      (request, reply) => {
        const { authorization, accept, "user-agent": agent, "x-more": more } = request.headers;
        reply.writeHead(200, { "Content-Type": "application/json" });
        reply.end(
          JSON.stringify({ name: [request.method, request.url, authorization, accept, agent, more].join(" ") }),
        );
      },
      async (url) => {
        const yard = new Yard(`${url}/behind/`, { ...quick, token: "secret", headers: { "X-More": "yes" } });
        const agent = "pdigger-outdoors-sdk-ts/0.1.0";
        expect((await yard.about()).raw.name).toBe(`GET /behind/api/v3/ Bearer secret application/json ${agent} yes`);
      },
    ));

  it("a slow line", () => {
    const body = text("recordings", "yard-synthetic.ndjson");
    return served(
      async (_, reply) => {
        for (let i = 0; i < body.length; i += 20_000) {
          reply.write(body.slice(i, i + 20_000));
          await pause(10);
        }
        reply.end();
      },
      async (url) => expect((await Replay.open(`${url}/x`)).messages).toHaveLength(72),
    );
  });
});
