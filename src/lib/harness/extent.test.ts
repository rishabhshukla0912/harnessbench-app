import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maxOf, minOf } from "./extent.ts";

describe("maxOf and minOf", () => {
  it("find the extremes of a list too long to spread into Math.max", () => {
    const values = Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 300_000);
    assert.equal(maxOf(values), 299_999);
    assert.equal(minOf(values), 0);
  });

  it("take any iterable and fall back on empty input", () => {
    assert.equal(maxOf(new Map([["a", 3], ["b", 9]]).values()), 9);
    assert.equal(minOf([4, -2, 8]), -2);
    assert.equal(maxOf([]), 0);
    assert.equal(minOf([], 5), 5);
  });
});
