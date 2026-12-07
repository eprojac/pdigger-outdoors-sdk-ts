/**
 * Every operation of the unit's API as one method (SDK-DESIGN.md, 3.3).
 *
 * The methods are named like the operations of the API document and take the API's own parameters. Each sends one
 * request. Their results know ids only: the client's own methods (`client.live`, `client.visits`, ...) also know what
 * zones and gates are called, go through all pages, and connect again when a stream ends.
 *
 * @module
 */
import * as calls from "./internal/calls.js";
import type { Metrics, Picture } from "./internal/calls.js";
import type { JsonObject } from "./internal/json.js";
import type { Link } from "./internal/link.js";
import { oneFrames, oneLive } from "./internal/live.js";
import { exportLines } from "./internal/save.js";
import type { Words } from "./internal/scope.js";
import type { AsyncStream } from "./internal/stream.js";
import type { Message } from "./messages.js";
import type { Alignment, Counts, Event, Frame, Health, Now, Page, Path, Place, Root, Stream, Visit } from "./models.js";
import type { CallOptions } from "./options.js";
import type { TimeLike } from "./times.js";

/** The 22 operations (`client.api`). */
export class Api {
  /** @internal */
  constructor(private readonly link: Link) {}

  // ---- the unit -----------------------------------------------------------------------------------------------------
  /** What the unit is. */
  async getRoot({ signal }: CallOptions = {}): Promise<Root> {
    return this.link.ask(calls.getRoot(), signal);
  }

  /** The API's own description (OpenAPI). */
  async getOpenApi({ signal }: CallOptions = {}): Promise<JsonObject> {
    return this.link.ask(calls.getOpenApi(), signal);
  }

  /** Whether the unit works. */
  async getHealth({ signal }: CallOptions = {}): Promise<Health> {
    return this.link.ask(calls.getHealth(), signal);
  }

  /** The unit's numbers for a monitoring system. */
  async getMetrics({ signal }: CallOptions = {}): Promise<Metrics> {
    return this.link.ask(calls.getMetrics(), signal);
  }

  // ---- streams ------------------------------------------------------------------------------------------------------
  /** The cameras and recordings. */
  async listStreams({ signal, ...ask }: calls.ListStreamsParams & CallOptions = {}): Promise<readonly Stream[]> {
    return this.link.ask(calls.listStreams(ask), signal);
  }

  /** One stream. */
  async getStream(stream: string, { signal }: CallOptions = {}): Promise<Stream> {
    return this.link.ask(calls.getStream(stream), signal);
  }

  /** A page of a stream's stored frames. */
  async listStreamFrames(
    stream: string,
    { signal, ...ask }: calls.ListStreamFramesParams & CallOptions = {},
  ): Promise<Page<Frame>> {
    return this.link.ask(calls.listStreamFrames(stream, ask), signal);
  }

  /** One frame: its number, or `latest`. */
  async getFrame(
    stream: string,
    g: number | "latest" = "latest",
    { layers, signal }: { layers?: Words | null } & CallOptions = {},
  ): Promise<Frame> {
    return this.link.ask(calls.getFrame(stream, g, layers), signal);
  }

  /**
   * A stream's frames as they are interpreted, over one connection. `client.streams.frames(...)` connects again and fills
   * the holes.
   */
  streamFrames(stream: string, { signal, ...ask }: calls.StreamFramesParams & CallOptions = {}): AsyncStream<Frame> {
    const call = calls.streamFrames(stream, ask);
    return this.link.stream((wire) => oneFrames(wire, call), signal);
  }

  /** A picture of a stream: the newest, or the one nearest to a time. */
  async getStreamPicture(
    stream: string,
    { at, signal }: { at?: TimeLike | null } & CallOptions = {},
  ): Promise<Picture> {
    return this.link.ask(calls.getStreamPicture(stream, at), signal);
  }

  // ---- places -------------------------------------------------------------------------------------------------------
  /** The places. */
  async listPlaces({ signal }: CallOptions = {}): Promise<readonly Place[]> {
    return this.link.ask(calls.listPlaces(), signal);
  }

  /** One place. */
  async getPlace(place: string, { signal }: CallOptions = {}): Promise<Place> {
    return this.link.ask(calls.getPlace(place), signal);
  }

  /** What is at a place, now or at a time. */
  async getNow(place: string, { signal, ...ask }: calls.GetNowParams & CallOptions = {}): Promise<Now> {
    return this.link.ask(calls.getNow(place, ask), signal);
  }

  /** How a place's cameras are tied together. */
  async getAlignment(place: string, { signal }: CallOptions = {}): Promise<Alignment> {
    return this.link.ask(calls.getAlignment(place), signal);
  }

  // ---- history ------------------------------------------------------------------------------------------------------
  /** A page of visits. `client.visits(...)` reads all pages. */
  async listVisits({ signal, ...ask }: calls.ListVisitsParams & CallOptions = {}): Promise<Page<Visit>> {
    return this.link.ask(calls.listVisits(ask), signal);
  }

  /** One visit. */
  async getVisit(visit: string, { signal }: CallOptions = {}): Promise<Visit> {
    return this.link.ask(calls.getVisit(visit), signal);
  }

  /** The way a visit's object took (`step`: at least this many seconds between points). */
  async getVisitPath(visit: string, { step, signal }: { step?: number | null } & CallOptions = {}): Promise<Path> {
    return this.link.ask(calls.getVisitPath(visit, step), signal);
  }

  /** A picture of a visit (`when`: `best`, `arrived` or `left`). */
  async getVisitPicture(
    visit: string,
    { when, signal }: { when?: string | null } & CallOptions = {},
  ): Promise<Picture> {
    return this.link.ask(calls.getVisitPicture(visit, when), signal);
  }

  /** A page of events. `client.events(...)` reads all pages. */
  async listEvents({ signal, ...ask }: calls.ListEventsParams & CallOptions = {}): Promise<Page<Event>> {
    return this.link.ask(calls.listEvents(ask), signal);
  }

  /** How many came and left. */
  async getCounts({ signal, ...ask }: calls.GetCountsParams & CallOptions = {}): Promise<Counts> {
    return this.link.ask(calls.getCounts(ask), signal);
  }

  // ---- live ---------------------------------------------------------------------------------------------------------
  /**
   * The unit's messages as they come, over one connection, `hello` and `bye` too. `client.live(...)` connects again and
   * gives every message once.
   */
  live({ signal, ...ask }: calls.LiveParams & CallOptions = {}): AsyncStream<Message> {
    const call = calls.live(ask);
    return this.link.stream((wire) => oneLive(wire, call), signal);
  }

  /** The lines of the unit's own recording (`om3-record-1`). */
  exportLog({ signal, ...ask }: calls.ExportLogParams & CallOptions = {}): AsyncStream<string> {
    const call = calls.exportLog(ask);
    return this.link.stream((wire) => exportLines(wire, call), signal);
  }
}
