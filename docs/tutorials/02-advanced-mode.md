# Advanced mode

Use `OutdoorsClient` for live messages, single cameras, raw data and recordings.

## Live messages

<!-- stored=63 -->
```ts
import { EventMessage, NowMessage, OutdoorsClient, VisitMessage } from "pdigger-outdoors-sdk";

const unit = new OutdoorsClient();
for await (const message of unit.live({ place: "weighbridge" })) {
  if (message instanceof VisitMessage) {
    console.log(message.change, message.visit.id);
  } else if (message instanceof EventMessage) {
    console.log(message.event.kind, message.event.visit);
  } else if (message instanceof NowMessage) {
    console.log(message.now.vehicles, "vehicles,", message.now.people, "people");
  }
}
```

```text
2 vehicles, 0 people
2 vehicles, 1 people
1 vehicles, 0 people
0 vehicles, 0 people
opened weighbridge-P000005
1 vehicles, 0 people
closed weighbridge-V000021
updated weighbridge-P000005
updated weighbridge-V000027
1 vehicles, 1 people
```

| Message | When |
|---|---|
| `VisitMessage` | a visit opened, changed, closed, or turned out to be part of another |
| `EventMessage` | something happened |
| `AlignmentMessage` | the cameras of a place fit together differently |
| `StreamMessage` | a stream came up, went down or changed |
| `NowMessage` | the newest picture of a place, about every second |
| `GapMessage` | the unit no longer holds messages you asked for |

`live` also takes `stream`, `kinds`, `since` (stored messages from then on come first) and `lastId` (the number of the
last message you have). When the connection ends, it is closed and opened again where it was; when the unit asks to wait
over 30 s first, its error is given at once.

## Wait for something

<!-- stored=20 -->
```ts
const left = await unit.waitFor("left", { place: "weighbridge", timeoutMs: 60_000 });
console.log(left.describe());
```

```text
2026-12-03 05:34:02Z weighbridge-V000017 left after 2 min 42 s
```

`waitFor` takes a kind of event, a kind of message, or a function that says whether a message fits.

## One camera

```ts
for await (const frame of unit.streams.frames("cam-a", { since: "2026-12-03T06:57:00Z", every: 1 })) {
  const seen = frame.objects.map((o) => `${o.label} ${o.mode}`).join(", ");
  console.log(frame.g, frame.time.toISOString().slice(11, 23), seen);
  if (frame.g > 26350) break;
}
for await (const packet of unit.streams.packets("cam-a", { since: "2026-12-03T06:57:03.5Z" })) {
  console.log(packet.schema, packet.g);
  break;
}
```

```text
26341 06:57:00.040 Semi + trailer(s) held
26346 06:57:01.040 Semi + trailer(s) observed
26351 06:57:02.040 Semi + trailer(s) observed, Person observed
om1l1 26359
```

Stored frames come first, then the live ones. When the connection breaks, the frames in between are read from the
unit's history. `every` is 0 (every frame) to 86400 seconds; anything else is `invalid_param` before anything is asked.

## Stop

Leave the loop (`break`, `return`, an error), and the connection is closed. A `signal` stops any call from outside:
`unit.live({ signal: AbortSignal.timeout(60_000) })` ends after a minute with a `TimeoutError`. A stream also has
`close()`, and `take(n)` for its next `n` items. `unit.close()` closes everything.

## Every operation

`unit.api` has one method for each operation of the unit's API, with typed results:

```ts
const page = await unit.api.listVisits({ place: "weighbridge", kind: "vehicle", limit: 2 });
console.log(page.items.map((v) => v.id), page.next !== null);
for await (const visit of unit.visits({ place: "weighbridge", complete: true, limit: 2 })) {
  console.log(visit.id, visit.type, visit.durationS); // all pages
}
const path = await unit.path("weighbridge-V000017");
console.log(path.units, path.points.map((p) => [p.x, p.y]));
```

```text
[ 'weighbridge-V000017', 'weighbridge-V000018' ] true
weighbridge-V000017 semi_trailer 161.8
weighbridge-P000003 human 64.4
m [ [ 0, 0 ], [ 1, 0 ] ]
```

Every object keeps what the unit sent in `raw`, with fields this SDK does not know.

## Record

```ts
const saved = await unit.record("live.ndjson", { messages: 5, since: "-1h" });
console.log(saved.describe());
```

```text
saved 5 messages to live.ndjson (now 3, event 1, visit 1)
```

`unit.record(path, { seconds: 60 })` records for a minute. Unlike `save`, it keeps the `now` pictures too.

## Several things at once

```ts
const places = await unit.api.listPlaces();
for (const now of await Promise.all(places.map((p) => unit.api.getNow(p.id)))) {
  console.log(now.place, now.vehicles);
}
```

```text
weighbridge 1
loading-yard 1
north-gate 0
```

## Options

`Yard` and `OutdoorsClient` take the same ones, after the address:

| Option | What |
|---|---|
| `token` | a bearer token, when a proxy in front of the unit asks for one |
| `timeoutMs` | the longest a request may take without any news (10000) |
| `streamTimeoutMs` | the longest a live stream may be silent before it is opened again (15000) |
| `retries` | how often a failed request is sent again (3) |
| `headers` | more headers to send |
| `fetch` | what sends the requests instead of the runtime's `fetch` |
| `log` | takes the SDK's notes: `(level, message) => ...`; without it, warnings go to the console |

Blanks and tabs at the ends of a token or a header's value are not sent, and a token of blanks is none. A header's name
is a token of RFC 9110 (letters, digits and ``!#$%&'*+-.^_`|~``), else `invalid_param`. `retries: Infinity` is no
retry, and a time limit that is `NaN` is the usual one.

Next: [live and history](03-live-and-history.md).
