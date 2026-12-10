import { describe, expect, test } from "bun:test";
import { readIdempotencyKeys } from "./configuration";

const KEY = "k".repeat(32);

describe("readIdempotencyKeys", () => {
  test("reads nothing from an unset or blank value", () => {
    expect(readIdempotencyKeys(undefined)).toEqual([]);
    expect(readIdempotencyKeys("   ")).toEqual([]);
  });

  test("reads a comma-separated list", () => {
    expect(readIdempotencyKeys(`${KEY}, ${KEY}b`)).toEqual([KEY, `${KEY}b`]);
  });

  test("reads a JSON array, commas inside a key included", () => {
    expect(
      readIdempotencyKeys(JSON.stringify([`${KEY},a`, `${KEY}b`])),
    ).toEqual([`${KEY},a`, `${KEY}b`]);
  });

  test("refuses a malformed JSON array", () => {
    expect(() => readIdempotencyKeys("[not json")).toThrow(
      "IDEMPOTENCY_KEYS must be a JSON array of strings",
    );
  });

  test("refuses a JSON value that is not an array of strings", () => {
    expect(() => readIdempotencyKeys('["short"]')).toThrow(
      "at least 32 characters",
    );
    expect(() => readIdempotencyKeys("[1, 2]")).toThrow(
      "IDEMPOTENCY_KEYS must be a JSON array of strings",
    );
  });

  test("refuses a key shorter than 32 characters", () => {
    expect(() => readIdempotencyKeys(`${KEY},short`)).toThrow(
      "at least 32 characters",
    );
  });
});
