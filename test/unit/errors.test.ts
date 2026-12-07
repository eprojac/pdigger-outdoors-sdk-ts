// The one error type and its codes.
import { describe, expect, it } from "vitest";
import { ErrorCode, OutdoorsError, isOutdoorsError } from "pdigger-outdoors-sdk";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

it("codes are their strings", () => {
  const code: string = ErrorCode.NotFound;
  expect([code, ErrorCode.WhichPlace]).toEqual(["not_found", "which_place"]);
  expect(new OutdoorsError(ErrorCode.NoData, "x").code).toBe("no_data");
  expect(new OutdoorsError("teapot", "x").code).toBe("teapot");
});

it("words", () => {
  const error = new OutdoorsError("invalid_param", "kind is vehicle, person", { status: 400, field: "kind" });
  expect(error.toString()).toBe("HTTP 400 invalid_param: kind is vehicle, person (field kind)");
  expect(String(new OutdoorsError("transport", "no reply"))).toBe("transport: no reply");
  expect([error.name, error.message]).toEqual(["OutdoorsError", "kind is vehicle, person"]);
  expect(error).toBeInstanceOf(Error);
});

it("what is not said is null", () => {
  const error = new OutdoorsError("x", "y");
  expect([error.status, error.field, error.retryMs, error.body]).toEqual([null, null, null, null]);
  expect("cause" in error).toBe(false);
  const cause = new Error("z");
  expect(new OutdoorsError("x", "y", { cause }).cause).toBe(cause);
});

it("telling them from others", () => {
  const error = new OutdoorsError("no_data", "x");
  expect([isOutdoorsError(error), isOutdoorsError(error, "no_data"), isOutdoorsError(error, "transport")]).toEqual([
    ...[true, true, false],
  ]);
  expect([isOutdoorsError(new Error("no_data")), isOutdoorsError(null)]).toEqual([false, false]);
});

describe("error replies", () => {
  for (const [status, content, retryAfter, code, retryMs, retryable] of [
    [503, '{"error": {"code": "not_ready", "message": "m", "retry_ms": 1500}}', null, "not_ready", 1500, true],
    [503, '{"error": {"code": "not_ready", "retry_ms": 1500.9}}', null, "not_ready", 1500, true],
    [429, '{"error": {"code": "too_many_requests"}}', "2", "too_many_requests", 2000, true],
    [429, '{"error": {"code": "too_many_requests"}}', " 2 ", "too_many_requests", 2000, true],
    [429, '{"error": {"code": "x", "retry_ms": true}}', "soon", "x", null, true],
    [429, '{"error": {"code": "x", "retry_ms": -1}}', null, "x", null, true],
    [429, '{"error": {"code": "x", "retry_ms": -1}}', "1", "x", 1000, true],
    [429, '{"error": {"code": "x", "retry_ms": 0}}', "1", "x", 0, true],
    [429, '{"error": {"code": "x", "retry_ms": 1e12}}', null, "x", null, true],
    [429, '{"error": {"code": "x", "retry_ms": 1e12}}', "999999", "x", 999_999_000, true],
    [429, '{"error": {"code": "x", "retry_ms": 999999999999.9}}', null, "x", 999_999_999_999, true],
    [429, '{"error": {"code": "x"}}', "\u00b2", "x", null, true],
    [404, '{"error": {"code": 5}}', null, "not_found", null, false],
    [404, '{"error": "x"}', null, "not_found", null, false],
    [404, '{"error": null}', null, "not_found", null, false],
    [400, "[]", null, "invalid_param", null, false],
    [401, "", null, "forbidden", null, false],
    [403, "", null, "forbidden", null, false],
    [405, "", null, "method_not_allowed", null, false],
    [429, "", "7", "too_many_requests", 7000, true],
    [503, "", null, "not_ready", null, true],
    [504, "", null, "internal", null, true],
    [500, "", null, "internal", null, false],
    [502, "<html>", "1234567", "internal", null, true],
    [503, "<html>", " 7 ", "not_ready", 7000, true],
    [410, "gone", null, "decode", null, false],
    [500, "[".repeat(100_000), null, "internal", null, false],
  ] as const) {
    it(`${status} ${content.slice(0, 70)}`, () => {
      const headers = retryAfter === null ? undefined : new Headers({ "Retry-After": retryAfter });
      const error = OutdoorsError.fromReply(status, bytes(content), headers);
      expect([error.code, error.status, error.retryMs, error.isRetryable]).toEqual([code, status, retryMs, retryable]);
      expect(error.message).not.toBe("");
    });
  }

  it("what they carry", () => {
    const body = { error: { code: "invalid_param", message: "wrong", field: "place", more: [1] } };
    const error = OutdoorsError.fromReply(400, bytes(JSON.stringify(body)));
    expect([error.message, error.field, error.body]).toEqual(["wrong", "place", body]);
    const odd = OutdoorsError.fromReply(400, bytes('{"error": {"code": "x", "message": 5, "field": 5}}'));
    expect([odd.message, odd.field]).toEqual(["x", null]);
    expect(OutdoorsError.fromReply(404, bytes("{}")).body).toBeNull();
  });

  it("without words say their status", () => {
    expect(OutdoorsError.fromReply(404, bytes("")).message).toBe("HTTP 404");
    expect(OutdoorsError.fromReply(404, bytes(" \n")).message).toBe("HTTP 404");
    expect(OutdoorsError.fromReply(418, bytes('{"error": {"code": "teapot", "message": ""}}')).message).toBe("teapot");
  });

  it("their text is kept short, and whole letters of it", () => {
    const car = String.fromCodePoint(0x1f697);
    expect(OutdoorsError.fromReply(404, bytes(` ${car.repeat(300)} `)).message).toBe(car.repeat(200));
    expect(OutdoorsError.fromReply(404, bytes("x".repeat(201))).message).toBe("x".repeat(200));
    const page = OutdoorsError.fromReply(500, bytes(` \n${"x".repeat(300)}`));
    expect([page.message, page.body]).toEqual(["x".repeat(200), null]);
    expect(OutdoorsError.fromReply(404, Uint8Array.from([0xff, 0x41])).message).toBe("�A");
    const mark = OutdoorsError.fromReply(404, Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
    expect([mark.code, mark.message]).toEqual(["not_found", "﻿{}"]); // a byte order mark is no JSON
  });
});
