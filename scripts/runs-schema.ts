/**
 * Writes schema/runs.schema.json, the JSON Schema of a runs file, from the zod schema the
 * importer uses. `npm run schema` regenerates it; a test fails when it drifts.
 *
 * The schema checks shape only. The importer also checks what a schema cannot: ids that
 * resolve, unique trials, and the same number of runs per task on every harness.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runsFileSchema } from "../src/lib/harness/ingest.ts";

export function runsJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(runsFileSchema, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
  return {
    $schema: schema.$schema,
    $id: "https://github.com/rishabhshukla0912/harnessbench-app/blob/main/schema/runs.schema.json",
    title: "HarnessBench runs file",
    description:
      "Tasks with their checks, harnesses with their configs, and one trace per attempt. Shape only: the importer also checks that ids resolve, trials are unique, and every task has the same number of runs on every harness.",
    ...Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema")),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = new URL("../schema/runs.schema.json", import.meta.url);
  writeFileSync(out, `${JSON.stringify(runsJsonSchema(), null, 2)}\n`);
  process.stdout.write(`wrote ${fileURLToPath(out)}\n`);
}
