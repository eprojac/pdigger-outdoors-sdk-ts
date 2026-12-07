/**
 * The colours of the views: those of the pictures of the SDK's presentation. The chosen visits and the cameras of a place
 * each get a colour of their own, given in turn.
 *
 * @module
 */
import type { Place } from "../models.js";

/** The colours every view reads. */
export interface Palette {
  /** Behind the map and the 3-D scene, and behind the boxes when there is no picture. */
  background: string;
  /** The map's grid. */
  grid: string;
  /** Names and labels. */
  text: string;
  /** The scale bar, and a line of the feed that has no colour of its own. */
  dim: string;
  /** A zone's area. */
  zone: string;
  /** A zone's edge. */
  zoneLine: string;
  /** A gate's line. */
  gate: string;
  /** A vehicle that is not chosen. */
  vehicle: string;
  /** A person who is not chosen. */
  person: string;
  /** The thin box of everything the unit found in a camera's picture. */
  box: string;
  /** Behind a name or a label. */
  label: string;
  /** A vehicle's outline and the mark of its front. */
  outline: string;
  /** The colours of the chosen visits, given in turn: teal, blue, orange, purple, yellow, red. */
  focus: readonly string[];
  /** The colours of a place's cameras, in the order the place lists them: blue, orange, purple, yellow, red, teal. */
  cameras: readonly string[];
}

const TEAL = "#26b292";
const BLUE = "#3fa9de";
const ORANGE = "#f09452";
const PURPLE = "#9670de";
const YELLOW = "#e9c46a";
const RED = "#e25642";

/** The colours of the SDK's presentation. */
export const DEFAULT_PALETTE: Readonly<Palette> = Object.freeze({
  background: "#141a1a",
  grid: "#222a2a",
  text: "#dce1dc",
  dim: "#8a938f",
  zone: "#3a4544",
  zoneLine: "#808c88",
  gate: YELLOW,
  vehicle: "#78827f",
  person: "#c8cdc8",
  box: "rgba(235, 238, 232, 0.6)",
  label: "#0b0f10",
  outline: "#ffffff",
  focus: Object.freeze([TEAL, BLUE, ORANGE, PURPLE, YELLOW, RED]),
  cameras: Object.freeze([BLUE, ORANGE, PURPLE, YELLOW, RED, TEAL]),
});

/** The default colours with some of them replaced. */
export function palette(overrides: Partial<Palette> = {}): Palette {
  return { ...DEFAULT_PALETTE, ...overrides };
}

/**
 * The chosen visits: a list of visit ids, coloured in turn, or the ids with their colours (an object or a `Map`). The
 * views draw them bold, in their colours, with a label.
 */
export type Focus = readonly string[] | Readonly<Record<string, string>> | ReadonlyMap<string, string>;

/** The colour of the `i`th of a list, round and round; white when the list is empty. */
function inTurn(list: readonly string[], i: number): string {
  return list[i % list.length] ?? "#ffffff";
}

/** The chosen visits with their colours. */
export function focusColors(focus: Focus | null | undefined, colors: Palette = DEFAULT_PALETTE): Map<string, string> {
  if (focus === null || focus === undefined) return new Map();
  if (Array.isArray(focus)) return new Map(focus.map((id: string, i) => [id, inTurn(colors.focus, i)]));
  if (focus instanceof Map) return new Map(focus as ReadonlyMap<string, string>);
  return new Map(Object.entries(focus as Readonly<Record<string, string>>));
}

/** Each camera of a place in its own colour, by stream, in the order the place lists its cameras. */
export function cameraColors(
  place: Pick<Place, "cameras"> | null | undefined,
  colors: Palette = DEFAULT_PALETTE,
): Map<string, string> {
  return new Map((place?.cameras ?? []).map((c, i) => [c.stream, inTurn(colors.cameras, i)]));
}
