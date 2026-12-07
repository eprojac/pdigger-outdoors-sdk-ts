/**
 * `EventFeed`: what happens at a place, a line each in a DOM element, newest first: visits that come and leave, and the
 * other events, in the SDK's own words (`describe()`). A line of a chosen visit is marked in its colour.
 *
 * @module
 */
import { EventMessage, VisitMessage, type Message } from "../messages.js";
import { Event, Visit } from "../models.js";
import { VisitReport } from "../report.js";
import { visitLine, words } from "../text.js";
import { focusColors, palette, type Focus, type Palette } from "./colors.js";

/** One line of the feed: an event, a live message, a visit or its report (a visit that ended), or plain text. */
export type FeedItem = Event | Message | VisitReport | Visit | string;

/** Options of an {@link EventFeed}. */
export interface EventFeedOptions {
  /** Lines kept (200); older lines are removed. */
  max?: number;
  /**
   * Only lines of these kinds: kinds of events (`arrived`, `left`, `stopped`, ...), changes of visits (`opened`,
   * `closed`, ...) or kinds of messages (`alignment`, `stream`, ...). Without it: all but those of `skip`.
   */
  only?: readonly string[] | null;
  /** Lines of these kinds are left out. The default: `updated` (a visit's every change) and `now`; with `only`, none. */
  skip?: readonly string[];
  colors?: Partial<Palette>;
}

/** What a line says, what it is of, and its kinds. */
interface Said {
  text: string;
  /** The visit it is about, or null. */
  visit: string | null;
  /** `event`, `visit`, a kind of message, or `text`. */
  kind: string;
  /** The kind of event, or the visit's change; else the same as `kind`. */
  what: string;
}

function said(item: FeedItem): Said {
  if (typeof item === "string") return { text: item, visit: null, kind: "text", what: "text" };
  if (item instanceof Event) return { text: item.describe(), visit: item.visit, kind: "event", what: item.kind };
  if (item instanceof EventMessage) return { ...said(item.event), kind: "event" };
  if (item instanceof VisitMessage) {
    const what = item.change || item.visit.state;
    return { text: item.describe(), visit: item.visit.id, kind: "visit", what };
  }
  if (item instanceof VisitReport || item instanceof Visit) {
    const visit = item instanceof VisitReport ? item.visit : item;
    return {
      text: `visit ${words(visit.state)}: ${visitLine(visit)}`,
      visit: visit.id,
      kind: "visit",
      what: visit.state,
    };
  }
  return { text: item.describe(), visit: null, kind: item.kind, what: item.kind };
}

/** A live list of what happens, for a page. */
export class EventFeed {
  /** The element the lines are in. */
  readonly element: HTMLElement;
  /** The colours in use. */
  readonly colors: Palette;
  private readonly options: { max: number; only: readonly string[] | null; skip: readonly string[] };

  constructor(element: HTMLElement, options: EventFeedOptions = {}) {
    this.element = element;
    this.colors = palette(options.colors);
    const only = options.only ?? null;
    this.options = { max: options.max ?? 200, skip: options.skip ?? (only === null ? ["updated", "now"] : []), only };
    element.classList.add("pdigger-feed");
  }

  /** Lines shown. */
  get size(): number {
    return this.element.children.length;
  }

  /** The text of the lines, newest first. */
  get lines(): string[] {
    return [...this.element.children].map((line) => line.textContent);
  }

  /**
   * Adds a line at the top, in a colour (else the feed's dim one), and gives its element; null when the feed leaves this
   * kind out. A line has the class `pdigger-feed-line` and says what it is in `data-kind` (`event`, `visit`, a kind of
   * message, or `text`), `data-what` (the kind of event or the visit's change) and `data-visit`.
   */
  add(item: FeedItem, color: string | null = null): HTMLElement | null {
    const line = said(item);
    const { only, skip } = this.options;
    const kinds = [line.kind, line.what];
    if (only !== null && !kinds.some((k) => only.includes(k))) return null;
    if (kinds.some((k) => skip.includes(k))) return null;
    const element = this.element.ownerDocument.createElement("div");
    element.className = "pdigger-feed-line";
    element.textContent = line.text;
    element.dataset.kind = line.kind;
    element.dataset.what = line.what;
    if (line.visit !== null) element.dataset.visit = line.visit;
    element.style.borderLeft = `4px solid ${color ?? this.colors.dim}`;
    element.style.paddingLeft = "8px";
    this.element.insertBefore(element, this.element.firstChild);
    while (this.element.children.length > this.options.max) this.element.lastElementChild?.remove();
    return element;
  }

  /** What `attach` gives: what happened since the moment before, oldest first, so that the newest ends on top. */
  show(moment: { news: readonly FeedItem[]; focus?: Focus | null }): void {
    const focus = focusColors(moment.focus, this.colors);
    for (const item of moment.news) {
      const visit = said(item).visit;
      this.add(item, visit === null ? null : (focus.get(visit) ?? null));
    }
  }

  /** Removes every line. */
  clear(): void {
    this.element.replaceChildren();
  }
}
