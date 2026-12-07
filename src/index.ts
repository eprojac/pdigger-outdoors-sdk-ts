/**
 * pDigger Outdoors SDK: ask a yard unit what is in the yard now, and what was there before.
 *
 * Simple mode: {@link Yard} for a unit, {@link Replay} for a recording. Advanced mode: {@link OutdoorsClient}. Tests
 * without a unit: `pdigger-outdoors-sdk/testing`.
 *
 * @module
 */
export { Api } from "./api.js";
export {
  OutdoorsClient,
  type ExportOptions,
  type FollowVisitsOptions,
  type ListEventsOptions,
  type ListVisitsOptions,
  type LiveOptions,
  type RecordOptions,
  type WaitForOptions,
  type WatchOptions,
} from "./client.js";
export { ErrorCode, OutdoorsError, isOutdoorsError, type OutdoorsErrorInit } from "./errors.js";
export { Picture, type Metrics } from "./internal/calls.js";
export type {
  ExportLogParams,
  GetCountsParams,
  GetNowParams,
  ListEventsParams,
  ListStreamFramesParams,
  ListStreamsParams,
  ListVisitsParams,
  LiveParams,
  StreamFramesParams,
} from "./internal/calls.js";
export type { FetchLike, Sleep } from "./internal/defaults.js";
export type { JsonObject, JsonValue } from "./internal/json.js";
export type { Words } from "./internal/scope.js";
export { AsyncStream } from "./internal/stream.js";
export {
  AlignmentMessage,
  BaseMessage,
  ByeMessage,
  EventMessage,
  GapMessage,
  HelloMessage,
  NowMessage,
  OtherMessage,
  StreamMessage,
  VisitMessage,
  type Message,
} from "./messages.js";
export {
  Alignment,
  AlignmentBrief,
  AlignmentPair,
  AlignmentStream,
  CameraView,
  Cargo,
  Clock,
  Colors,
  CountBucket,
  Counts,
  Disagreement,
  Doubt,
  Event,
  Frame,
  FrameObject,
  Gate,
  GateCrossing,
  Health,
  Load,
  Model,
  ModelInfo,
  Now,
  Page,
  Path,
  Person,
  Place,
  PlaceCamera,
  Point,
  Root,
  Sighting,
  Stop,
  Stream,
  TrailerLoad,
  Visit,
  YardObject,
  Zone,
  ZoneStay,
  type Box,
  type Metric,
} from "./models.js";
export type {
  CallOptions,
  ClientOptions,
  CountsOptions,
  EventsOptions,
  FollowOptions,
  Kind,
  Log,
  MomentOptions,
  PictureOptions,
  PlaceOptions,
  SaveOptions,
  VisitsOptions,
} from "./options.js";
export { Recording, RecordingHeader, readRecording, type ReadOptions, type RecordingSource } from "./recording.js";
export { Replay } from "./replay.js";
export { Results, Summary, VisitReport, Visits, summarize, type Described } from "./report.js";
export { Saved } from "./saved.js";
export { Streams, type FrameHistoryOptions, type FramesOptions, type PacketsOptions } from "./streams.js";
export { Names, type Tallies } from "./text.js";
export type { TimeLike, Window } from "./times.js";
export { VERSION } from "./version.js";
export { Yard } from "./yard.js";
