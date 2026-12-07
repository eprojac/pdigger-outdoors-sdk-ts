// The viz example: attach() drives the four views of pdigger-outdoors-sdk/viz from a unit. index.html runs it in a
// browser, through serve.mjs; test/viz-example.test.ts runs it in Node on a fake unit, without WebGL.
import * as THREE from "three";
import { OutdoorsClient, Yard } from "pdigger-outdoors-sdk";
import { EventFeed, MapCanvas, OverlayCanvas, SceneView, attach } from "pdigger-outdoors-sdk/viz";

/**
 * @typedef {object} StartOptions
 * @property {string} [url] the unit's address (default: the page's own, whose server passes /api/v3 on to the unit)
 * @property {string} [place] the place (default: the unit's only one)
 * @property {string} [at] a moment, such as `2026-11-12T05:25:40Z` or `-10m`: shown once; without it: now, and on
 * @property {string[]} [focus] the chosen visits: bold, in their colours, with a label
 * @property {[number, number, number, number]} [area] the part of the place to show: x0, y0, x1, y1 in metres
 * @property {string} [stream] the camera of the overlay (default: the place's first)
 * @property {"three" | "top"} [camera] the 3-D view: three-quarter from the south (default), or straight down
 * @property {"advanced" | "simple"} [mode] `advanced` (default): an OutdoorsClient, whose cameras' frames give the boxes
 *   of any moment; `simple`: a Yard (the boxes of what is there now)
 * @property {number} [blur] blur the cameras' pictures by so many pixels (default 0: as they are)
 * @property {Document} [document] the page (default: the global document)
 * @property {boolean} [webgl] draw the 3-D view with WebGL (default true; false in tests)
 * @property {{ overlay?: object, map?: object }} [contexts] 2-D contexts to draw on instead of the canvases' (tests)
 * @property {object} [client] options of the SDK's client, such as `fetch` (tests: a fake unit's)
 */

/** @param {StartOptions} options */
export async function start(options = {}) {
  const doc = options.document ?? document;
  const status = doc.getElementById("status");
  const canvas = doc.getElementById("scene");
  const tags = doc.getElementById("labels");
  for (const id of ["overlay", "map", "scene"]) sharp(doc.getElementById(id));
  const renderer = options.webgl === false ? null : new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer?.setSize(canvas.width, canvas.height, false);
  const url = options.url ?? globalThis.location?.origin;

  // #region viz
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
  // #endregion viz
  return { unit, overlay, map, scene, feed, camera, renderer, shown };
}

/** The names of the scene's zones, gates and cameras and the labels of the chosen visits, where the camera sees them. */
export function label(scene, camera, layer) {
  const tags = scene.labels().map((l) => {
    const p = l.position.clone().project(camera); // -1 to 1 across the canvas
    const tag = layer.ownerDocument.createElement("span");
    tag.className = l.of;
    tag.textContent = l.text;
    tag.style.color = l.color;
    tag.style.left = `${((p.x + 1) / 2) * 100}%`;
    tag.style.top = `${((1 - p.y) / 2) * 100}%`;
    tag.hidden = ![p.x, p.y, p.z].every((v) => Math.abs(v) <= 1); // off the canvas; a z beyond 1: behind the camera
    return tag;
  });
  layer.replaceChildren(...tags);
}

/** The part of the place an address names (`x0,y0,x1,y1`, in metres); undefined for anything else: the place's own. */
export function areaOf(text) {
  const area = (text ?? "").split(",").map((v) => (v.trim() === "" ? NaN : Number(v)));
  const fine = area.length === 4 && area.every((v) => Number.isFinite(v)) && area[2] > area[0] && area[3] > area[1];
  return fine ? area : undefined;
}

/** A canvas with as many pixels as the screen shows of it (when the page is laid out: not in a test). */
function sharp(canvas) {
  const density = globalThis.devicePixelRatio ?? 1;
  if (canvas.clientWidth === 0) return;
  canvas.width = Math.round(canvas.clientWidth * density);
  canvas.height = Math.round(canvas.clientHeight * density);
}

/** A picture blurred so that nothing in it can be read, such as number plates and faces (in a browser). */
async function blurred(picture, pixels) {
  const bitmap = await createImageBitmap(new Blob([picture.jpeg], { type: "image/jpeg" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d");
  ctx.filter = `blur(${pixels}px)`;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}
