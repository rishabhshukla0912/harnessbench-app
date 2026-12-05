import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRunsFile } from "./ingest.ts";
import { fullReport } from "./report.ts";
import { SAMPLE_RUNS } from "./sample-runs.ts";
import type { Experiment } from "./types.ts";

function sample(): Experiment {
  const parsed = parseRunsFile(SAMPLE_RUNS, SAMPLE_RUNS.createdAt);
  if ("error" in parsed) assert.fail(parsed.error);
  return parsed.experiment;
}

describe("fullReport", () => {
  const report = fullReport(sample());

  it("keeps the app's export and adds metrics, config diff and failure causes", () => {
    for (const heading of [
      "## Is the difference real?",
      "## Metrics",
      "## Adapter metrics",
      "## What changed",
      "## Failure causes",
    ]) {
      assert.ok(report.markdown.includes(heading), heading);
    }
    assert.equal(report.baseline, "generate-only");
    assert.deepEqual(
      report.harnesses.map((harness) => harness.id),
      ["generate-only", "test-and-repair"],
    );
  });

  it("names what changed from the baseline config", () => {
    assert.ok(report.configDiff.some((row) => row.path === "loop.retries"));
    assert.match(report.changes[0].summary, /loop\.retries 0 → 2/);
  });

  it("counts every failed run's cause", () => {
    for (const harness of report.failureCauses) {
      assert.equal(
        harness.causes.reduce((sum, cause) => sum + cause.runs, 0),
        harness.failed,
      );
    }
    assert.equal(report.failureCauses[0].failed, 3);
  });

  it("lists flipped tasks with the losing side's cause and the events it cites", () => {
    const flips = report.flippedTasks[0];
    assert.equal(flips.total, 2);
    for (const task of flips.tasks) {
      assert.equal(task.winner, "Test and repair");
      assert.equal(task.loser, "Generate only");
      assert.ok(task.evidence.length > 0, task.task);
    }
  });

  it("limits the task table and the flipped-task list when asked", () => {
    const small = fullReport(sample(), { tasks: "none", flips: 1 });
    assert.ok(!small.markdown.includes("\n## Tasks\n"));
    assert.match(report.markdown, /Tasks where the harnesses differ: 2 of 4\./);
    assert.equal(small.flippedTasks[0].tasks.length, 1);
    assert.match(small.markdown, /Showing 1 of 2\./);
    const all = fullReport(sample(), { tasks: "all" });
    assert.equal((all.markdown.match(/\| \d\/1 \| \d\/1 \|/g) ?? []).length, 4);
  });
});
