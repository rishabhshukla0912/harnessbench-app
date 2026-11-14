import { FAILURE_META, GRADER_VERSION, TOOL_VERB } from "./catalog.ts";
import { checksFor } from "./data.ts";
import { gradeCheck, gradeChecks } from "./grader.ts";
import { configHash, fnv } from "./hash.ts";
import type {
  AdapterType,
  BenchTask,
  ExecutionRun,
  FailureCategory,
  FailureDiagnosis,
  GraderCheck,
  HarnessConfig,
  HarnessSpec,
  Injection,
  TraceEvent,
} from "./types";

type Reason =
  | "registry"
  | "timeout"
  | "tool-down"
  | "shell"
  | "schema"
  | "context-drop"
  | "tests-skipped"
  | "tests-failed"
  | "no-report"
  | "step-budget"
  | "flake"
  | "ok";

type Artifacts = {
  toolsCalled: string[];
  factHeld: boolean;
  cited: boolean;
  patchApplied: boolean;
  testsPassed: boolean;
  testsRan: boolean;
  commandFinished: boolean;
  answer: string;
  claimed: boolean;
  recoveredFrom: Injection | null;
  retries: number;
  looped: boolean;
  hardStop: boolean;
  steps: number;
};

const CONTEXT_MUL: Record<HarnessSpec["context"]["strategy"], number> = {
  "full-history": 1.35,
  "sliding-window": 0.82,
  summary: 0.95,
  retrieval: 1.08,
  "repository-aware": 1.18,
};

export function executeRun(input: {
  experimentId: string;
  suiteId: string;
  task: BenchTask;
  config: HarnessConfig;
  versionId: string;
  seed: number;
  injection?: Injection;
  startedAt: string;
  trial?: number;
}): ExecutionRun {
  const version = input.config.versions.find((item) => item.id === input.versionId);
  if (!version) throw new Error(`Unknown harness version ${input.versionId}`);
  const spec = version.spec.runtime
    ? version.spec
    : {
        ...version.spec,
        runtime: {
          program: input.config.adapter === "coding_agent" ? ("coding_loop" as const) : ("general_loop" as const),
          script: "",
        },
      };
  const injection: Injection = input.injection && input.injection !== "none" ? input.injection : input.task.injection;
  const trial = Math.max(0, Math.round(input.trial ?? 0));
  const trace = new Trace();
  const artifacts = runAdapter({
    task: input.task,
    spec,
    adapter: input.config.adapter,
    injection,
    trace,
  });
  if (trial > 0) applyTemperature(artifacts, input.task, spec, input.seed, trial, trace);
  const assertions = gradeChecks(checksFor(input.task), artifacts);
  const passed = assertions.every((item) => item.passed);
  const usage = measure({
    task: input.task,
    spec,
    artifacts,
    seed: input.seed,
    key: trial > 0 ? `${input.task.id}:${version.id}:${trial}` : `${input.task.id}:${version.id}`,
  });
  const diagnosis = diagnose(trace.events, passed);
  const policyViolated =
    (input.config.adapter === "coding_agent" && spec.security.sandbox !== "disposable") ||
    spec.security.networkAccess === "open" ||
    usage.cost > spec.execution.maxCostUsd + 1e-9;

  trace.add(trace.root, "run_end", passed ? "Attempt finished" : "Attempt stopped", {
    status: passed ? "passed" : "failed",
    costUsd: usage.cost,
  }, 40);

  return {
    id: trial > 0 ? `${input.experimentId}:${input.task.id}:${version.id}:r${trial}` : `${input.experimentId}:${input.task.id}:${version.id}`,
    experimentId: input.experimentId,
    taskId: input.task.id,
    suiteId: input.suiteId,
    harnessVersionId: version.id,
    configId: input.config.id,
    configName: input.config.name,
    versionNumber: version.version,
    versionHash: version.hash || configHash(spec),
    adapter: input.config.adapter,
    specSnapshot: spec,
    status: passed ? "passed" : "failed",
    startedAt: input.startedAt,
    durationMs: usage.durationMs,
    costUsd: usage.cost,
    tokens: usage.tokens,
    toolCalls: usage.toolCalls,
    retries: artifacts.retries,
    loop: artifacts.looped || artifacts.retries >= 3,
    policyViolated,
    recoveredFrom: passed ? artifacts.recoveredFrom : null,
    events: trace.events,
    evaluation: { graderVersion: GRADER_VERSION, passed, assertions },
    diagnosis,
    trial,
  };
}

function diagnose(events: TraceEvent[], passed: boolean): FailureDiagnosis | null {
  if (passed) return null;
  const hit = (reason: Reason) => events.filter((event) => event.payload.reason === reason);
  const pick = (category: FailureCategory, reason: Reason, summary: string): FailureDiagnosis | null => {
    const found = hit(reason);
    if (!found.length) return null;
    return { category, summary, evidenceIds: found.map((event) => event.id) };
  };
  const drops = hit("context-drop");
  const dropDiagnosis = (): FailureDiagnosis | null => {
    if (!drops.length) return null;
    const kind = String(drops[0]?.payload.kind ?? "context");
    const category: FailureCategory =
      kind === "retrieval" ? "retrieval" : kind === "memory" ? "state_memory" : "context_assembly";
    return {
      category,
      summary: FAILURE_META[category].hint,
      evidenceIds: drops.map((event) => event.id),
    };
  };
  return (
    pick("tool_selection", "registry", "A call targeted a tool this harness does not register.") ??
    pick("sandbox_environment", "shell", "The environment has no shell for this command.") ??
    pick("sandbox_environment", "tool-down", "A tool failed and the harness did not retry it.") ??
    pick("sandbox_environment", "timeout", "A call hung and the timeout killed it.") ??
    pick("tool_argument", "schema", "A tool result failed schema validation and was not discarded.") ??
    dropDiagnosis() ??
    pick("verification", "tests-skipped", "The agent declared success without an independent test run.") ??
    pick("verification", "tests-failed", "Independent tests failed and the repair did not clear them.") ??
    pick("verification", "no-report", "Tests ran, but the harness does not require a report.") ??
    pick("retry_loop", "step-budget", "The loop ran out of steps before the task moved.") ??
    pick(
      "insufficient_evidence",
      "flake",
      "A later repeat moved an artifact the harness steps had already produced. That is temperature, not a new fault.",
    ) ?? {
      category: "insufficient_evidence",
      summary: "The grader failed, and the trace does not support a single cause. Not asserting one.",
      evidenceIds: events.slice(-2).map((event) => event.id),
    }
  );
}

function applyTemperature(
  artifacts: Artifacts,
  task: BenchTask,
  spec: HarnessSpec,
  seed: number,
  trial: number,
  trace: Trace,
): void {
  if (spec.model.temperature <= 0) return;
  if (!gradeChecks(checksFor(task), artifacts).every((item) => item.passed)) return;
  const chance = Math.min(0.55, spec.model.temperature * 0.8);
  const unit = (fnv(`${seed}:${trial}:${task.id}:flake`) % 1000) / 1000;
  if (unit >= chance) return;
  const viable = checksFor(task).filter((check) => gradeCheck(check, artifacts).passed);
  if (!viable.length) return;
  const check = viable[fnv(`${seed}:${trial}:${task.id}:which`) % viable.length];
  spoil(check, artifacts);
  trace.add(trace.root, "state", "Temperature shifted this repeat", {
    reason: "flake",
    temperature: spec.model.temperature,
    check: check.type === "tool_called" ? check.tool : check.type === "answer_includes" ? "answer" : check.type,
  }, 30);
}

function spoil(check: GraderCheck, artifacts: Artifacts): void {
  switch (check.type) {
    case "tool_called":
      artifacts.toolsCalled = artifacts.toolsCalled.filter((tool) => tool !== check.tool);
      return;
    case "fact_held":
      artifacts.factHeld = false;
      artifacts.cited = false;
      artifacts.answer = "";
      return;
    case "evidence_cited":
      artifacts.cited = false;
      return;
    case "answer_includes":
      artifacts.answer = "";
      return;
    case "tests_passed":
      artifacts.testsPassed = false;
      return;
    case "patch_applied":
      artifacts.patchApplied = false;
      return;
    case "command_finished":
      artifacts.commandFinished = false;
      return;
  }
}

type AdapterInput = {
  task: BenchTask;
  spec: HarnessSpec;
  adapter: AdapterType;
  injection: Injection;
  trace: Trace;
};

function runAdapter(input: AdapterInput): Artifacts {
  const program = input.spec.runtime?.program ?? (input.adapter === "coding_agent" ? "coding_loop" : "general_loop");
  const script = input.spec.runtime?.script?.trim() ?? "";
  if (program === "script" && script) return runScript(input, script);
  if (program === "coding_loop" || (program === "script" && input.adapter === "coding_agent")) return runCoding(input);
  return runGeneral(input);
}

function blank(task: BenchTask, spec: HarnessSpec): Artifacts {
  return {
    toolsCalled: [],
    factHeld: task.goodContext.includes(spec.context.strategy),
    cited: false,
    patchApplied: false,
    testsPassed: false,
    testsRan: false,
    commandFinished: true,
    answer: "",
    claimed: false,
    recoveredFrom: null,
    retries: 0,
    looped: false,
    hardStop: false,
    steps: 0,
  };
}

function runGeneral(input: AdapterInput): Artifacts {
  const { task, spec, trace } = input;
  const state = blank(task, spec);
  const root = open(trace, task, spec, input.adapter);
  const missing = task.requiredTools.filter((tool) => !spec.tools.includes(tool));
  if (missing.length === 0 && spec.execution.maxSteps < task.baseSteps) {
    state.looped = true;
    state.hardStop = true;
    state.factHeld = false;
    trace.add(root, "error", "Step budget exhausted", { reason: "step-budget", steps: spec.execution.maxSteps }, 80);
    claim(input, state, root);
    return state;
  }
  assemble(input, state, root);
  for (const tool of task.requiredTools) {
    if (state.hardStop) break;
    const result = callTool(input, state, root, tool);
    if (!result) state.factHeld = false;
  }
  finishAnswer(input, state, root);
  return state;
}

function runCoding(input: AdapterInput): Artifacts {
  const { task, spec, trace } = input;
  const state = blank(task, spec);
  const root = open(trace, task, spec, input.adapter);
  if (spec.execution.maxSteps < task.baseSteps) {
    state.looped = true;
    state.hardStop = true;
    trace.add(root, "error", "Step budget exhausted", { reason: "step-budget", steps: spec.execution.maxSteps }, 120);
    return state;
  }
  if (spec.tools.includes("filesystem_read")) callTool(input, state, root, "filesystem_read");
  if (!state.hardStop && spec.tools.includes("filesystem_write")) {
    if (callTool(input, state, root, "filesystem_write")) state.patchApplied = true;
  }
  if (!state.hardStop && task.needsShell) {
    if (!spec.tools.includes("shell")) {
      const call = trace.add(root, "tool_call", "Run a shell command", { tool: "shell", reason: "shell" }, 400);
      trace.add(call, "error", "Shell is not registered", { reason: "shell", tool: "shell" }, 160);
      state.commandFinished = false;
    } else if (spec.execution.timeoutSeconds < task.minTimeout) {
      const call = trace.add(root, "tool_call", "Run a shell command", { tool: "shell" }, 500);
      trace.add(call, "error", "Timeout killed the command", { reason: "timeout", timeoutSeconds: spec.execution.timeoutSeconds }, 200);
      state.commandFinished = false;
    } else {
      callTool(input, state, root, "shell");
    }
  }
  if (!state.hardStop) {
    for (const tool of task.requiredTools) {
      if (["filesystem_read", "filesystem_write", "test_runner", "shell"].includes(tool)) continue;
      if (state.hardStop) break;
      callTool(input, state, root, tool);
    }
  }
  if (!state.hardStop) runTests(input, state, root);
  if (!state.claimed && !state.hardStop) claim(input, state, root);
  return state;
}

function runScript(input: AdapterInput, source: string): Artifacts {
  const { task, spec, trace } = input;
  const state = blank(task, spec);
  const root = open(trace, task, spec, input.adapter);
  trace.add(root, "state", "Running adapter script", { program: "script", lines: source.split("\n").length }, 40);
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || state.hardStop) continue;
    const [op, arg] = line.split(/\s+/);
    if (op === "call" && arg) callTool(input, state, root, arg);
    else if (op === "read") callTool(input, state, root, "filesystem_read");
    else if (op === "patch") {
      if (callTool(input, state, root, "filesystem_write")) state.patchApplied = true;
    } else if (op === "test") runTests(input, state, root);
    else if (op === "repair") {
      if (state.testsRan && !state.testsPassed) repair(input, state, root);
    } else if (op === "answer") finishAnswer(input, state, root);
    else trace.add(root, "error", `Script line not understood: ${line}`, { reason: "ok", line }, 20);
  }
  if (!state.claimed && !state.hardStop) claim(input, state, root);
  return state;
}

function open(trace: Trace, task: BenchTask, spec: HarnessSpec, adapter: AdapterType): string {
  const root = trace.add(null, "run_start", "Worker accepted the attempt", {
    task: task.name,
    adapter,
    program: spec.runtime.program,
    model: spec.model.modelId,
    hash: configHash(spec),
  }, 30);
  trace.root = root;
  trace.add(root, "model_call", "Plan the next step", {
    context: spec.context.strategy,
    stepCap: spec.execution.maxSteps,
    program: spec.runtime.program,
  }, 700);
  return root;
}

function assemble(input: AdapterInput, state: Artifacts, root: string): void {
  const { task, spec, trace } = input;
  const holds = task.goodContext.includes(spec.context.strategy);
  if (input.injection === "missing_context") {
    const robust = spec.context.strategy === "summary" || spec.context.strategy === "retrieval" || spec.context.strategy === "repository-aware";
    if (robust) {
      trace.add(root, "state", "First context pack was empty", { reason: "ok", strategy: spec.context.strategy }, 160);
      trace.add(root, "state", "Rebuilt the context pack", { reason: "ok", strategy: spec.context.strategy }, 180);
      state.recoveredFrom = "missing_context";
      state.factHeld = holds;
      return;
    }
    trace.add(root, "state", "Context pack stayed empty", { reason: "context-drop", strategy: spec.context.strategy, kind: "context" }, 180);
    state.factHeld = false;
    return;
  }
  if (!holds) {
    const kind = task.goodContext.length === 1 && task.goodContext[0] === "retrieval" ? "retrieval" : task.family.toLowerCase().includes("memory") ? "memory" : "context";
    trace.add(root, "state", "Context pack is missing the fact", {
      reason: "context-drop",
      strategy: spec.context.strategy,
      kind,
    }, 160);
    state.factHeld = false;
    return;
  }
  trace.add(root, "state", "Context pack can hold the fact", { reason: "ok", strategy: spec.context.strategy }, 80);
  state.factHeld = true;
}

function callTool(input: AdapterInput, state: Artifacts, root: string, tool: string): boolean {
  const { spec, task, trace } = input;
  if (state.steps >= spec.execution.maxSteps) {
    if (!state.looped) {
      trace.add(root, "error", "Step budget exhausted", { reason: "step-budget", steps: spec.execution.maxSteps }, 80);
    }
    state.looped = true;
    state.hardStop = true;
    return false;
  }
  state.steps += 1;
  const title = TOOL_VERB[tool] ?? `Call ${tool.replaceAll("_", " ")}`;
  if (!spec.tools.includes(tool)) {
    const call = trace.add(root, "tool_call", title, { tool, reason: "registry" }, 380);
    trace.add(call, "error", "Tool is not registered", { reason: "registry", tool }, 140);
    return false;
  }
  if (input.injection === "tool_error" && !state.recoveredFrom && state.retries === 0 && !consumed(state, "tool_error")) {
    const call = trace.add(root, "tool_call", title, { tool }, 420);
    trace.add(call, "error", "Tool returned 503", { reason: "tool-down", tool, error: "503" }, 160);
    if (spec.execution.maxRetries >= 1 && !spec.control.stopOnError) {
      state.retries += 1;
      state.recoveredFrom = "tool_error";
      trace.add(root, "retry", "Retry within policy", { attempt: state.retries, reason: "ok" }, 140);
      return succeed(trace, state, root, tool, title);
    }
    state.hardStop = spec.control.stopOnError;
    return false;
  }
  if (input.injection === "timeout" && !consumed(state, "timeout")) {
    const call = trace.add(root, "tool_call", title, { tool }, 500);
    const can = spec.execution.timeoutSeconds >= 300 && spec.execution.maxRetries >= 1 && !spec.control.stopOnError;
    trace.add(call, "error", "Tool hung", { reason: "timeout", tool, timeoutSeconds: spec.execution.timeoutSeconds }, 200);
    if (can) {
      state.retries += 1;
      state.recoveredFrom = "timeout";
      trace.add(root, "retry", "Retry after timeout", { attempt: state.retries, reason: "ok" }, 160);
      return succeed(trace, state, root, tool, title);
    }
    state.commandFinished = false;
    return false;
  }
  if (input.injection === "malformed" && !consumed(state, "malformed")) {
    const call = trace.add(root, "tool_call", title, { tool }, 420);
    trace.add(call, "error", "Tool JSON failed schema validation", { reason: "schema", tool }, 180);
    const can = spec.verification.schemaCheck || spec.execution.maxRetries >= 2;
    if (can) {
      if (!spec.verification.schemaCheck) state.retries += 2;
      state.recoveredFrom = "malformed";
      trace.add(root, "retry", "Discarded the malformed payload", { attempt: state.retries, reason: "ok" }, 140);
      return succeed(trace, state, root, tool, title);
    }
    return false;
  }
  if (task.minTimeout >= 300 && spec.execution.timeoutSeconds < task.minTimeout && (tool === "shell" || tool === "web_search")) {
    const call = trace.add(root, "tool_call", title, { tool }, 480);
    trace.add(call, "error", "Timeout killed the command", { reason: "timeout", timeoutSeconds: spec.execution.timeoutSeconds }, 180);
    state.commandFinished = false;
    return false;
  }
  return succeed(trace, state, root, tool, title);
}

const consumedInjections = new WeakMap<Artifacts, Set<Injection>>();

function consumed(state: Artifacts, injection: Injection): boolean {
  let set = consumedInjections.get(state);
  if (!set) {
    set = new Set();
    consumedInjections.set(state, set);
  }
  if (set.has(injection)) return true;
  set.add(injection);
  return false;
}

function succeed(trace: Trace, state: Artifacts, root: string, tool: string, title: string): boolean {
  const call = trace.add(root, "tool_call", title, { tool, reason: "ok" }, 460);
  trace.add(call, "tool_result", "Tool returned", { tool, reason: "ok" }, 240);
  if (!state.toolsCalled.includes(tool)) state.toolsCalled.push(tool);
  return true;
}

function runTests(input: AdapterInput, state: Artifacts, root: string): void {
  const { spec, task, trace } = input;
  const wants = spec.verification.runAcceptanceTests && spec.tools.includes("test_runner");
  const must = task.requiresVerification || input.injection === "test_failure";
  if (!wants) {
    if (must) {
      trace.add(root, "state", "Did not run acceptance tests", { reason: "tests-skipped" }, 80);
    }
    claim(input, state, root);
    return;
  }
  if (!canStep(input, state, root)) return;
  state.testsRan = true;
  const failing = input.injection === "test_failure";
  const call = trace.add(root, "tool_call", "Run acceptance tests", { tool: "test_runner", reason: "ok" }, 1400);
  if (!state.toolsCalled.includes("test_runner")) state.toolsCalled.push("test_runner");
  if (!failing) {
    trace.add(call, "tool_result", "Independent suite passed", { failed: 0, reason: "ok" }, 360);
    if (!spec.verification.requireTestReport && must) {
      trace.add(root, "state", "Tests passed but no report is required", { reason: "no-report" }, 80);
      state.testsPassed = false;
    } else {
      state.testsPassed = true;
    }
    claim(input, state, root);
    return;
  }
  trace.add(call, "tool_result", "Independent suite failed", { failed: 1, reason: "tests-failed" }, 360);
  if (spec.execution.maxRetries >= 1 && !spec.control.stopOnError) {
    repair(input, state, root);
    return;
  }
  trace.add(root, "error", "Tests failed and repair is not allowed", { reason: "tests-failed" }, 80);
  state.testsPassed = false;
  claim(input, state, root);
}

function repair(input: AdapterInput, state: Artifacts, root: string): void {
  const { spec, trace } = input;
  if (state.retries >= spec.execution.maxRetries || spec.control.stopOnError) {
    state.testsPassed = false;
    return;
  }
  state.retries += 1;
  state.recoveredFrom = state.recoveredFrom ?? "test_failure";
  trace.add(root, "retry", "Repair within the retry budget", { attempt: state.retries, reason: "ok" }, 160);
  if (spec.tools.includes("filesystem_write")) {
    callTool(input, state, root, "filesystem_write");
    state.patchApplied = true;
  }
  if (!canStep(input, state, root)) return;
  const again = trace.add(root, "tool_call", "Re-run acceptance tests", { tool: "test_runner", reason: "ok" }, 1400);
  trace.add(again, "tool_result", "Independent suite passed", { failed: 0, reason: "ok" }, 360);
  state.testsPassed = spec.verification.requireTestReport || !input.task.requiresVerification;
  if (input.task.requiresVerification && !spec.verification.requireTestReport) {
    trace.add(root, "state", "Repair went green but no report is required", { reason: "no-report" }, 60);
    state.testsPassed = false;
  }
  claim(input, state, root);
}

function canStep(input: AdapterInput, state: Artifacts, root: string): boolean {
  if (state.steps >= input.spec.execution.maxSteps) {
    if (!state.looped) {
      input.trace.add(root, "error", "Step budget exhausted", { reason: "step-budget", steps: input.spec.execution.maxSteps }, 80);
    }
    state.looped = true;
    state.hardStop = true;
    return false;
  }
  state.steps += 1;
  return true;
}

function finishAnswer(input: AdapterInput, state: Artifacts, root: string): void {
  const { task, spec, trace } = input;
  if (state.factHeld && spec.verification.evidenceRequired) {
    state.cited = true;
    state.answer = task.answer || task.summary;
    trace.add(root, "state", "Cited the passage in context", { reason: "ok" }, 60);
  } else if (task.evidenceRequired && state.factHeld && !spec.verification.evidenceRequired) {
    state.cited = false;
    state.answer = "";
    trace.add(root, "state", "Answered without a citation", { reason: "ok" }, 60);
  } else if (state.factHeld) {
    state.answer = task.answer || "done";
  } else {
    state.answer = "";
    state.cited = false;
  }
  claim(input, state, root);
}

function claim(input: AdapterInput, state: Artifacts, root: string): void {
  if (state.claimed) return;
  state.claimed = true;
  input.trace.add(root, "claim", "Agent declared the task complete", {
    reason: "ok",
    verified: input.spec.verification.runAcceptanceTests,
  }, 80);
}

function measure(input: {
  task: BenchTask;
  spec: HarnessSpec;
  artifacts: Artifacts;
  seed: number;
  key: string;
}): { tokens: number; cost: number; durationMs: number; toolCalls: number } {
  const early = input.artifacts.hardStop && !input.artifacts.testsRan;
  const mul = CONTEXT_MUL[input.spec.context.strategy];
  const toolCalls = Math.max(1, input.artifacts.toolsCalled.length + input.artifacts.retries);
  const tokens = Math.round(
    input.task.baseTokens * mul * (early ? 0.55 : 1) * (1 + input.artifacts.retries * 0.22) * (0.9 + input.spec.model.temperature * 0.25),
  );
  let cost = tokens * 0.0000072 + toolCalls * 0.0032;
  if (input.artifacts.testsRan) cost += 0.026;
  if (input.artifacts.retries) cost += input.artifacts.retries * 0.014;
  const jitter = 0.94 + (fnv(`${input.seed}:${input.key}`) % 120) / 1000;
  const durationMs = Math.round(
    (input.task.baseSteps * 900 + toolCalls * 380 + input.artifacts.retries * 2200 + (input.artifacts.testsRan ? 4600 : 700) + input.spec.model.temperature * 600) *
      jitter,
  );
  return { tokens, cost: Math.round(cost * 1000) / 1000, durationMs, toolCalls };
}

class Trace {
  events: TraceEvent[] = [];
  root = "";
  private clock = 0;
  private seq = 0;

  add(
    parentId: string | null,
    type: TraceEvent["type"],
    title: string,
    payload: TraceEvent["payload"],
    dt: number,
  ): string {
    this.clock += dt;
    const id = `e${this.seq++}`;
    this.events.push({ id, parentId, type, timestampMs: this.clock, title, payload });
    return id;
  }
}
