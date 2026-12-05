import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runsJsonSchema } from "./runs-schema.ts";

describe("schema/runs.schema.json", () => {
  it("matches the importer's zod schema (run npm run schema after changing the format)", () => {
    const committed = JSON.parse(readFileSync(new URL("../schema/runs.schema.json", import.meta.url), "utf8"));
    assert.deepEqual(committed, runsJsonSchema());
  });
});
