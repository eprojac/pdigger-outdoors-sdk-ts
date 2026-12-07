# Start here

## What a unit is

A yard unit is a small computer in the yard. It looks at its cameras, finds vehicles and people, follows them, and keeps
a record. It also reads recordings that were made earlier. You ask it over HTTP; this SDK does that for you.

Six words are enough:

| Word | Meaning |
|---|---|
| Stream | One camera's view over time: a live camera, or a recording made earlier. |
| Place | One location. One or more streams see it. |
| Visit | One vehicle's or person's stay at a place, from first to last seen. |
| Event | Something that happened: arrived, stopped, crossed a gate, left. |
| Zone, gate | An area (the scale) and a line (the barrier) that someone marked at a place. |
| Alignment | How the cameras of a place are tied together. The unit works this out by itself. |

## Install

```sh
npm install https://github.com/eprojac/pdigger-outdoors-sdk-ts/releases/download/v0.1.0/pdigger-outdoors-sdk-0.1.0.tgz
```

It is not on npm: this installs the package attached to the GitHub release of version 0.1.0.

## Say where the unit is

```sh
export PDIGGER_OUTDOORS_URL=http://outdoors-orin.local:8130
```

This is also the address the SDK uses when nothing is said. Or give it in the program: `new Yard("http://my-unit:8130")`.

## Ask

```ts
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard();
console.log((await yard.about()).describe());
console.log((await yard.places()).describe());
console.log((await yard.streams()).describe());
```

```text
yard-unit (Yard unit), pdigger-outdoors 3.0.0, model outdoor-model-1
weighbridge (Weighbridge): 3 streams (cam-a, cam-b, cam-c), aligned, zones Scale and Queue, gate Barrier
loading-yard (Loading yard, 27 October): 1 stream (yard-a)
north-gate (North gate): 2 streams (gate-a, gate-b), still learning how they fit together, zone Apron, gates Way in and Way out
cam-a (Gatehouse): camera at weighbridge, live, 5.0 pictures a second, data 2026-12-03 05:00:00Z to 07:00:00Z, 12 visits
cam-b (Scale house): camera at weighbridge, live, 5.0 pictures a second, data 2026-12-03 05:00:00Z to 07:00:00Z, 9 visits
cam-c (Office roof): camera at weighbridge, no signal, data 2026-12-03 05:00:00Z to 07:00:00Z, 1 visit
yard-a (Loading yard): recording at loading-yard, stored, data 2026-10-27 05:59:06Z to 17:59:06Z, 4 visits, times are nominal
gate-a (North gate, left): camera at north-gate, live, 5.0 pictures a second, data 2026-12-03 05:00:00Z to 07:00:00Z, 2 visits
gate-b (North gate, right): recording at north-gate, being replayed, data 2026-12-03 05:00:00Z to 07:00:00Z, 0 visits
```

You now know the places and the streams, and which of them are live. All times are UTC; the `Z` at the end says so.

Every call gives a promise, so `await` it. The programs on these pages use `await` outside of functions. That works in a
module: a file that ends in `.mjs`, or any file of a package with `"type": "module"`.

## When it does not answer

Every problem with the unit is an `OutdoorsError` with a `code` that stays the same. Decide on the code, not on the words.
(A file that cannot be opened or written gives the error of Node, with a code such as `ENOENT`.)

```ts
import { isOutdoorsError } from "pdigger-outdoors-sdk";

try {
  await yard.visit("weighbridge-V999999");
} catch (error) {
  if (!isOutdoorsError(error)) throw error;
  console.log(error.code);
  console.log(String(error));
}
```

```text
not_found
HTTP 404 not_found: no visit 'weighbridge-V999999' (field visit)
```

| Code | What to do |
|---|---|
| `transport` | No reply. Is the address right, and is the unit on? The SDK has tried four times. |
| `not_ready` | The unit is starting. Wait a little. |
| `invalid_param` | Something you gave is wrong; `error.field` says what. |
| `not_found`, `no_data` | There is no such thing, or nothing is stored for that time. |
| `which_place` | The unit has several places. Name one. |
| `forbidden` | The unit does not answer your address or token. |

Next: [simple mode](01-simple-mode.md).
