# Several cameras

When several cameras see the same place, the unit ties them together by itself: it finds objects that two cameras see at
once and learns from them how the views fit, in space and in time. A truck that three cameras see at once is one visit.
A truck that all of them lose, or that they cannot tell from another one, can be told as two visits. Counts are then too
high.

## Do they agree?

```ts
import { Yard } from "pdigger-outdoors-sdk";

const yard = new Yard();
const alignment = await yard.alignment("weighbridge");
console.log(alignment.state);
console.log(alignment.describe());
```

```text
aligned
weighbridge: 3 cameras, aligned, measured against cam-a
  cam-b: aligned, typically 0.60 m apart (1.30 m before), 9 in 10 under 1.40 m, clock -0.14 s, 9 shared objects in 5 min 10 s
  cam-c: still learning, typically 2.35 m apart, clock difference not measurable, 1 shared object in 8 s
```

| State | Meaning |
|---|---|
| `single` | one camera, nothing to align |
| `learning` | the unit has not seen enough shared objects yet |
| `aligned` | the cameras agree |
| `weak` | they agree only roughly |
| `failed` | they do not agree, and the unit does not join them |
| `off` | this stream is not being aligned |

"Typically 0.60 m apart" is how far apart two cameras place the same object. `not measurable` for the clock means that
the traffic did not allow to tell a time difference from a shift in space.

```ts
for (const { stream, role, state, method, disagreement } of alignment.streams) {
  console.log(stream, role, state, method, disagreement?.after ?? null);
}
```

```text
cam-a reference aligned null null
cam-b member aligned calibrated 0.6
cam-c member learning calibrated 2.345
```

## Who saw a visit?

```ts
const report = await yard.visit("weighbridge-V000017");
for (const view of report.visit.cameras) {
  console.log(view.stream, view.start?.toISOString(), view.end?.toISOString(), view.share);
}
console.log((await yard.visits({ stream: "cam-c", complete: true })).describe());
```

```text
cam-a 2026-12-03T05:31:20.250Z 2026-12-03T05:33:58.250Z 0.97
cam-b 2026-12-03T05:31:31.250Z 2026-12-03T05:34:02.050Z 0.93
semi-trailer weighbridge-V000018, 2026-12-03 05:40:10Z to 05:46:55Z (6 min 45 s), complete
  looks: red cab, 1 trailer
  load: 75-100 % full (no change, 90 % sure)
  stopped 5 min 29 s on Scale, not the whole vehicle on it
  crossed Barrier at 05:46:33Z (left to right)
  seen by 3 cameras: cam-a, cam-b, cam-c
```

`share` is the part of the visit that this camera saw.

## What several cameras change in a report

| Code | Meaning | |
|---|---|---|
| `alignment` | a camera that saw it did not fit the others | a doubt: the visit is not complete |
| `mixed` | a track in it may have changed over to something else | a doubt |
| `split` | it and another one were told as one for a while | a doubt |
| `same_spot` | another visit was in the same spot at the same time: the two may be one | a doubt |
| `one_camera` | only one camera saw it where two should | a note |
| `merged` | two objects turned out to be one | a note |
| `stitched` | two stretches were joined by place and look | a note |
| `pieces` | near the camera it was boxed in pieces, and the pieces were joined to it | a note |

```ts
for (const { id, complete, doubts } of await yard.visits("weighbridge")) {
  if (doubts.length) console.log(id, complete, doubts.map((d) => d.code).join(", "));
}
```

```text
weighbridge-V000019 true one_camera
weighbridge-V000021 false first_seen_inside, type_not_sure, gap, stitched
weighbridge-V000022 false alignment, lost_inside
weighbridge-V000023 false type_not_sure, stream_ended
weighbridge-V000025 false merged, load_not_sure
weighbridge-V000027 false alignment, still_here
```

## When the alignment changes

<!-- stored=20 -->
```ts
for (const event of await yard.events({ kind: "aligned" })) {
  console.log(event.describe());
}
```

```text
2026-12-03 05:20:00Z weighbridge: cameras aligned
```

In advanced mode, `unit.live({ kinds: ["alignment"] })` tells of every change as it happens.
