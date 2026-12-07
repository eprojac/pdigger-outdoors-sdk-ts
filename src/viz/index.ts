/**
 * Views of a yard for a web page, drawn from the SDK's own results (no framework):
 *
 * - {@link OverlayCanvas}: a camera's picture with the unit's boxes (a 2-D canvas);
 * - {@link MapCanvas}: the place from above: zones, cameras and what they see, vehicles, people, trails (a 2-D canvas);
 * - {@link SceneView}: the place in 3-D (a three.js group; `three` is an optional peer dependency);
 * - {@link placedObjects}: what both draw of an answer: every vehicle in the unit's own shape, never two on one spot;
 * - {@link EventFeed}: visits coming and leaving, and the other events, as they happen (an HTML element);
 * - {@link attach}: keeps them current from a `Yard`, a `Replay` or an `OutdoorsClient`, at a moment or live.
 *
 * ```ts
 * import { OutdoorsClient } from "pdigger-outdoors-sdk";
 * import { EventFeed, MapCanvas, attach } from "pdigger-outdoors-sdk/viz";
 *
 * const map = new MapCanvas(document.querySelector("canvas")!);
 * const feed = new EventFeed(document.querySelector<HTMLElement>("#feed")!, { only: ["arrived", "left"] });
 * attach([map, feed], new OutdoorsClient(location.origin), { place: "weighbridge" });
 * ```
 *
 * @module
 */
export {
  APART_STEP_M,
  CROSS_M,
  OVERLAP,
  crossDepth,
  keptApart,
  overlapShare,
  placedObjects,
  type ApartRow,
  type Placed,
} from "./apart.js";
export { attach, type AttachOptions, type Attachment, type Moment, type View } from "./attach.js";
export { DEFAULT_PALETTE, cameraColors, focusColors, palette, type Focus, type Palette } from "./colors.js";
export { objectAt, type Context2DLike, type Rect, type Role, type Shape } from "./draw.js";
export type { CircleShape, ImageShape, LabelShape, LineShape, PolygonShape, TextShape } from "./draw.js";
export { EventFeed, type EventFeedOptions, type FeedItem } from "./feed.js";
export { MapCanvas, type MapCanvasOptions, type MapInput } from "./map.js";
export { OverlayCanvas, type OverlayCanvasOptions, type OverlayInput } from "./overlay.js";
export { areaOf, facts, fan, footprint, trailerFacts, type Area, type Footprint, type Point } from "./place.js";
export { SceneView, type CameraPreset, type SceneInput, type SceneLabel, type SceneViewOptions } from "./scene.js";
