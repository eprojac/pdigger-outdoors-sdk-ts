// The viz example (examples/browser): the page's code on a fake unit, in Node without WebGL; its server, which serves
// this folder and passes /api/v3 on to a unit; and the code that docs/viz.md shows of it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { Window } from "happy-dom";
import { afterAll, describe, expect, it, vi } from "vitest";
import { areaOf, label, start } from "../examples/browser/app.js";
import { fileOf, serve, unitAddress } from "../examples/browser/serve.mjs";
import { RecordingContext } from "./helpers/context2d.js";
import { ROOT, deferred, frames, inFolder, yardUnit } from "./helpers/support.js";

const V27 = "weighbridge-V000027";

describe("the page", () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  afterAll(() => window.happyDOM.close());

  /** The page's elements, as index.html has them, without its scripts. */
  function page(): void {
    const html = readFileSync(join(ROOT, "examples", "browser", "index.html"), "utf8");
    document.body.innerHTML = /<body>([^]*)<\/body>/.exec(html)![1]!.replace(/<script[^]*?<\/script>/g, "");
  }

  /** The labels over the 3-D view: what they say, and whether they are in it. */
  function tags(): [string, string | null, boolean][] {
    const all = [...document.querySelectorAll("#labels span")] as HTMLElement[];
    for (const tag of all) {
      for (const at of [tag.style.left, tag.style.top]) expect(Math.abs(parseFloat(at) - 50)).toBeLessThanOrEqual(50);
    }
    return all.map((tag) => [tag.className, tag.textContent, tag.hidden]);
  }

  it("a moment, from a client: the camera's boxes, the place from above and in 3-D, with its labels", async () => {
    page();
    const fake = yardUnit({ frames: { "cam-a": frames() } });
    const [overlay, map] = [new RecordingContext(1280, 720), new RecordingContext(1280, 720)];
    const run = await start({
      url: "http://fake",
      place: "weighbridge",
      at: "2026-12-03T06:57:01Z",
      focus: [V27],
      document,
      webgl: false,
      contexts: { overlay: overlay.ctx, map: map.ctx },
      client: { fetch: fake.fetch, sleep: fake.time.sleep },
    });
    expect(run.shown.count).toBe(1);
    expect(run.renderer).toBeNull();
    expect(document.getElementById("status")!.textContent).toBe(
      "weighbridge, 2026-12-03 06:57:01Z, from history: 1 vehicle",
    );
    expect(overlay.texts()).toEqual(["semi-trailer · 25-50 % full · about 12 block trays"]); // from its frame
    expect(run.overlay.drawing.filter((s) => s.role === "box").map((s) => s.id)).toEqual([V27, V27]);
    const cameras = ["Gatehouse", "Scale house", "Office roof"]; // the names of the streams cam-a, cam-b and cam-c
    expect(map.texts()).toEqual(["Scale", "Queue", "Barrier", ...cameras, "semi-trailer", "10 m"]);
    expect(run.scene.objectCount).toBe(1);
    expect(tags()).toEqual([
      ["zone", "Scale", false],
      ["zone", "Queue", false],
      ["gate", "Barrier", false],
      ...cameras.map((name) => ["camera", name, false]),
      ["object", "semi-trailer", false],
    ]);
    expect(run.feed.size).toBe(0); // nothing happened in the 10 minutes before
  });

  it("a moment, from a yard, seen from above: what happened before it", async () => {
    page();
    const fake = yardUnit();
    const run = await start({
      url: "http://fake",
      place: "weighbridge",
      at: "2026-12-03T06:30:00Z",
      stream: "cam-b",
      camera: "top",
      mode: "simple",
      area: [-30, -20, 30, 20],
      document,
      webgl: false,
      contexts: { overlay: new RecordingContext().ctx, map: new RecordingContext().ctx },
      client: { fetch: fake.fetch, sleep: fake.time.sleep },
    });
    expect(run.map.area).toEqual([-30, -20, 30, 20]);
    expect(run.camera.up.toArray()).toEqual([0, 0, -1]);
    expect(run.overlay.stream).toBe("cam-b");
    expect(fake.requests.filter((r) => r.operation === "listStreamFrames")).toEqual([]);
    expect(run.feed.lines).toEqual([
      "2026-12-03 06:28:00Z weighbridge: cameras only roughly aligned",
      "2026-12-03 06:22:00Z weighbridge-V000022 lost from view after 12 min",
      "2026-12-03 06:20:29Z stream cam-c stopped (no picture for 10 s)",
    ]);
    expect(tags().filter(([of]) => of === "object")).toEqual([]);
  });

  it("a canvas of no size: the 3-D view is not aimed, its labels are hidden; so are labels behind the camera", async () => {
    page();
    const canvas = document.getElementById("scene") as HTMLCanvasElement;
    [canvas.width, canvas.height] = [0, 0];
    const fake = yardUnit();
    const run = await start({
      url: "http://fake",
      place: "weighbridge",
      at: "2026-12-03T06:57:01Z",
      document,
      webgl: false,
      contexts: { overlay: new RecordingContext().ctx, map: new RecordingContext().ctx },
      client: { fetch: fake.fetch, sleep: fake.time.sleep },
    });
    expect(run.shown.count).toBe(1);
    expect(run.camera.position.toArray()).toEqual([0, 0, 0]); // nothing to fit
    const layer = document.getElementById("labels")!;
    const hidden = (): boolean[] => [...layer.querySelectorAll("span")].map((tag) => tag.hidden);
    expect(hidden()).toEqual(Array<boolean>(6).fill(true)); // where they are is no number
    run.camera.aspect = 16 / 9;
    run.scene.applyCamera(run.camera);
    label(run.scene, run.camera, layer);
    expect(hidden()).toEqual(Array<boolean>(6).fill(false));
    run.camera.rotateY(Math.PI); // what it saw is behind it now, still within the canvas's edges
    run.camera.updateMatrixWorld();
    label(run.scene, run.camera, layer);
    expect(hidden()).toEqual(Array<boolean>(6).fill(true));
  });

  it("the part of the place the address names: four numbers that span something, else the place's own", () => {
    expect(areaOf("-30,-20,30,20")).toEqual([-30, -20, 30, 20]);
    expect(areaOf(" 1.5, 2 ,3,4")).toEqual([1.5, 2, 3, 4]);
    for (const other of [
      null,
      "",
      "0,0,10",
      "0,0,10,10,1",
      "5,5,5,5",
      "10,0,0,10",
      "a,b,c,d",
      "0,,10,10",
      "0,0,Infinity,1",
    ]) {
      expect(areaOf(other), String(other)).toBeUndefined();
    }
  });
});

describe("the server", () => {
  const port = (server: Server): number => (server.address() as AddressInfo).port;
  const close = (server: Server): Promise<void> => new Promise((done) => void server.close(() => done()));

  /** What a request of a raw path gets (the path as written: no dot segments taken out). */
  function get(server: Server, path: string, method = "GET"): Promise<{ status: number; type: string; body: Buffer }> {
    return new Promise((done, fail) => {
      const asked = request({ host: "127.0.0.1", port: port(server), path, method }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () =>
          done({ status: res.statusCode!, type: res.headers["content-type"] ?? "", body: Buffer.concat(parts) }),
        );
      });
      asked.on("error", fail);
      asked.end();
    });
  }

  /** Whether a request was cut off: no answer, or an answer that broke off. */
  function cutOff(server: Server, path: string): Promise<boolean> {
    return new Promise((done) => {
      const asked = request({ host: "127.0.0.1", port: port(server), path }, (res) => {
        res.on("error", () => done(true));
        res.on("end", () => done(!res.complete));
        res.resume();
      });
      asked.on("error", () => done(true));
      asked.end();
    });
  }

  it("reads the unit's address as the SDK reads it", () => {
    expect(unitAddress(" unit.example.test:8130/api/v3/ ")).toBe("http://unit.example.test:8130");
    expect(unitAddress("https://unit/api/v3")).toBe("https://unit");
    vi.stubEnv("PDIGGER_OUTDOORS_URL", "elsewhere:8130/");
    try {
      for (const none of [undefined, "", " \t"]) expect(unitAddress(none), `${none}`).toBe("http://elsewhere:8130");
      vi.stubEnv("PDIGGER_OUTDOORS_URL", " ");
      expect(unitAddress("")).toBe("http://outdoors-orin.local:8130");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("serves the files of this folder, and nothing outside it", async () => {
    expect(fileOf("/examples/browser/index.html")).toBe(join(ROOT, "examples", "browser", "index.html"));
    expect(fileOf("/dist/../src/index.ts")).toBe(join(ROOT, "src", "index.ts"));
    for (const outside of ["/../secret", "/a/../../b", "/..%2fsecret", "/%2e%2e/secret", "/%E0%A4%A"]) {
      expect(fileOf(outside), outside).toBeNull();
    }
    expect(fileOf(`/../${basename(ROOT)}-sibling/x`)).toBeNull(); // a sibling whose name starts like this folder's
    const server = (await serve({ port: 0, unit: "http://127.0.0.1:9" })) as Server;
    try {
      expect(await get(server, "/examples/browser/")).toMatchObject({ status: 200, type: "text/html; charset=utf-8" });
      expect((await get(server, "/examples/browser/app.js")).type).toBe("text/javascript; charset=utf-8");
      const html = await get(server, "/examples/browser"); // without the slash at its end: the page names its script from the root
      expect(html.type).toBe("text/html; charset=utf-8");
      const main = /<script type="module" src="([^"]+)"><\/script>/.exec(html.body.toString())![1]!;
      expect(main.startsWith("/")).toBe(true);
      expect((await get(server, main)).type).toBe("text/javascript; charset=utf-8");
      expect((await get(server, "/..%2f..%2fetc/passwd")).status).toBe(403);
      expect((await get(server, "/no/such/file")).status).toBe(404);
      const lost = await get(server, "/api/v3/places"); // nothing listens on that port
      expect(lost.status).toBe(502);
      expect(lost.body.toString()).toMatch(/^the unit does not answer: /);
    } finally {
      await close(server);
    }
  });

  it("passes /api/v3 on to the unit, and gives its answers back as they are", async () => {
    const fake = yardUnit();
    const unit = createServer((req, res) => {
      void (async () => {
        const answer = await fake.fetch(new Request(`http://fake${req.url}`, { headers: { accept: "x/y" } }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
      })();
    });
    await new Promise<void>((done) => void unit.listen(0, "127.0.0.1", () => done()));
    const server = (await serve({ port: 0, unit: `http://127.0.0.1:${port(unit)}/` })) as Server;
    try {
      const places = await get(server, "/api/v3/places");
      expect(places).toMatchObject({ status: 200, type: "application/json" });
      const ids = (JSON.parse(places.body.toString()) as { items: { id: string }[] }).items.map((p) => p.id);
      expect(ids).toEqual(["weighbridge", "loading-yard", "north-gate"]);
      const picture = await get(server, "/api/v3/streams/cam-a/picture");
      expect(picture.type).toBe("image/jpeg");
      expect([...picture.body.subarray(0, 2)]).toEqual([0xff, 0xd8]);
      expect((await get(server, "/api/v3/no-such-thing")).status).toBe(404);
      expect((await get(server, "/api/v3/places", "HEAD")).status).toBe(200);
      expect((await get(server, "/api/v3/places", "POST")).status).toBe(405);
      const asked = fake.requests.map((r) => [r.operation, r.path]);
      expect(asked.slice(0, 2)).toEqual([
        ["listPlaces", "/api/v3/places"],
        ["getStreamPicture", "/api/v3/streams/cam-a/picture"],
      ]);
      const short = (await serve({ port: 0, unit: ` 127.0.0.1:${port(unit)}/api/v3/ ` })) as Server; // as the SDK reads it
      try {
        expect(await get(short, "/api/v3/places")).toMatchObject({ status: 200, type: "application/json" });
      } finally {
        await close(short);
      }
    } finally {
      await close(server);
      await close(unit);
    }
  });

  it("a file that cannot be read after all: that answer is cut off, and the server goes on; HEAD: no file read", async () => {
    await inFolder(async (folder) => {
      mkdirSync(join(folder, "page", "index.html"), { recursive: true }); // a folder where the page's file is looked for
      writeFileSync(join(folder, "page", "notes.txt"), "notes");
      const server = (await serve({ port: 0, unit: "http://127.0.0.1:9", folder })) as Server;
      try {
        expect(await cutOff(server, "/page/")).toBe(true);
        expect(await get(server, "/page/notes.txt")).toMatchObject({ status: 200, body: Buffer.from("notes") });
        expect(await get(server, "/page/notes.txt", "HEAD")).toMatchObject({ status: 200, body: Buffer.alloc(0) });
        expect(fileOf("/page/notes.txt", folder)).toBe(join(folder, "page", "notes.txt"));
      } finally {
        await close(server);
      }
    });
  });

  it("a page that goes away before the unit answers is told nothing", async () => {
    const arrived = deferred();
    const unit = createServer(() => arrived.resolve()); // it never answers
    await new Promise<void>((done) => void unit.listen(0, "127.0.0.1", () => done()));
    const server = (await serve({ port: 0, unit: `http://127.0.0.1:${port(unit)}` })) as Server;
    const written: unknown[] = [];
    const after = deferred();
    server.on("request", (_req: IncomingMessage, res: ServerResponse) => {
      const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
      res.writeHead = (...args: unknown[]) => {
        written.push(args[0]);
        return writeHead(...args);
      };
      res.on("close", () => setTimeout(() => after.resolve(), 50)); // once the server has done what it does then
    });
    try {
      const asked = request({ host: "127.0.0.1", port: port(server), path: "/api/v3/live" });
      asked.on("error", () => undefined); // it is cut off: by this test
      asked.end();
      await arrived.promise;
      asked.destroy();
      await after.promise;
      expect(written).toEqual([]);
    } finally {
      unit.closeAllConnections();
      await close(server);
      await close(unit);
    }
  });
});

describe("docs/viz.md", () => {
  it("shows the example's code as it is", () => {
    const code = readFileSync(join(ROOT, "examples", "browser", "app.js"), "utf8");
    const lines = /\/\/ #region viz\n([^]*?)\n\s*\/\/ #endregion viz/.exec(code)![1]!.split("\n");
    const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
    const region = lines.map((l) => l.slice(indent)).join("\n");
    const page = readFileSync(join(ROOT, "docs", "viz.md"), "utf8");
    const shown = /<!-- the example: examples\/browser\/app\.js -->\n```js\n([^]*?)\n```\n/.exec(page)![1];
    expect(shown).toBe(region);
  });
});
