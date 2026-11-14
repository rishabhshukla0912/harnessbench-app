import { create } from "zustand";
import { persist } from "zustand/middleware";
import { defaultSpec, SEED_CONFIGS, taskById, withRuntime } from "./data";
import { readBundle } from "./export";
import { executeRun } from "./engine";
import { configHash } from "./hash";
import { parseRunsFile } from "./ingest";
import { SAMPLE_RUNS } from "./sample-runs";
import { buildExperiment, seedExperiments } from "./seed";
import type { AdapterType, BenchTask, Experiment, HarnessConfig, HarnessSpec, Injection, LabRun } from "./types";

type DraftExperiment = {
  name: string;
  note: string;
  suiteId: string;
  versionIds: string[];
  seed: number;
  injection: Injection;
  repeats: number;
};

type State = {
  configs: HarnessConfig[];
  experiments: Experiment[];
  labRuns: LabRun[];
  customTasks: BenchTask[];
  saveVersion: (
    configId: string,
    spec: HarnessSpec,
    note: string,
  ) => { ok: true; versionId: string } | { ok: false; reason: string };
  createConfig: (input: { name: string; adapter: AdapterType; description: string }) => string;
  runExperiment: (draft: DraftExperiment) => string;
  finishRunning: (id: string) => void;
  runLab: (input: { versionId: string; taskId: string; injection: Exclude<Injection, "none"> }) => string;
  addTask: (task: BenchTask) => string | null;
  removeTask: (id: string) => void;
  importBundle: (raw: unknown) => string;
  reset: () => void;
};

const seedState = () => ({
  configs: SEED_CONFIGS,
  experiments: [...sampleExperiment(), ...seedExperiments(SEED_CONFIGS)],
  labRuns: [] as LabRun[],
  customTasks: [] as BenchTask[],
});

/** The sample runs file, imported, so a fresh workspace opens on real-format data rather than the simulator. */
function sampleExperiment(): Experiment[] {
  const parsed = parseRunsFile(SAMPLE_RUNS, SAMPLE_RUNS.createdAt);
  return "error" in parsed ? [] : [parsed.experiment];
}

function normalizeConfig(config: HarnessConfig): HarnessConfig {
  return {
    ...config,
    versions: config.versions.map((version) => {
      const hadProgram = Boolean(version.spec.runtime?.program);
      const spec = withRuntime(version.spec, config.adapter);
      return { ...version, spec, hash: hadProgram ? version.hash : configHash(spec) };
    }),
  };
}

export const useBench = create<State>()(
  persist(
    (set, get) => ({
      ...seedState(),
      saveVersion: (configId, spec, note) => {
        const config = get().configs.find((item) => item.id === configId);
        if (!config) return { ok: false, reason: "That harness is gone." };
        const nextSpec = withRuntime(spec, config.adapter);
        const hash = configHash(nextSpec);
        const latest = config.versions[config.versions.length - 1];
        if (latest && latest.hash === hash) {
          return { ok: false, reason: "This matches the latest version. Change a knob before saving." };
        }
        const versionId = `hv_${configId}_v${config.versions.length + 1}_${hash.slice(0, 4)}`;
        const version = {
          id: versionId,
          version: config.versions.length + 1,
          hash,
          createdAt: new Date().toISOString(),
          note: note.trim() || "Saved from the editor.",
          spec: nextSpec,
        };
        set({
          configs: get().configs.map((item) =>
            item.id === configId ? { ...item, versions: [...item.versions, version] } : item,
          ),
        });
        return { ok: true, versionId };
      },
      createConfig: ({ name, adapter, description }) => {
        const id = `cfg_${Math.random().toString(36).slice(2, 8)}`;
        const spec = defaultSpec(adapter);
        const createdAt = new Date().toISOString();
        const next: HarnessConfig = {
          id,
          name: name.trim() || "Untitled harness",
          adapter,
          description: description.trim() || "New harness. Save a version, then run it against a suite.",
          versions: [
            {
              id: `hv_${id}_v1`,
              version: 1,
              hash: configHash(spec),
              createdAt,
              note: "Initial version.",
              spec,
            },
          ],
        };
        set({ configs: [next, ...get().configs] });
        return id;
      },
      runExperiment: (draft) => {
        const id = `exp_${Date.now().toString(36)}`;
        const createdAt = new Date().toISOString();
        const pending: Experiment = {
          id,
          name: draft.name.trim() || "Untitled experiment",
          note: draft.note.trim(),
          suiteId: draft.suiteId,
          versionIds: draft.versionIds,
          seed: draft.seed,
          repeats: clampRepeats(draft.repeats),
          injection: draft.injection,
          status: "running",
          createdAt,
          runs: [],
        };
        set({ experiments: [pending, ...get().experiments] });
        window.setTimeout(() => get().finishRunning(id), 680);
        return id;
      },
      finishRunning: (id) => {
        const current = get().experiments.find((item) => item.id === id);
        if (!current || current.status === "complete") return;
        const finished = buildExperiment({
          id: current.id,
          name: current.name,
          note: current.note,
          suiteId: current.suiteId,
          versionIds: current.versionIds,
          seed: current.seed,
          createdAt: current.createdAt,
          configs: get().configs,
          injection: current.injection,
          customTasks: get().customTasks,
          repeats: current.repeats ?? 1,
        });
        set({
          experiments: get().experiments.map((item) => (item.id === id ? finished : item)),
        });
      },
      runLab: ({ versionId, taskId, injection }) => {
        const located = taskById(taskId, get().customTasks);
        const config = get().configs.find((item) => item.versions.some((version) => version.id === versionId));
        if (!located || !config) return "";
        const id = `lab_${Date.now().toString(36)}`;
        const createdAt = new Date().toISOString();
        const run = executeRun({
          experimentId: id,
          suiteId: located.suite.id,
          task: located.task,
          config,
          versionId,
          seed: 3,
          injection,
          startedAt: createdAt,
        });
        const entry: LabRun = { id, createdAt, injection, run };
        set({ labRuns: [entry, ...get().labRuns].slice(0, 12) });
        return run.id;
      },
      addTask: (task) => {
        const name = task.name.trim();
        if (!name || !task.track || !task.checks?.length) return null;
        if (task.checks.some((check) => check.type === "tool_called" && !check.tool)) return null;
        if (task.checks.some((check) => check.type === "answer_includes" && !check.text.trim())) return null;
        const id = `mine_${Date.now().toString(36)}`;
        const next: BenchTask = {
          ...task,
          id,
          name,
          family: "Custom",
          grader: task.grader.trim() || "Custom checklist.",
          checks: task.checks,
          track: task.track,
        };
        set({ customTasks: [next, ...get().customTasks] });
        return id;
      },
      removeTask: (id) => {
        set({ customTasks: get().customTasks.filter((task) => task.id !== id) });
      },
      importBundle: (raw) => {
        const parsed = readBundle(raw);
        if ("error" in parsed) return parsed.error;
        const merge = <T extends { id: string }>(current: T[], incoming: T[]): T[] => {
          const incomingIds = new Set(incoming.map((item) => item.id));
          return [...incoming, ...current.filter((item) => !incomingIds.has(item.id))];
        };
        const before = {
          configs: get().configs,
          customTasks: get().customTasks,
          experiments: get().experiments,
          labRuns: get().labRuns,
        };
        try {
          set({
            configs: merge(before.configs, parsed.configs).map(normalizeConfig),
            customTasks: merge(before.customTasks, parsed.customTasks),
            experiments: merge(before.experiments, parsed.experiments),
            labRuns: merge(before.labRuns, parsed.labRuns).slice(0, 12),
          });
        } catch {
          // The in-memory state changed before the browser refused to save it.
          // Put it back so the page matches what will survive a reload.
          try {
            set(before);
          } catch {
            // Saving the old state can fail too. The page still shows it.
          }
          return "The browser would not save this import. Its storage is full. Import a smaller file, or export the workspace and reset it.";
        }
        return parsed.label;
      },
      reset: () => set(seedState()),
    }),
    {
      name: "harnessbench-v2",
      partialize: (state) => ({
        configs: state.configs,
        experiments: state.experiments,
        labRuns: state.labRuns,
        customTasks: state.customTasks,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<Pick<State, "configs" | "experiments" | "labRuns" | "customTasks">>;
        return {
          ...current,
          configs: (saved.configs ?? current.configs).map(normalizeConfig),
          experiments: (saved.experiments ?? current.experiments).map((experiment) => ({
            ...experiment,
            repeats: experiment.repeats ?? 1,
          })),
          labRuns: saved.labRuns ?? current.labRuns,
          customTasks: saved.customTasks ?? [],
        };
      },
    },
  ),
);

export function findRun(runId: string) {
  const { experiments, labRuns, configs } = useBench.getState();
  for (const experiment of experiments) {
    const run = experiment.runs.find((item) => item.id === runId);
    if (run) return { run, experiment, lab: null as LabRun | null, configs };
  }
  for (const lab of labRuns) {
    if (lab.run.id === runId) return { run: lab.run, experiment: null, lab, configs };
  }
  return null;
}

function clampRepeats(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(5, Math.round(value)));
}
