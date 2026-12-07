// A check of the built package (dist/, imported by its name) on the runtime in use: Node 18, the oldest one, where the
// tools of the tests do not run, or Deno or Bun. Every recording gives its golden files, and a fake unit answers. No
// network.
//
//   npm run build && node scripts/smoke.mjs
//   deno run --allow-read --allow-env scripts/smoke.mjs
//   bun scripts/smoke.mjs
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as sdk from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";
import { goldens } from "./goldens.mjs";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
let failed = 0;

function check(what, ok) {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
}

/** The same JSON, whatever the order of the keys. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort()
      .map(([key, v]) => [key, sorted(v)]),
  );
}

for (const recording of readdirSync(`${FIXTURES}recordings`).sort()) {
  const folder = recording.replace(/(\.ndjson)?(\.gz)?$/, "");
  const made = await goldens(sdk, await sdk.Replay.open(`${FIXTURES}recordings/${recording}`));
  const same = Object.entries(made).filter(([name, value]) => {
    const golden = readFileSync(`${FIXTURES}golden/${folder}/${name}`, "utf8");
    return name.endsWith(".txt")
      ? value === golden
      : JSON.stringify(sorted(value)) === JSON.stringify(sorted(JSON.parse(golden)));
  });
  check(
    `${recording}: ${same.length} of ${Object.keys(made).length} golden files`,
    same.length === Object.keys(made).length,
  );
}

const fake = await FakeUnit.open(`${FIXTURES}recordings/yard-synthetic.ndjson`);
const yard = new sdk.Yard("http://fake", { fetch: fake.fetch });
const replay = await sdk.Replay.open(`${FIXTURES}recordings/yard-synthetic.ndjson`);
check("a unit and a recording say the same", (await yard.visits()).describe() === (await replay.visits()).describe());
fake.closeVisit(makeVisit("weighbridge-V000099", { start: "2026-12-03T06:59:00Z", end: "2026-12-03T06:59:30Z" }));
const [report] = await yard.follow({ since: "-1m" }).take(1);
check(`followed: ${report.describe().split("\n")[0]}`, report.id === "weighbridge-V000021");
const message = await new sdk.OutdoorsClient("http://fake", { fetch: fake.fetch }).waitFor("visit", { since: "-1m" });
check(`waited for: ${message.describe()}`, message instanceof sdk.VisitMessage);
await views();
yard.close();

/** The views, where three.js is there: what the fake unit has now, from above and in 3-D. */
async function views() {
  let viz;
  try {
    viz = await import("pdigger-outdoors-sdk/viz");
  } catch (e) {
    console.log(`the views are not checked: ${String(e).split("\n")[0]}`);
    return;
  }
  const ctx = new Proxy(
    {},
    {
      get: (_, name) =>
        name === "canvas"
          ? { width: 960, height: 540 }
          : name === "measureText"
            ? (text) => ({ width: text.length * 7 })
            : () => {},
      set: () => true,
    },
  );
  const place = (await yard.places()).find((p) => p.id === "weighbridge");
  const now = await yard.now("weighbridge");
  const shapes = new viz.MapCanvas(ctx).draw(place, now, { focus: ["weighbridge-V000027"] });
  const scene = new viz.SceneView();
  scene.setPlace(place);
  scene.update(now);
  const drawn = shapes.filter((s) => s.role === "vehicle").map((s) => s.id);
  check(
    `views: ${drawn.join(", ")} from above, ${scene.objectCount} in 3-D`,
    drawn.length === 1 && scene.objectCount === 2,
  );
  scene.dispose();
}

const runtime = globalThis.Deno
  ? `Deno ${globalThis.Deno.version.deno}`
  : globalThis.Bun
    ? `Bun ${globalThis.Bun.version}`
    : `Node ${process.versions.node}`;
console.log(`pdigger-outdoors-sdk ${sdk.VERSION} on ${runtime}: ${failed === 0 ? "ok" : `${failed} failed`}`);
process.exitCode = failed === 0 ? 0 : 1;
