# pDigger Outdoors SDK for TypeScript

Ask a yard unit what is in the yard now, and what was there before.

A yard unit is a small computer with one or more cameras. It sees vehicles and people, follows them, and keeps a record:
when each one came and left, where it stopped, how full it was. Several cameras that see the same place give one record.
It is a record of what the unit saw: a vehicle that it lost and found again can be in it as two visits.
This SDK reads that record. It runs on Node 18 or newer and in browsers, and needs no other package (its views for a
web page need three.js).
It is an ES module: use `import`. A CommonJS program uses `await import("pdigger-outdoors-sdk")`, or `require` on Node 22.12
or newer.

```sh
npm install https://github.com/eprojac/pdigger-outdoors-sdk-ts/releases/download/v0.1.0/pdigger-outdoors-sdk-0.1.0.tgz
```

It is not on npm: this installs the package attached to the GitHub release of version 0.1.0.

## First steps

```ts
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard(); // PDIGGER_OUTDOORS_URL, or http://outdoors-orin.local:8130
console.log((await yard.now("weighbridge")).describe());
console.log((await yard.visit("weighbridge-V000017")).describe());
```

```text
weighbridge, 2026-12-03 07:00:00Z, live: 1 vehicle, 1 person
  semi-trailer weighbridge-V000027, standing for 7 min 38 s, on Scale, 25-50 % full, about 12 block trays, seen by cam-a and cam-b
  person weighbridge-P000005, standing for 50 s, seen by cam-b
semi-trailer weighbridge-V000017, 2026-12-03 05:31:20Z to 05:34:02Z (2 min 42 s), complete
  looks: white cab, silver body, 2 trailers
  load: 50-75 % full when it came, empty when it left (unloaded here, 81 % sure)
  stopped 1 min 58 s on Scale, whole vehicle on it
  on Queue for 7 s, no stop there
  crossed Barrier at 05:33:50Z (left to right)
  seen by 2 cameras: cam-a, cam-b
```

Every result says what it is in plain English (`describe()`) and as data (`toDict()`).

| Question | Call |
|---|---|
| What is there now? | `await yard.now("weighbridge")` |
| What was there at 10:30? | `await yard.at("2026-12-03T10:30:00Z", "weighbridge")` |
| Who came in the last two hours? | `await yard.visits({ last: "2h" })` |
| Who came that day? | `await yard.visits({ day: "2026-11-06" })` |
| Tell me of every visit as it ends | `for await (const report of yard.follow()) ...` |
| How many came and left, hour by hour? | `await yard.counts({ day: "2026-11-06" })` |
| What happened, event by event? | `await yard.events({ last: "1h" })` |
| Do the cameras agree? | `await yard.alignment("weighbridge")` |
| Show me | `await yard.picture("cam-a")` |
| Keep it in a file | `await yard.save("friday.ndjson.gz", { day: "2026-11-06" })` |

`yard.place("weighbridge")` and `yard.stream("cam-a")` have the same calls, narrowed to one place or one camera.

## Without a unit

A saved file answers the same questions.

```ts
import { Replay } from "pdigger-outdoors-sdk";

const replay = await Replay.open("yard.ndjson");
console.log(replay.describe());
const trucks = await replay.visits("weighbridge", { type: "semi_trailer" });
console.log(trucks.summary().describe());
```

```text
recording of yard-unit (Yard unit): 3 places, 6 streams, 72 messages, 19 visits, 2026-10-27 08:15:00Z to 2026-12-03 07:00:00Z
4 visits (4 vehicles), 2026-12-03 05:31:20Z to 06:52:00Z
3 finished (2 complete, 1 not complete), 1 still here
types: 4 semi-trailers
loads: 3 loaded, 1 not known
load changes: 1 unloaded here, 1 no change, 1 not known
stay: 4 min 50 s on average, 6 min 45 s at most (weighbridge-V000018)
stops: 4, 18 min 35 s in all (4 on Scale)
cameras: cam-a 4, cam-b 4, cam-c 1
places: weighbridge 4
not complete: 1 because its load could not be read
```

## Advanced mode

`OutdoorsClient` gives live messages, frames, raw packets and recordings, and has one method for each operation of the
API.

<!-- stored=66 -->
```ts
import { OutdoorsClient } from "pdigger-outdoors-sdk";

const unit = new OutdoorsClient();
for await (const message of unit.live({ place: "weighbridge", kinds: ["visit", "event"], since: "-20m" })) {
  console.log(message.describe());
}
```

```text
visit opened: forklift weighbridge-V000026, since 2026-12-03 06:40:00Z (1 s so far), still here
visit closed: forklift weighbridge-V000026, 2026-12-03 06:40:00Z to 06:40:59Z (1 min), complete
visit opened: semi-trailer weighbridge-V000027, since 2026-12-03 06:52:00Z (1 s so far), still here
visit opened: person weighbridge-P000005, since 2026-12-03 06:58:30Z (1 s so far), still here
visit closed: car weighbridge-V000021, 2026-12-03 06:05:00Z to 06:59:05Z (54 min 5 s), not complete
visit updated: person weighbridge-P000005, since 2026-12-03 06:58:30Z (1 min 25 s so far), still here
visit updated: semi-trailer weighbridge-V000027, since 2026-12-03 06:52:00Z (8 min so far), still here
```

When the connection breaks, it is opened again where it was: no message is missing and none comes twice.
When the unit itself no longer holds what came in between, a `gap` message says so. Leave the loop to stop, or give a
`signal` (an `AbortSignal`).

## Tests without a unit

```ts
import assert from "node:assert/strict";
import { Yard } from "pdigger-outdoors-sdk";
import { FakeUnit, makeVisit } from "pdigger-outdoors-sdk/testing";

const fake = new FakeUnit();
fake.closeVisit(makeVisit("weighbridge-V000001", { type: "car" }));
const yard = new Yard("http://fake", { fetch: fake.fetch });
assert.equal((await yard.visits())[0]?.type, "car");
```

## In a browser

A browser lets a page ask only the address the page came from. So put the unit and your page behind one web server, and
give that server's address: `new Yard(location.origin)`. A file that a user picks is read with
`Replay.open(new Uint8Array(await file.arrayBuffer()))`. Files are written (`save`, `record`) in Node only.

## Views for a web page

`pdigger-outdoors-sdk/viz` draws a place on a page, with no framework:

| View | What it shows | On |
|---|---|---|
| `OverlayCanvas` | a camera's picture with the unit's boxes; the chosen visits bold, with their facts | a 2-D canvas |
| `MapCanvas` | the place from above: zones, gates, cameras and what they see, vehicles, people, where they have been | a 2-D canvas |
| `SceneView` | the place in 3-D: the same, vehicles as boxes turned to their headings | a three.js group |
| `EventFeed` | visits coming and leaving, and the other events, as they happen | an HTML element |

`attach(views, unit)` keeps them current from a `Yard`, a `Replay` or an `OutdoorsClient`: at a moment, or now and on.
They need three.js (`npm install three`). [Views of a yard](docs/viz.md) has a page that shows all four, and the rest.

## Read on

| Page | What |
|---|---|
| [Start here](docs/tutorials/00-start-here.md) | the unit, its words, the first call |
| [Simple mode](docs/tutorials/01-simple-mode.md) | every call of `Yard` |
| [Advanced mode](docs/tutorials/02-advanced-mode.md) | the client for everything |
| [Live and history](docs/tutorials/03-live-and-history.md) | none missing and none twice; files |
| [Several cameras](docs/tutorials/04-several-cameras.md) | one record from several views |
| [Views of a yard](docs/viz.md) | `pdigger-outdoors-sdk/viz`, and a web page with all four views |
| [examples/](examples) | small programs to start from: `node examples/quickstart.ts` (Node 22.18 or newer) |
| [spec/SDK-DESIGN.md](spec/SDK-DESIGN.md) | the contract of all four languages |
| [TESTING.md](TESTING.md) | how it is tested |

Apache-2.0 licence. The same SDK exists in Python, Go and Rust, and writes the same words.
