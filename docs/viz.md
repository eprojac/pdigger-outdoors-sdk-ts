# Views of a yard

`pdigger-outdoors-sdk/viz` draws what the SDK gives on a web page, with no framework: four views, and `attach`, which
keeps them current. Install three.js for it: `npm install three` (r150 or newer), and in a TypeScript project
`@types/three` too. The rest of the SDK needs neither.

| | What it shows | On |
|---|---|---|
| `OverlayCanvas` | a camera's picture with the unit's boxes: a thin box around everything it found, a bold one in their colours around the chosen visits, and on these a short label of the visit's facts (`semi-trailer · 25-50 % full`) | a 2-D canvas |
| `MapCanvas` | the place from above: its zones with their names, its gates, each camera as a dot with what it sees in its own colour, every vehicle in the unit's own shape (a rectangle of its size with a triangle at its front; an octagon as wide as it is when its heading is not known), never two on one spot, every person as a dot, where they have been, a grid and a scale bar | a 2-D canvas |
| `SceneView` | the place in 3-D: the ground, the zones, the gates, the cameras (a pole each, and what it sees on the ground), every vehicle as a box of its size turned to its heading (an eight-sided block when its heading is not known), never two on one spot, every person as a post, where they have been | a three.js `Group` |
| `EventFeed` | visits coming and leaving and the other events as they happen, in the SDK's words, newest on top; a chosen visit's line in its colour | an HTML element |
| `attach(views, source, options)` | gets what they show from a `Yard`, a `Replay` or an `OutdoorsClient`, and shows it: at a moment (`at`), once; else now, and on | |

The chosen visits (`focus`) look the same in all of them: bold, in their colours (teal, blue, orange, purple, yellow,
red, in turn), with a label.

## The example

[examples/browser](../examples/browser) shows the four views of a unit on one page:

```sh
npm run viz -- http://my-unit:8130
```

This builds the package and serves this folder on http://127.0.0.1:8140/examples/browser/ (`HOST`, `PORT`). The server
passes `/api/v3` on to the unit, because a browser lets a page ask only the address the page came from. It reads the
unit's address as the SDK does (`my-unit:8130` or `http://my-unit:8130/api/v3` too); without one (a blank one is none),
`PDIGGER_OUTDOORS_URL`, else http://outdoors-orin.local:8130. The page's address says what to show:
`?place=weighbridge&at=2026-11-12T05:25:40Z&focus=<visit>,<visit>&area=<x0>,<y0>,<x1>,<y1>&stream=<camera>` (an `area`
that is not four numbers spanning something: the whole place), and `camera=top` (the 3-D view from straight above),
`mode=simple` (a `Yard`, not an `OutdoorsClient`) or `blur=16` (the cameras' pictures blurred, so that no number plate
and no face can be read). Without `at` it shows what is there now, and goes on. The page imports the SDK and three.js
with an import map; in your own page a bundler finds them.

What the page does:

<!-- the example: examples/browser/app.js -->
```js
const unit = options.mode === "simple" ? new Yard(url, options.client) : new OutdoorsClient(url, options.client);
const overlay = new OverlayCanvas(options.contexts?.overlay ?? doc.getElementById("overlay"), {
  stream: options.stream, // a camera's picture, with a box around all the unit found in it
});
const map = new MapCanvas(options.contexts?.map ?? doc.getElementById("map"), { area: options.area }); // from above
const scene = new SceneView({ area: options.area }); // in 3-D: one THREE.Group
const feed = new EventFeed(doc.getElementById("feed"), { max: 300 }); // what happens, newest on top

const three = new THREE.Scene();
three.background = new THREE.Color("#0b0f10"); // darker than the ground
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-0.5, 2, 1);
three.add(new THREE.HemisphereLight(0xffffff, 0x3a4544, 1.8), sun, scene.group);
const camera = new THREE.PerspectiveCamera(40, canvas.width / canvas.height, 0.1, 2000);

const shown = attach([overlay, map, scene, feed], unit, {
  place: options.place,
  at: options.at,
  focus: options.focus,
  image: options.blur ? (picture) => blurred(picture, options.blur) : undefined,
  onUpdate: (moment) => {
    if (camera.userData.aimed === undefined) {
      scene.applyCamera(camera, options.camera ?? "three"); // once the place is known
      camera.userData.aimed = true;
    }
    renderer?.render(three, camera);
    label(scene, camera, tags); // the names and labels of the 3-D view, as HTML over it
    status.textContent = moment.now?.describe().split("\n")[0] ?? "";
  },
});
await shown.done;
```

The test of the example (`test/viz-example.test.ts`) runs this code in Node, on a fake unit, without WebGL.

## attach

`attach(views, source, options)` gets what the views show, and calls each view's `show(moment)`. A view of your own
needs only that method.

- At a moment (`at`: a time, or `"-10m"`) it asks once: what was there then; what was there every 2 s of the
  `trailS` seconds before it (20: the trails); the events of the `feedS` seconds before it (600, at most 200); and for
  each camera of the overlays (or of `streams`) its picture. In advanced mode it also asks for each camera's frame
  nearest to the moment: the boxes in its picture, which the unit's history of what was there does not keep. Then
  `done` resolves. Where the source has no data (`no_data`: before its first moment, in a gap, or a recording saved
  without events) the trail or the feed is shorter, or empty; the moment itself must be there.
- Without a moment it shows what is there now, and goes on as long as the source does. In simple mode (a `Yard` or a
  `Replay`) it follows `watch` (what is there, about once a second, with each camera's picture of that time) and
  `follow` (each visit as it ends). In advanced mode (an `OutdoorsClient`) it follows `live` (what is there, the visits
  and the events as they happen) and each camera's `frames` (at most one a second; `every` says otherwise, from 0 to
  86400 s, else `done` fails before anything is asked), each with its picture. A `Replay` ends when its recording does;
  a unit, when you call `stop()` or abort the `signal`.
- A moment (`Moment`) holds the place and its streams, what is there (`now`), the cameras' frames and pictures, the
  trails (by object: points, oldest first), what happened since the moment before (`news`) and the chosen visits.
- The other options: `place` (without it, the unit's only place), `kind` (`vehicle`, `person` or `all`; in advanced mode
  the live moments too), `focus`, `pictures: false` (none), `since` (without a moment: what happened since then comes
  first), `onUpdate` (after each moment), and `image`, which makes the unit's JPEG something a canvas draws:
  `createImageBitmap` where there is one, as in browsers (those bitmaps it closes itself: one that a newer picture
  replaced, once that is shown, and all on `stop()`, also after `done` has settled). Give your own to change the
  pictures, such as to blur them. Every moment's `now` knows what the zones and gates are called.
- What it gives back: `done` (settles when it ends; rejects when asking fails), `count`, the last `moment`,
  `setFocus(focus)` (shows the last moment again with other visits chosen) and `stop()`.

## The vehicles: the unit's shapes, never two on one spot

The map and the 3-D view draw each vehicle as the unit tells it, with the shape the unit checks its own answers with
(`footprint`):

- its length and width from `size_m`, along its heading (`heading_deg`, counter-clockwise from x);
- without `size_m`, its type's: a car (or no type) 4.5 by 1.8 m, a pickup 5.5 by 1.8, a straight truck 9 by 2.5, a
  semi-trailer 16.5 by 2.5, a UTV 3 by 2.5, a skid steer or a forklift 3.5 by 2.5, a tractor 5 by 2.5, other machinery 6
  by 2.5, a wheel loader 8 by 2.5, a rail wagon or a locomotive (or a type the SDK does not know) 9 by 2.5;
- without a heading, never a rectangle that points nowhere: a regular octagon around where it is, as wide as the
  vehicle, which is what it covers whichever way it lies.

They draw one answer of the unit at a time (`now`, `at`, a live `now` message): a vehicle that is not in an answer is
not drawn then, and nothing is drawn between two answers. And before they draw, they check what they would draw
(`placedObjects`), as the unit checks its answers: two vehicles cannot both be where their shapes overlap by more than a
quarter of the smaller one (`OVERLAP`), or where they cross more than 0.75 m deep (`CROSS_M`). How deep two shapes cross
is their separating-axis depth (`crossDepth`): over the normals of the edges of both, the least that their shadows on a
normal overlap. Two semi-trailers that cross in a '+' share only 0.15 of the smaller one, but they cross 2.5 m deep; two
cars in a 'V', and two vehicles end to end, are caught the same way. Of two such, the one not seen at that moment is
left out; of two seen alike, the less sure one (seen by fewer cameras), or, when both are seen, it is moved out of the
other's way by 0.4 m at most (`APART_STEP_M`), until they overlap and cross no more than that. What is still on one
spot after four rounds of moving is left out (the less seen or sure one). A unit that keeps this rule itself has its
answers drawn as they are; an older one has no two vehicles drawn on one spot either.
`overlapShare`, `crossDepth` and `keptApart` are the rule, for a view of your own. In a place whose coordinates are not
metres nothing is weighed, as at the unit.

A visit's label says each trailer's load when the unit tells it (`load.perTrailer`): `semi-trailer · 2 trailers · front
50-75 % full, rear not visible`, or `both 75-100 % full` when they are alike (`trailerFacts`).

## The 2-D views

- A view takes a canvas, or a 2-D context (an `OffscreenCanvas`'s, say). It draws to the canvas's size; `scale` makes
  lines and words larger or smaller (1 is right for a map 1000 pixels wide and an overlay 1280 pixels wide).
- `draw(...)` gives what it drew: a list of shapes in pixels (`drawing` keeps the last one), each with what it stands
  for (`role`) and what it is of (`id`: a visit, a zone, a gate or a camera). `objectAt(x, y)` is the visit drawn on
  top at a point of the canvas: for a page that reacts to a click.
- The map shows the place in its own coordinates: metres, x to the right, y up, a heading counter-clockwise from x.
  `area: [x0, y0, x1, y1]` is the part it shows; without it, the zones, the gates and the cameras with what they see,
  and 8 m around them. A camera's view is drawn 10 m far (`reach`); a stored camera only at the times its recording
  holds. Names and labels go where they cover least; `names: false` leaves the names out, `label` changes or leaves out
  the labels (the type of a vehicle in words, such as `semi-trailer`). A place whose coordinates are not metres has
  dots, no grid and no scale bar, and its vehicles are not weighed against each other.
- The overlay draws a frame of its camera (advanced mode), else the boxes that what is there now has of it. The label of
  a box is `facts()` of the visit: its type, trailers, load and cargo, or of a person the vest and the hat.
- `colors` replaces some of the colours (`palette()`, `DEFAULT_PALETTE`): those of the SDK's presentation. The cameras
  of a place have one each, in turn: blue, orange, purple, yellow, red, teal.

## SceneView

- It builds a three.js scene graph and needs no WebGL: it runs in Node too. Put `view.group` in your `THREE.Scene`,
  with some light.
- The place's `[x, y, z]` (z up) is three.js's `[x, z, -y]` (y up): `group` holds a group `world`, turned, and all in
  it is in the place's coordinates.
- `setPlace(place, streams)` builds the ground, the zones, the gates and the cameras; `update(now, { focus, trails })`
  shows what is there, and keeps each object's group (`object(id)`) from one moment to the next. Only what is in the
  area is shown (`area`, as the map's).
- `labels()` says where the names of the zones, the gates and the cameras and the labels of the chosen visits go: in
  the group's coordinates, to project with the camera and put HTML there (the example does).
- `applyCamera(camera, "three" | "top")` points a `PerspectiveCamera` at the area: a three-quarter view from the south,
  or straight down with north up, as near as everything fits, in the middle of the picture. It leaves a camera as it is
  when its canvas has no size (an aspect of 0, `Infinity` or `NaN`) or its field of view is nothing: call it again once
  the canvas has a size. `dispose()` frees what it made.

## EventFeed

- Each line is the SDK's `describe()` of an event, a live message or a visit, in a `div` with the class
  `pdigger-feed-line` and `data-kind` (`event`, `visit` or a kind of message), `data-what` (the kind of event, or what
  changed of the visit) and `data-visit`. A line of a chosen visit has a bar in its colour.
- `only` keeps some kinds (such as `["arrived", "left"]`), `skip` leaves some out (`updated` and `now`, unless you say
  otherwise or give `only`), `max` is how many lines it keeps (200). `add(item, color)` adds a line of your own.
