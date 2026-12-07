/**
 * `SceneView`: a place in 3-D, as a three.js group: the ground with a grid, the zones, gates and cameras (a pole each,
 * and what it sees on the ground in its own colour), every vehicle in the unit's own shape (a box of its size turned to
 * its heading; an eight-sided block as wide as it is when its heading is not known), never two on one spot, every
 * person as a post, and where they have been. The chosen visits are in their colours. It only builds the scene graph:
 * it needs no WebGL, so it also runs in Node.
 *
 * The place's coordinates are x to the right, y up and z up from the ground; three.js has y up. The view's
 * {@link SceneView.group} holds a group `world` turned so that the place's `[x, y, z]` shows at three.js `[x, z, -y]`,
 * and everything inside it is built in the place's coordinates.
 *
 * @module
 */
import * as THREE from "three";
import type { Now, Place, Stream, YardObject } from "../models.js";
import { placedObjects, type Placed } from "./apart.js";
import { cameraColors, focusColors, palette, type Focus, type Palette } from "./colors.js";
import {
  REACH_M,
  areaOf,
  camerasAt,
  fan,
  gatesOf,
  inMetres,
  positionsOf,
  sizeOf,
  streamName,
  streamsById,
  typeWords,
  visitOf,
  within,
  zonesOf,
  type Area,
  type Point,
} from "./place.js";

/** Options of a {@link SceneView}. */
export interface SceneViewOptions {
  /** The part of the place to show (see `MapCanvasOptions.area`); what stands outside it is left out. */
  area?: Area | null;
  /** Metres between the lines of the grid (5; 0 for none). */
  grid?: number;
  /** How far each camera's view is drawn on the ground, in metres (10). */
  reach?: number;
  /** The label of a chosen visit's object in `labels()`; null for none. The default: its type in words. */
  label?: ((o: YardObject) => string | null) | null;
  colors?: Partial<Palette>;
}

/** What a scene is drawn with besides the place and what is there. */
export interface SceneInput {
  /** The chosen visits: in their colours, with a label. */
  focus?: Focus | null;
  /** Where objects have been, by object: points in the place's coordinates, oldest first. */
  trails?: ReadonlyMap<string, readonly Point[]> | null;
}

/** A name or a label of the scene, for a page to put an HTML label on. */
export interface SceneLabel {
  text: string;
  color: string;
  /** Where it goes, in the coordinates of {@link SceneView.group}: project it with the camera. */
  position: THREE.Vector3;
  /** What it names. */
  of: "zone" | "gate" | "camera" | "object";
  /** The zone's, gate's, camera's stream's or visit's id. */
  id: string;
}

/** Camera presets: `three`, a three-quarter view from the south; `top`, straight down with north up. */
export type CameraPreset = "three" | "top";

/** The place's `[x, y, z]` in three.js's axes. */
function toThree([x, y]: Point, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, z, -y);
}

/** What a camera is pointed at: the area, at least 1 m each way; 20 m around the middle without one. */
function viewed(area: Area | null): Area {
  if (area === null || !area.every((v) => Number.isFinite(v))) return [-10, -10, 10, 10];
  const [[x0, x1], [y0, y1]] = [wide(area[0], area[2]), wide(area[1], area[3])];
  return [x0, y0, x1, y1];
}

function wide(a: number, b: number): [number, number] {
  const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
  return hi - lo >= 1 ? [lo, hi] : [(lo + hi) / 2 - 0.5, (lo + hi) / 2 + 0.5];
}

/** Builds and updates a three.js scene graph of a place and what is there. */
export class SceneView {
  /** The root: add it to your `THREE.Scene`. */
  readonly group = new THREE.Group();
  /** Everything in the place's coordinates (z up), turned into three.js's axes. */
  readonly world = new THREE.Group();
  /** The ground and its grid. */
  readonly ground = new THREE.Group();
  readonly zones = new THREE.Group();
  readonly gates = new THREE.Group();
  /** A pole for each camera, and what it sees on the ground. */
  readonly cameras = new THREE.Group();
  /**
   * One group for each vehicle and person, named `object-{id}`: what the unit says is there, a vehicle in its own
   * shape, none over another (a vehicle left out at a moment has none then; see `placedObjects`).
   */
  readonly objects = new THREE.Group();
  /** One line for each object that has moved. */
  readonly trails = new THREE.Group();
  /** The colours in use. */
  readonly colors: Palette;
  /** The place shown. */
  place: Place | null = null;
  /** The part of the place shown; null until there is a place or something in it. */
  area: Area | null = null;
  /** The time of what is there, as shown last. */
  time: Date | null = null;
  private readonly options: SceneViewOptions;
  private streams = new Map<string, Stream>();
  private shownCameras = "";
  private focus = new Map<string, string>();
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly edges = new THREE.EdgesGeometry(this.box);
  /** A regular octagon 1 wide across its sides (corners at 22.5° + k · 45°), 1 high, its middle at 0. */
  private readonly octagon: THREE.ExtrudeGeometry;
  private readonly octagonEdges: THREE.EdgesGeometry;
  private readonly post = new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
  private readonly front: THREE.ShapeGeometry;
  private readonly materials = new Map<string, THREE.Material>();

  constructor(options: SceneViewOptions = {}) {
    this.options = options;
    this.colors = palette(options.colors);
    const tip = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(-1, 0.6), new THREE.Vector2(-1, -0.6)]);
    this.front = new THREE.ShapeGeometry(tip);
    this.post.rotateX(Math.PI / 2); // its axis along z, the place's up
    this.post.translate(0, 0, 0.5); // standing on the ground
    const r = 0.5 / Math.cos(Math.PI / 8);
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
      const a = ((2 * k + 1) * Math.PI) / 8;
      return new THREE.Vector2(r * Math.cos(a), r * Math.sin(a));
    });
    this.octagon = new THREE.ExtrudeGeometry(new THREE.Shape(corners), { depth: 1, bevelEnabled: false });
    this.octagon.translate(0, 0, -0.5); // its middle at 0, as the box's
    this.octagonEdges = new THREE.EdgesGeometry(this.octagon);
    for (const g of this.shared) g.userData.shared = true;
    this.group.name = "pdigger-outdoors-scene";
    this.world.name = "world";
    this.world.rotation.x = -Math.PI / 2;
    for (const [part, name] of [
      [this.ground, "ground"],
      [this.zones, "zones"],
      [this.gates, "gates"],
      [this.cameras, "cameras"],
      [this.trails, "trails"],
      [this.objects, "objects"],
    ] as const) {
      part.name = name;
      this.world.add(part);
    }
    this.group.add(this.world);
  }

  /** The geometries every object shares. */
  private get shared(): THREE.BufferGeometry[] {
    return [this.box, this.edges, this.post, this.front, this.octagon, this.octagonEdges];
  }

  /** The group of an object by its id, or undefined. */
  object(id: string): THREE.Group | undefined {
    return this.objects.getObjectByName(`object-${id}`) as THREE.Group | undefined;
  }

  /** How many vehicles and people are shown. */
  get objectCount(): number {
    return this.objects.children.length;
  }

  /** What `attach` gives: the place and its streams, what is there, the trails and the chosen visits. */
  show(moment: {
    place: Place | null;
    streams?: ReadonlyMap<string, Stream>;
    now: Now | null;
    focus?: Focus | null;
    trails?: ReadonlyMap<string, readonly Point[]> | null;
  }): void {
    if (moment.place !== this.place) this.setPlace(moment.place, moment.streams ?? null, moment.now?.time ?? null);
    this.update(moment.now, moment);
  }

  /** Builds the place: the ground, zones, gates and cameras (`streams` name the cameras and say which there were then). */
  setPlace(
    place: Place | null,
    streams: ReadonlyMap<string, Stream> | readonly Stream[] | null = null,
    time: Date | null = null,
  ): void {
    this.place = place;
    this.streams = streamsById(streams);
    this.area = this.options.area ?? areaOf(place, [], this.options.reach ?? REACH_M);
    for (const part of [this.ground, this.zones, this.gates]) clear(part);
    this.shownCameras = "\0";
    this.buildGround();
    const c = this.colors;
    for (const zone of zonesOf(place)) {
      const shape = new THREE.Shape(zone.polygon.map(([x, y]) => new THREE.Vector2(x, y)));
      const area = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.flat(c.zone, 1));
      area.position.z = 0.02;
      const edge = line(zone.polygon, 0.03, this.lineMaterial(c.zoneLine, 1), true);
      const part = new THREE.Group();
      part.name = `zone-${zone.id}`;
      part.add(area, edge);
      this.zones.add(part);
    }
    for (const gate of gatesOf(place)) {
      const part = new THREE.Group();
      part.name = `gate-${gate.id}`;
      part.add(line(gate.line, 0.05, this.lineMaterial(c.gate, 1), false));
      for (const [x, y] of gate.line.slice(0, 1).concat(gate.line.slice(-1))) {
        const post = new THREE.Mesh(this.post, this.solid(c.gate));
        post.position.set(x, y, 0);
        post.scale.set(0.16, 0.16, 1.2);
        part.add(post);
      }
      this.gates.add(part);
    }
    this.buildCameras(time);
  }

  /** Shows what is there (null: nothing), with the chosen visits and the trails. */
  update(now: Now | null, input: SceneInput = {}): void {
    this.time = now?.time ?? null;
    this.focus = focusColors(input.focus, this.colors);
    this.buildCameras(this.time);
    if (this.area === null) {
      this.area = areaOf(null, positionsOf(now));
      this.buildGround();
    }
    const area = this.area;
    const metres = inMetres(this.place);
    const keep = new Set<string>();
    for (const p of placedObjects(now, metres)) {
      if (area === null || !within(area, p.at)) continue;
      keep.add(p.object.id);
      this.placeObject(p, metres, area);
    }
    for (const child of [...this.objects.children]) {
      if (!keep.has(child.userData.id as string)) this.objects.remove(child);
    }
    clear(this.trails);
    const visits = new Map((now?.objects ?? []).map((o) => [o.id, visitOf(o)]));
    for (const [id, points] of input.trails ?? []) {
      if (points.length < 2) continue;
      const visit = visits.get(id) ?? id;
      const color = this.focus.get(visit);
      const trail = line(
        points,
        0.08,
        this.lineMaterial(color ?? this.colors.vehicle, color === undefined ? 0.5 : 1),
        false,
      );
      trail.name = `trail-${id}`;
      trail.userData = { id, visit };
      this.trails.add(trail);
    }
  }

  /** The names of the zones, gates and cameras, and the labels of the chosen visits' objects, where they go. */
  labels(): SceneLabel[] {
    const c = this.colors;
    const out: SceneLabel[] = [];
    for (const zone of zonesOf(this.place)) {
      const n = zone.polygon.length;
      const x = zone.polygon.reduce((sum, p) => sum + p[0], 0) / n;
      const y = zone.polygon.reduce((sum, p) => sum + p[1], 0) / n;
      out.push({ text: zone.name || zone.id, color: c.text, position: toThree([x, y], 0.1), of: "zone", id: zone.id });
    }
    for (const gate of gatesOf(this.place)) {
      const end = gate.line[0] as Point;
      out.push({ text: gate.name || gate.id, color: c.gate, position: toThree(end, 1.5), of: "gate", id: gate.id });
    }
    const tints = cameraColors(this.place, c);
    for (const part of this.cameras.children) {
      const { stream, top } = part.userData as { stream: string; top: THREE.Vector3 };
      const color = tints.get(stream) as string;
      out.push({ text: streamName(this.streams, stream), color, position: top.clone(), of: "camera", id: stream });
    }
    const label = this.options.label === undefined ? typeWords : this.options.label;
    for (const part of this.objects.children) {
      const { visit, object, top } = part.userData as { visit: string; object: YardObject; top: THREE.Vector3 };
      const color = this.focus.get(visit);
      const text = color === undefined || label === null ? null : label(object);
      if (text !== null) out.push({ text, color: color as string, position: top.clone(), of: "object", id: visit });
    }
    return out;
  }

  /**
   * Points a camera at the area: `three`, a three-quarter view from the south; `top`, straight down with north up. Both
   * keep the whole area and the cameras' heads in sight, as near as they can for the camera's field of view and shape,
   * in the middle of the picture. A camera whose canvas has no size or whose field of view is nothing stays as it is.
   */
  applyCamera(camera: THREE.PerspectiveCamera, preset: CameraPreset = "three"): void {
    const [x0, y0, x1, y1] = viewed(this.area);
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    const fits = Math.max((y1 - y0) / 2 / tan, (x1 - x0) / 2 / (tan * camera.aspect));
    // a canvas of no size (an aspect of 0, Infinity or NaN), or a field of view of nothing: nothing to fit
    if (!(camera.aspect > 0 && camera.aspect < Infinity && fits > 0 && fits < Infinity)) return;
    const top = preset === "top";
    const from = top ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0.25, -0.8, 0.62).normalize();
    const heads = this.cameras.children.map((part) => (part.userData as { top: THREE.Vector3 }).top);
    const seen = [...[x0, x1].flatMap((x) => [y0, y1].map((y) => toThree([x, y], 0))), ...heads];
    const shown = (): THREE.Vector3[] => seen.map((p) => p.clone().project(camera)); // -1 to 1 across the picture
    // a z beyond 1 either way: behind the camera, or nearer or farther than it sees
    const inSight = (q: THREE.Vector3): boolean => Math.abs(q.x) <= 0.96 && Math.abs(q.y) <= 0.96 && Math.abs(q.z) <= 1;
    camera.up.set(0, top ? 0 : 1, top ? -1 : 0);
    camera.near = Math.max(0.05, fits / 500);
    camera.far = fits * 30;
    camera.updateProjectionMatrix();
    let at: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
    const ground = Math.hypot(from.x, from.y); // 0 for the view straight down
    for (let round = 0; ; round++) {
      // the nearest distance at which everything is in sight
      let distance = fits / 2;
      for (; ; distance *= 1.03) {
        camera.position.copy(toThree([at[0] + from.x * distance, at[1] + from.y * distance], from.z * distance));
        camera.lookAt(toThree(at, 0));
        camera.updateMatrixWorld(true);
        if (shown().every(inSight) || distance > fits * 10) break;
      }
      if (ground === 0 || round === 2) break;
      // then what is seen in the middle of the picture: the point looked at moved along the ground, to it or from it
      const ys = shown().map((q) => q.y);
      const shift = (((Math.max(...ys) + Math.min(...ys)) / 2) * distance * tan) / from.z;
      at = [at[0] - (from.x / ground) * shift, at[1] - (from.y / ground) * shift];
    }
  }

  /** Frees every geometry and material, and empties the group. */
  dispose(): void {
    for (const part of [this.ground, this.zones, this.gates, this.cameras, this.trails, this.objects]) clear(part);
    for (const g of this.shared) g.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    this.world.clear();
    this.group.clear();
  }

  // ---- parts --------------------------------------------------------------------------------------------------------

  private buildGround(): void {
    clear(this.ground);
    if (this.area === null) return;
    const [x0, y0, x1, y1] = this.area;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), this.flat(this.colors.background, 1));
    plane.name = "ground-plane";
    plane.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0);
    this.ground.add(plane);
    const step = this.options.grid ?? 5;
    if (step <= 0 || !inMetres(this.place)) return;
    const points: number[] = [];
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) points.push(x, y0, 0.01, x, y1, 0.01);
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) points.push(x0, y, 0.01, x1, y, 0.01);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    const grid = new THREE.LineSegments(geometry, this.lineMaterial(this.colors.grid, 1));
    grid.name = "ground-grid";
    this.ground.add(grid);
  }

  /** The cameras there were at a time; built again only when they change. */
  private buildCameras(time: Date | null): void {
    const shown = camerasAt(this.place, this.streams, time);
    const key = shown.map((c) => c.stream).join("\n");
    if (key === this.shownCameras) return;
    this.shownCameras = key;
    clear(this.cameras);
    const tints = cameraColors(this.place, this.colors);
    const reach = this.options.reach ?? REACH_M;
    for (const camera of shown) {
      const color = tints.get(camera.stream) as string;
      const [x, y] = [camera.x as number, camera.y as number];
      const height = camera.height ?? 4;
      const part = new THREE.Group();
      part.name = `camera-${camera.stream}`;
      part.userData = { stream: camera.stream, top: toThree([x, y], height + 0.8) };
      const pole = new THREE.Mesh(this.post, this.solid(this.colors.dim));
      pole.position.set(x, y, 0);
      pole.scale.set(0.12, 0.12, height);
      const head = new THREE.Mesh(this.box, this.solid(color));
      head.position.set(x, y, height);
      head.rotation.z = ((camera.looksDeg ?? 0) * Math.PI) / 180;
      head.scale.set(0.6, 0.3, 0.3);
      const view = fan(camera, reach);
      const seen = new THREE.Mesh(
        new THREE.ShapeGeometry(new THREE.Shape(view.map(([vx, vy]) => new THREE.Vector2(vx, vy)))),
        this.flat(color, 0.18),
      );
      seen.position.z = 0.04;
      part.add(pole, head, seen);
      this.cameras.add(part);
    }
  }

  /**
   * Puts a vehicle (a box with its front marked; an eight-sided block when its heading is not known) or a person (a
   * post) where the unit says it is, or where it was moved out of another vehicle's way.
   */
  private placeObject(p: Placed, metres: boolean, area: Area): void {
    const { object: o, at } = p;
    const visit = visitOf(o);
    const color = this.focus.get(visit);
    const person = o.kind === "person" || !metres;
    const round = !person && o.headingDeg === null;
    const dot = (area[2] - area[0]) / 60;
    const [length, width, height] = metres ? sizeOf(o) : ([dot, dot, dot] as const);
    let part = this.object(o.id);
    if (part === undefined || part.userData.person !== person) {
      if (part !== undefined) this.objects.remove(part);
      part = this.makeObject(o.id, person);
    }
    const body = part.children[0] as THREE.Mesh;
    body.material = this.solid(color ?? (o.kind === "person" ? this.colors.person : this.colors.vehicle));
    body.scale.set(round ? width : length, width, height);
    const front = part.children[1] as THREE.Mesh | undefined;
    if (front !== undefined) {
      body.geometry = round ? this.octagon : this.box;
      (body.children[0] as THREE.LineSegments).geometry = round ? this.octagonEdges : this.edges;
      body.position.z = height / 2;
      front.visible = !round;
      front.position.set(length / 2, 0, height + 0.02);
      front.scale.set(Math.min(1, length / 3), width / 2, 1);
    }
    part.position.set(at[0], at[1], 0);
    part.rotation.z = ((o.headingDeg ?? 0) * Math.PI) / 180;
    part.userData = { id: o.id, visit, person, object: o, top: toThree(at, height + 0.6) };
  }

  private makeObject(id: string, person: boolean): THREE.Group {
    const part = new THREE.Group();
    part.name = `object-${id}`;
    if (person) part.add(new THREE.Mesh(this.post));
    else {
      const body = new THREE.Mesh(this.box);
      const edges = new THREE.LineSegments(this.edges, this.lineMaterial("#0b0f10", 0.6));
      body.add(edges);
      part.add(body, new THREE.Mesh(this.front, this.flat(this.colors.outline, 1)));
    }
    this.objects.add(part);
    return part;
  }

  private material(key: string, make: () => THREE.Material): THREE.Material {
    let m = this.materials.get(key);
    if (m === undefined) {
      m = make();
      this.materials.set(key, m);
    }
    return m;
  }

  /** A material that is not lit: the ground, zones and views look as their colours say. */
  private flat(color: string, opacity: number): THREE.Material {
    return this.material(`flat|${color}|${opacity}`, () => {
      const side = THREE.DoubleSide;
      return new THREE.MeshBasicMaterial({ color, side, transparent: opacity < 1, opacity, depthWrite: opacity === 1 });
    });
  }

  /** A lit material, for what stands. */
  private solid(color: string): THREE.Material {
    return this.material(`solid|${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.8 }));
  }

  private lineMaterial(color: string, opacity: number): THREE.LineBasicMaterial {
    return this.material(`line|${color}|${opacity}`, () => {
      return new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
    }) as THREE.LineBasicMaterial;
  }
}

/** A line through points of the place at a height. */
function line(points: readonly Point[], z: number, material: THREE.LineBasicMaterial, closed: boolean): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints(points.map(([x, y]) => new THREE.Vector3(x, y, z)));
  return closed ? new THREE.LineLoop(geometry, material) : new THREE.Line(geometry, material);
}

/** Empties a group, freeing the geometries made for its parts (the shared ones stay). */
function clear(part: THREE.Object3D): void {
  part.traverse((o) => {
    if (o === part) return;
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g !== undefined && g.userData.shared !== true) g.dispose();
  });
  part.clear();
}
