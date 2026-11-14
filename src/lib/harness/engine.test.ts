import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SEED_CONFIGS, SUITES } from "./data.ts";
import { executeRun } from "./engine.ts";
import { configHash } from "./hash.ts";
import { summarize } from "./metrics.ts";
import { buildExperiment, seedExperiments } from "./seed.ts";
import type { HarnessSpec, Injection } from "./types.ts";

const STARTED = "2026-10-08T16:20:00.000Z";

function seeded(id: string) {
  const experiment = seedExperiments().find((item) => item.id === id);
  assert.ok(experiment, `missing seeded experiment ${id}`);
  return experiment;
}

function failedTasks(id: string, versionId: string): string[] {
  return seeded(id)
    .runs.filter((run) => run.harnessVersionId === versionId && !run.evaluation.passed)
    .map((run) => `${run.taskId}:${run.diagnosis?.category}`);
}

function runOne(versionId: string, taskId: string, injection?: Injection, trial = 0) {
  const config = SEED_CONFIGS.find((item) => item.versions.some((version) => version.id === versionId));
  const task = SUITES.flatMap((suite) => suite.tasks).find((item) => item.id === taskId);
  assert.ok(config && task);
  return executeRun({
    experimentId: "test",
    suiteId: "test",
    task,
    config,
    versionId,
    seed: 3,
    injection,
    startedAt: STARTED,
    trial,
  });
}

describe("seeded studies (README numbers)", () => {
  it("coding: generation-only 5/10, verify-and-repair 8/10", () => {
    const runs = seeded("exp_coding_verify").runs;
    const generation = summarize(runs, "hv_generation_v1", "Generation-only");
    const verify = summarize(runs, "hv_verify_v1", "Verify-and-repair");
    assert.equal(`${generation.successes}/${generation.attempts}`, "5/10");
    assert.equal(`${verify.successes}/${verify.attempts}`, "8/10");
    assert.equal(generation.policyRate, 1);
    assert.equal(verify.policyRate, 0);
    assert.ok(verify.costPerSuccess! < generation.costPerSuccess!, "verify-and-repair is cheaper per success");
    assert.ok(verify.medianMs > generation.medianMs, "verify-and-repair is slower");
  });

  it("coding: the failures and their categories", () => {
    assert.deepEqual(failedTasks("exp_coding_verify", "hv_generation_v1"), [
      "c_parser:verification",
      "c_auth:verification",
      "c_repair:verification",
      "c_install:sandbox_environment",
      "c_registry:tool_selection",
    ]);
    assert.deepEqual(failedTasks("exp_coding_verify", "hv_verify_v1"), [
      "c_install:sandbox_environment",
      "c_registry:tool_selection",
    ]);
  });

  it("general: chat loop 4/10, retrieval harness 8/10", () => {
    const runs = seeded("exp_general_retrieval").runs;
    assert.equal(summarize(runs, "hv_chat_v1", "Chat loop").successes, 4);
    assert.equal(summarize(runs, "hv_retrieval_v1", "Retrieval harness").successes, 8);
    assert.deepEqual(failedTasks("exp_general_retrieval", "hv_chat_v1"), [
      "g_fx:tool_selection",
      "g_ticket:tool_selection",
      "g_cite:retrieval",
      "g_workflow:tool_selection",
      "g_inventory:sandbox_environment",
      "g_refund:tool_selection",
    ]);
    assert.deepEqual(failedTasks("exp_general_retrieval", "hv_retrieval_v1"), [
      "g_inventory:sandbox_environment",
      "g_refund:tool_selection",
    ]);
  });
});

describe("determinism", () => {
  it("rebuilding the seeded studies gives identical runs", () => {
    assert.deepEqual(seedExperiments(), seedExperiments());
  });

  it("the first pass does not depend on the seed", () => {
    const build = (seed: number) =>
      buildExperiment({
        id: "exp",
        name: "exp",
        note: "",
        suiteId: "suite_coding",
        versionIds: ["hv_generation_v1", "hv_verify_v1"],
        seed,
        createdAt: STARTED,
        configs: SEED_CONFIGS,
      }).runs.map((run) => run.status);
    assert.deepEqual(build(1), build(999));
  });

  it("repeats never move pass/fail at temperature 0", () => {
    const experiment = buildExperiment({
      id: "exp",
      name: "exp",
      note: "",
      suiteId: "suite_coding",
      versionIds: ["hv_verify_v1"],
      seed: 5,
      createdAt: STARTED,
      configs: SEED_CONFIGS,
      repeats: 5,
    });
    const column = summarize(experiment.runs, "hv_verify_v1", "Verify-and-repair");
    assert.equal(column.successLow, column.successHigh);
  });
});

describe("diagnosis", () => {
  it("every failed run cites evidence ids that exist in its trace", () => {
    for (const experiment of seedExperiments()) {
      for (const run of experiment.runs) {
        if (run.evaluation.passed) {
          assert.equal(run.diagnosis, null);
          continue;
        }
        assert.ok(run.diagnosis, `${run.id} failed without a diagnosis`);
        assert.ok(run.diagnosis.evidenceIds.length > 0, `${run.id} cites no evidence`);
        const ids = new Set(run.events.map((event) => event.id));
        for (const id of run.diagnosis.evidenceIds) assert.ok(ids.has(id), `${run.id} cites missing event ${id}`);
      }
    }
  });
});

describe("failure injection", () => {
  it("test failure: generation-only fails verification, verify-and-repair recovers", () => {
    const generation = runOne("hv_generation_v1", "c_parser", "test_failure");
    assert.equal(generation.status, "failed");
    assert.equal(generation.diagnosis?.category, "verification");

    const verify = runOne("hv_verify_v1", "c_parser", "test_failure");
    assert.equal(verify.status, "passed");
    assert.equal(verify.recoveredFrom, "test_failure");
    assert.equal(verify.retries, 1);
  });

  it("tool error: stop-on-error fails, a retry policy recovers", () => {
    const chat = runOne("hv_chat_v1", "g_faq", "tool_error");
    assert.equal(chat.status, "failed");
    assert.equal(chat.diagnosis?.category, "sandbox_environment");

    const retrieval = runOne("hv_retrieval_v1", "g_faq", "tool_error");
    assert.equal(retrieval.status, "passed");
    assert.equal(retrieval.recoveredFrom, "tool_error");
  });

  it("missing context: full history fails, retrieval rebuilds the pack", () => {
    assert.equal(runOne("hv_chat_v1", "g_constraint", "missing_context").diagnosis?.category, "context_assembly");
    assert.equal(runOne("hv_retrieval_v1", "g_constraint", "missing_context").status, "passed");
  });
});

describe("configHash", () => {
  const spec = SEED_CONFIGS[0].versions[0].spec;

  it("ignores key order", () => {
    const reordered = Object.fromEntries(Object.entries(spec).reverse()) as HarnessSpec;
    assert.equal(configHash(reordered), configHash(spec));
  });

  it("changes when a knob or the adapter program changes", () => {
    const knob = { ...spec, execution: { ...spec.execution, maxRetries: spec.execution.maxRetries + 1 } };
    const program = { ...spec, runtime: { program: "script" as const, script: "answer" } };
    assert.notEqual(configHash(knob), configHash(spec));
    assert.notEqual(configHash(program), configHash(spec));
  });
});
