/** The views of pdigger-outdoors-sdk/viz, for a browser project (see core.ts); not for the one in Node, which has no DOM. */
import * as THREE from "three";
import { OutdoorsClient, Yard, type Now, type Place } from "pdigger-outdoors-sdk";
import {
  DEFAULT_PALETTE,
  EventFeed,
  MapCanvas,
  OverlayCanvas,
  SceneView,
  attach,
  facts,
  palette,
  type Attachment,
  type Moment,
  type SceneLabel,
  type Shape,
  type View,
} from "pdigger-outdoors-sdk/viz";

export interface Page {
  overlay: HTMLCanvasElement;
  map: HTMLCanvasElement;
  feed: HTMLElement;
}

/** All four views of a unit, and one of your own. */
export function show(url: string, page: Page, scene: THREE.Scene): Attachment {
  const view = new SceneView({ area: [-20, -20, 20, 20], label: (o) => o.type });
  scene.add(view.group);
  const mine: View = { show: (moment: Moment) => console.log(moment.now?.describe() ?? "", moment.trails.size) };
  const views = [
    new OverlayCanvas(page.overlay, { stream: "cam-a", label: facts }),
    new MapCanvas(page.map, { grid: 10, colors: { vehicle: DEFAULT_PALETTE.dim } }),
    view,
    new EventFeed(page.feed, { only: ["arrived", "left"] }),
    mine,
  ];
  return attach(views, new OutdoorsClient(url), { place: "weighbridge", focus: ["weighbridge-V000017"], at: "-5m" });
}

/** What is under the pointer of a map drawn on a canvas off the page. */
export function under(place: Place, now: Now, x: number, y: number): string | null {
  const map = new MapCanvas(new OffscreenCanvas(960, 540), { colors: palette({ text: "#ffffff" }) });
  const shapes: Shape[] = map.draw(place, now, { focus: { "weighbridge-V000017": "#ff0000" } });
  return shapes.length > 1 ? map.objectAt(x, y) : null;
}

/** Where the names go in a three.js picture of what a yard has now. */
export async function labels(yard: Yard, camera: THREE.PerspectiveCamera): Promise<SceneLabel[]> {
  const view = new SceneView();
  view.setPlace((await yard.places()).find((p) => p.id === "weighbridge") ?? null, await yard.streams());
  view.update(await yard.now("weighbridge"), { focus: ["weighbridge-V000017"] });
  view.applyCamera(camera, "top");
  const shown = view.labels();
  view.dispose();
  return shown;
}

/** The boxes of a camera's frame on a 2-D context of its own. */
export function boxes(ctx: OffscreenCanvasRenderingContext2D, now: Now): number {
  return new OverlayCanvas(ctx, { stream: "cam-a" }).draw(now, { focus: ["weighbridge-V000017"] }).length;
}
