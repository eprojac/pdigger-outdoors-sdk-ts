/** What simple mode's calls mean by their arguments (SDK-DESIGN.md, 2.2): the same for a unit and for a recording. */
import { OutdoorsError } from "../errors.js";
import { compareText, quoted, shown, strip } from "./strings.js";

/** Several words: a list, or one text with commas. */
export type Words = string | readonly string[];

/** `vehicle`, `person`, or null for both (also written `all`). */
export function readKind(kind: string | null | undefined): string | null {
  if (kind === null || kind === undefined || kind === "all") return null;
  if (kind === "vehicle" || kind === "person") return kind;
  throw new OutdoorsError("invalid_param", `kind is vehicle, person or all, not ${quoted(kind)}`, { field: "kind" });
}

/** Several kinds, else what is usual. */
export function readKinds(kinds: Words | null | undefined, usual: Iterable<string>): string[] {
  const list = typeof kinds === "string" ? kinds.split(",").map(strip) : (kinds ?? []);
  return list.length ? [...list] : [...usual];
}

/** How many at most: one or more. */
export function readLimit(limit: number | null | undefined): number | null {
  if (limit === null || limit === undefined) return null;
  if (Number.isInteger(limit) && limit >= 1) return limit;
  const message = `limit is a whole number, 1 or more, not ${shown(limit)}`;
  throw new OutdoorsError("invalid_param", message, { field: "limit" });
}

/** A picture is of a stream, or of a visit: an error for arguments of both. */
export function checkPicture(stream: unknown, at: unknown, visit: unknown, when: unknown): void {
  const given = (v: unknown): boolean => v !== null && v !== undefined;
  const wrong = (message: string, field: string): OutdoorsError =>
    new OutdoorsError("invalid_param", message, { field });
  if (given(visit) && given(stream)) throw wrong("give a stream or a visit, not both", "stream");
  if (given(visit) && given(at)) throw wrong("at is for the picture of a stream", "at");
  if (!given(visit) && given(when)) throw wrong("when is for the picture of a visit", "when");
}

/** The one place there is; an error that names them when there are several. */
export function onlyPlace(places: readonly string[]): string {
  return only(places, "place", "which_place");
}

/** The one stream there is; an error that names them when there are several. */
export function onlyStream(streams: readonly string[]): string {
  return only(streams, "stream", "invalid_param");
}

function only(ids: readonly string[], what: string, several: string): string {
  const [one, ...others] = [...ids].sort(compareText);
  if (one === undefined) throw new OutdoorsError("no_data", `there is no ${what}`);
  if (others.length === 0) return one;
  const message = `there are several ${what}s, say which one: ${[one, ...others].join(", ")}`;
  throw new OutdoorsError(several, message, { field: what });
}
