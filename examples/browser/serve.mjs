// The viz example's server: this package's folder, and /api/v3 passed on to a unit, as a page may ask only its own
// server. `npm run build && node examples/browser/serve.mjs [the unit's address]`; HOST, PORT; open what it prints.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
};
/** What a request to the unit takes with it, and what of its answer comes back. */
const ASKS = ["accept", "authorization", "last-event-id", "user-agent"];
const DROPS = ["connection", "content-encoding", "content-length", "keep-alive", "transfer-encoding"];

/**
 * Serves a folder (this package's) and passes /api/v3 on to `unit`; resolves with the server once it listens.
 * @param {{ port?: number, host?: string, unit?: string, folder?: string }} [options]
 */
export function serve({
  port = Number(process.env.PORT ?? "8140"),
  host = process.env.HOST ?? "127.0.0.1",
  unit,
  folder = root,
} = {}) {
  const base = unitAddress(unit);
  const server = createServer((req, res) => {
    const { pathname, search } = new URL(req.url ?? "/", "http://localhost");
    const api = pathname === "/api/v3" || pathname.startsWith("/api/v3/");
    if (api) void pass(req, res, `${base}${pathname}${search}`);
    else file(fileOf(pathname, folder), req, res);
  });
  return new Promise((done) => server.listen(port, host, () => done(server)));
}

/** The unit's address as the SDK reads it: given, else PDIGGER_OUTDOORS_URL, else the usual one (blank: none). */
export function unitAddress(given) {
  const said = given?.trim() || process.env.PDIGGER_OUTDOORS_URL?.trim() || "http://outdoors-orin.local:8130";
  return (said.includes("://") ? said : `http://${said}`).replace(/\/+$/, "").replace(/\/api\/v3$/, "");
}

/** The file of a request path inside a folder, or null for one outside it (`..`, an encoded separator, a sibling). */
export function fileOf(pathname, folder = root) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null; // a malformed escape
  }
  const found = resolve(folder, `.${path}`);
  const rel = relative(folder, found);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : found;
}

function file(found, req, res) {
  if (found === null) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (statSync(found).isDirectory()) found = join(found, "index.html");
    const size = statSync(found).size;
    res.writeHead(200, { "Content-Type": types[extname(found)] ?? "application/octet-stream", "Content-Length": size });
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
    return;
  }
  if (req.method === "HEAD") res.end();
  else
    createReadStream(found)
      .on("error", () => res.destroy())
      .pipe(res); // a file that cannot be read after all
}

/** Asks the unit what the page asks, and gives its answer back as it comes (a live stream too). */
async function pass(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const headers = Object.fromEntries(ASKS.filter((name) => req.headers[name]).map((name) => [name, req.headers[name]]));
  let answer;
  try {
    answer = await fetch(url, { method: req.method, headers, signal: gone.signal });
  } catch (e) {
    if (gone.signal.aborted) return; // the page went away: nobody to tell
    res.writeHead(502, { "Content-Type": "text/plain" }).end(`the unit does not answer: ${e.cause?.code ?? e.message}`);
    return;
  }
  const kept = [...answer.headers].filter(([name]) => !DROPS.includes(name));
  res.writeHead(answer.status, Object.fromEntries(kept));
  if (answer.body === null) res.end();
  else
    Readable.fromWeb(answer.body)
      .on("error", () => res.destroy())
      .pipe(res);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await serve({ unit: process.argv[2] });
  const { address, port } = server.address();
  console.log(`views of a yard: http://${address}:${port}/examples/browser/`);
}
