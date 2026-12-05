import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { configDiff, describeChanges, NOT_SET } from "./diff.ts";

describe("config differences", () => {
  const base = { agent: "mini", temperature: 0, limits: { steps: 250, cost: 3 }, tools: ["bash"] };
  const other = { agent: "openhands", tools: ["bash", "editor"], thinking: true };

  it("lists real changes first and what only one side sets apart from them", () => {
    assert.equal(
      describeChanges(base, other),
      "agent mini → openhands, tools +editor; only in the candidate: thinking; only in the baseline: limits, temperature",
    );
  });

  it("names a key only one side sets without inventing a change", () => {
    assert.equal(describeChanges({ a: 1 }, { a: 1, b: 2 }), "only in the candidate: b");
    assert.equal(describeChanges({ a: 1 }, { a: 1 }), "");
  });

  it("puts paths every harness sets first and marks the rest not set", () => {
    const rows = configDiff([{ config: base }, { config: other }]);
    const firstPartial = rows.findIndex((row) => row.partial);
    assert.ok(firstPartial > 0);
    assert.ok(rows.slice(firstPartial).every((row) => row.partial));
    assert.deepEqual(rows.find((row) => row.path === "temperature")?.values, ["0", NOT_SET]);
  });
});
