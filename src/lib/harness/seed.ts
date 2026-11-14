import { SEED_CONFIGS, suiteById } from "./data.ts";
import { executeRun } from "./engine.ts";
import type { BenchTask, ExecutionRun, Experiment, HarnessConfig, Injection } from "./types";

export function buildExperiment(input: {
  id: string;
  name: string;
  note: string;
  suiteId: string;
  versionIds: string[];
  seed: number;
  createdAt: string;
  configs: HarnessConfig[];
  injection?: Injection;
  customTasks?: BenchTask[];
  repeats?: number;
}): Experiment {
  const suite = suiteById(input.suiteId, input.customTasks ?? []);
  if (!suite) throw new Error(`Unknown suite ${input.suiteId}`);
  const repeats = Math.max(1, Math.min(8, Math.round(input.repeats ?? 1)));
  const runs: ExecutionRun[] = [];
  for (let trial = 0; trial < repeats; trial++) {
    for (const task of suite.tasks) {
      for (const versionId of input.versionIds) {
        const config = input.configs.find((item) => item.versions.some((version) => version.id === versionId));
        if (!config) throw new Error(`Unknown version ${versionId}`);
        runs.push(
          executeRun({
            experimentId: input.id,
            suiteId: suite.id,
            task,
            config,
            versionId,
            seed: input.seed,
            injection: input.injection,
            startedAt: input.createdAt,
            trial,
          }),
        );
      }
    }
  }
  return {
    id: input.id,
    name: input.name,
    note: input.note,
    suiteId: suite.id,
    versionIds: input.versionIds,
    seed: input.seed,
    repeats,
    injection: input.injection && input.injection !== "none" ? input.injection : "none",
    status: "complete",
    createdAt: input.createdAt,
    runs,
  };
}

export function seedExperiments(configs: HarnessConfig[] = SEED_CONFIGS): Experiment[] {
  return [
    buildExperiment({
      id: "exp_coding_verify",
      name: "Verify-and-repair vs generation-only",
      note: "Same repository tasks and the same model. Only the harness changes.",
      suiteId: "suite_coding",
      versionIds: ["hv_generation_v1", "hv_verify_v1"],
      seed: 7,
      createdAt: "2026-10-08T16:20:00.000Z",
      configs,
    }),
    buildExperiment({
      id: "exp_general_retrieval",
      name: "Retrieval harness vs chat loop",
      note: "Tool coverage, retrieval, and an evidence gate against the general-agent suite.",
      suiteId: "suite_general",
      versionIds: ["hv_chat_v1", "hv_retrieval_v1"],
      seed: 11,
      createdAt: "2026-10-07T10:05:00.000Z",
      configs,
    }),
  ];
}
