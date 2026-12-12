export type AdapterType = "general_agent" | "coding_agent";

export type ContextStrategy =
  | "full-history"
  | "sliding-window"
  | "summary"
  | "retrieval"
  | "repository-aware";

export type Injection =
  | "none"
  | "tool_error"
  | "timeout"
  | "malformed"
  | "missing_context"
  | "test_failure";

export type FailureCategory =
  | "tool_selection"
  | "tool_argument"
  | "retrieval"
  | "context_assembly"
  | "state_memory"
  | "retry_loop"
  | "verification"
  | "sandbox_environment"
  | "policy"
  | "run_limit"
  | "insufficient_evidence";

export type AdapterProgram = "general_loop" | "coding_loop" | "script";

export type HarnessSpec = {
  model: {
    provider: string;
    modelId: string;
    temperature: number;
  };
  execution: {
    maxSteps: number;
    maxRetries: number;
    timeoutSeconds: number;
    maxCostUsd: number;
  };
  tools: string[];
  context: {
    strategy: ContextStrategy;
  };
  verification: {
    runAcceptanceTests: boolean;
    requireTestReport: boolean;
    schemaCheck: boolean;
    evidenceRequired: boolean;
  };
  security: {
    sandbox: "none" | "disposable";
    networkAccess: "open" | "restricted" | "none";
  };
  control: {
    stopOnError: boolean;
  };
  runtime: {
    program: AdapterProgram;
    script: string;
  };
};

export type HarnessVersion = {
  id: string;
  version: number;
  hash: string;
  createdAt: string;
  note: string;
  spec: HarnessSpec;
};

export type HarnessConfig = {
  id: string;
  name: string;
  adapter: AdapterType;
  description: string;
  versions: HarnessVersion[];
};

export type GraderCheck =
  | { type: "tool_called"; tool: string }
  | { type: "fact_held" }
  | { type: "evidence_cited" }
  | { type: "tests_passed" }
  | { type: "patch_applied" }
  | { type: "command_finished" }
  | { type: "answer_includes"; text: string }
  | { type: "score_passed"; scorer: string };

export type BenchTask = {
  id: string;
  name: string;
  family: string;
  difficulty: "low" | "medium" | "high";
  summary: string;
  grader: string;
  requiredTools: string[];
  goodContext: ContextStrategy[];
  baseSteps: number;
  baseTokens: number;
  requiresVerification: boolean;
  evidenceRequired: boolean;
  needsShell: boolean;
  minTimeout: number;
  injection: Injection;
  /** Set on tasks you add. Built-in tasks derive checks from the fields above. */
  checks?: GraderCheck[];
  /** Revealed answer, only if the adapter actually holds the fact. */
  answer?: string;
  track?: AdapterType;
};

export type Suite = {
  id: string;
  name: string;
  domain: AdapterType;
  version: string;
  summary: string;
  tasks: BenchTask[];
};

export type TraceEvent = {
  id: string;
  parentId: string | null;
  type:
    | "run_start"
    | "model_call"
    | "tool_call"
    | "tool_result"
    | "state"
    | "retry"
    | "claim"
    | "verification"
    | "error"
    | "run_end";
  timestampMs: number;
  title: string;
  payload: Record<string, string | number | boolean>;
};

export type Assertion = {
  name: string;
  passed: boolean;
  detail: string;
};

export type FailureDiagnosis = {
  category: FailureCategory;
  summary: string;
  evidenceIds: string[];
};

export type EvaluationResult = {
  graderVersion: string;
  passed: boolean;
  assertions: Assertion[];
};

export type ExecutionRun = {
  id: string;
  experimentId: string;
  taskId: string;
  suiteId: string;
  harnessVersionId: string;
  configId: string;
  configName: string;
  versionNumber: number;
  versionHash: string;
  adapter: AdapterType;
  /** Missing on imported runs: their harness config is not a HarnessSpec. */
  specSnapshot?: HarnessSpec;
  status: "passed" | "failed";
  startedAt: string;
  durationMs: number;
  /** False when an imported run had neither durationMs nor a time on every event. Then durationMs is 0 and means nothing. */
  timed?: boolean;
  costUsd: number;
  /** False when an imported run left costUsd out. Then costUsd is 0 and means nothing. */
  costReported?: boolean;
  tokens: number;
  toolCalls: number;
  retries: number;
  loop: boolean;
  policyViolated: boolean;
  recoveredFrom: Injection | null;
  /** From `outcome.hallucinated` in a runs file. Null or missing when the file did not judge it. */
  hallucinated?: boolean | null;
  events: TraceEvent[];
  evaluation: EvaluationResult;
  diagnosis: FailureDiagnosis | null;
  /** 0 is the stable pass. Later repeats can move when temperature is above zero. */
  trial: number;
};

export type Experiment = {
  id: string;
  name: string;
  note: string;
  suiteId: string;
  versionIds: string[];
  seed: number;
  /** How many times each task was run. Missing on older saved experiments means 1. */
  repeats: number;
  injection: Injection;
  status: "running" | "complete";
  createdAt: string;
  runs: ExecutionRun[];
  /** Missing on older saved experiments means simulated. */
  source?: "simulated" | "imported";
  /** Imported experiments carry their own tasks instead of pointing at a suite. */
  tasks?: ExperimentTask[];
  /** Imported experiments carry their own harnesses instead of pointing at saved versions. */
  harnesses?: ImportedHarness[];
};

/** The part of a task an experiment page needs. */
export type ExperimentTask = Pick<BenchTask, "id" | "name" | "family" | "grader"> & { checks?: GraderCheck[] };

export type ImportedHarness = {
  versionId: string;
  name: string;
  /** Hash of the config the file supplied. Null when it supplied none. */
  hash: string | null;
  config: Record<string, unknown> | null;
};

export type LabRun = {
  id: string;
  createdAt: string;
  injection: Exclude<Injection, "none">;
  run: ExecutionRun;
};
