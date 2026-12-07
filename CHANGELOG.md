# Changelog

## 0.1.0 - 2026-12-07

The first version: simple mode (`Yard`, `Replay`), advanced mode (`OutdoorsClient`), and a fake unit for tests.

- `pdigger-outdoors-sdk/viz`: views for a web page, drawn from the SDK's own results with no framework. `OverlayCanvas`
  (a camera's picture with the unit's boxes), `MapCanvas` (the place from above), `SceneView` (the place in 3-D, on
  three.js, an optional peer dependency) and `EventFeed` (what happens, as it happens); `attach` keeps them current
  from a `Yard`, a `Replay` or an `OutdoorsClient`, at a moment or live. An example page (`examples/browser`, served by
  `npm run viz`) shows all four of a unit.
- The map and the 3-D view draw every vehicle in the unit's own shape (its size, else its type's; an octagon as wide as
  it is when its heading is not known), one answer at a time, and never two on one spot, as the unit checks its
  answers: of two whose shapes overlap by more than a quarter of the smaller one (`OVERLAP`), or cross more than 0.75 m
  deep (`CROSS_M`, `crossDepth`: two long vehicles that cross in a '+' or a 'V' share little of their area), the one not
  seen then is left out, or moved by 0.4 m at most (`placedObjects`, `keptApart`, `overlapShare`). In a place whose
  coordinates are not metres every object is a dot and none is weighed, as at the unit. A visit's label says each
  trailer's load when the unit tells it (`trailerFacts`). What four rounds of moving still leave on one spot is left
  out (the less seen or sure one).
- `attach` at a moment: where the source has no data (`no_data`: before its first moment, or a recording saved without
  events) the trail or the feed is shorter, or empty. In advanced mode `kind` narrows the live moments too, and every
  moment names the zones and gates; without a moment, an `every` that is not 0 to 86400 fails `done` (`invalid_param`)
  before anything is asked. A stream that is refused as it is made (such as a `since` of `NaN`) leaves no other one
  reading. The bitmaps it makes itself are closed: one that a newer picture replaced once that is shown, the rest on
  `stop()`, and one made after it stopped. `SceneView.applyCamera` shows an area of no size (or one turned round) at
  least 1 m wide and one that is not four numbers as none, leaves the camera as it is for a canvas of no size or a field
  of view of nothing, and counts nothing behind the camera as in sight. `EventFeed` with `only` skips nothing unless
  `skip` is given too. The example page takes `?area=` only as four numbers that span something; its server reads the
  unit's address as the SDK does (without `http://`, with `/api/v3`; a blank one is none), answers `HEAD` without
  reading the file, cuts off a reply whose file cannot be read, and tells a page that went away nothing.
- Each trailer's load: `Load.perTrailer` is a list of `TrailerLoad` (`position` `front` or `rear`, `state`, `band`,
  `text`), front first, when the unit tells it of a rig of two; empty when it does not (a row without a position is left
  out). A visit's `describe()` then adds a line `load by trailer: front trailer 50-75 % full; rear trailer not visible`
  when the trailers are not loaded alike or one of them cannot be seen.
- The doubt `pieces` (near the camera it was boxed in pieces, and the pieces were joined to it) is a note, as
  `one_camera`, `stitched` and `merged` are: a visit with it can be complete, and `describe()` lists it under `note:`.
- Secrets: a message shows of an address only what lies between the last `@` and the first `?` or `#` after `://`, and
  nothing after `://` when that `@` comes after them. An error keeps the HTTP library's error as its cause only when
  that names no secret (also further down its causes).
- Options: blanks and tabs at the ends of a token or a header's value are not sent; a token of blanks sends no
  `Authorization` (the caller's own stays). A header's name that is no token of RFC 9110 is `invalid_param` (field
  `headers`) when the client is made. `retries: Infinity` is no retry, and a time limit of `NaN` is the usual one.
- Recording addresses: `http://` and `https://` in any case; an address with a user or a password, a blank, a control
  character, a `\`, a host that is not plain ASCII (or an IPv6 address in brackets) or a port over 65535 is
  `invalid_param` before anything is asked. A redirect is followed only to such an address (20 at most), else
  `transport`. Of an error reply at most 1 MiB of the body is read.
- Streams: when the unit asks to wait over 30 s before a stream is opened again, the error is given at once; the
  connection is closed before any wait. `streams.frames(stream, { every })` is 0 to 86400 seconds, else `invalid_param`
  before anything is asked. `waitFor` with a signal that was aborted fails at once, and a `timeoutMs` of `NaN` is
  `invalid_param`; `Replay.picture` with such a signal fails with its reason.
- `save`: the unit's export is read as a file is (CRLF, byte order marks and blank lines too), a line of over 64 MiB is
  `decode`, and an export of another schema is `decode` with no file left. Events without an id (or with an empty one)
  are told apart by their time, kind, place, stream and visit. With a signal that was aborted no file is begun. When
  writing fails, or a recording fails, that error is the one given, not a later one of cleaning up.
- JSON texts handed to the SDK read half of a surrogate pair as U+FFFD, escaped or not.
- The fake unit answers as the unit does: seconds with up to 20 decimals, a page's `from` and `to` where all the data
  lies beyond the one given, a thinned path's last point, and the order in which parameters are checked.
