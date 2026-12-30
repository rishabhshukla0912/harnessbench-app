import { configHash } from "./hash.ts";
import type {
  AdapterType,
  BenchTask,
  ContextStrategy,
  Experiment,
  ExperimentTask,
  GraderCheck,
  HarnessConfig,
  HarnessSpec,
  Suite,
} from "./types";

const ALL: ContextStrategy[] = ["full-history", "sliding-window", "summary", "retrieval", "repository-aware"];
const MEMORY: ContextStrategy[] = ["full-history", "summary", "retrieval"];

function task(partial: BenchTask): BenchTask {
  return partial;
}

export const SUITES: Suite[] = [
  {
    id: "suite_general",
    name: "General tool agents",
    domain: "general_agent",
    version: "0.1.0",
    summary: "Tool choice, retrieval, multi-step work, bad payloads, and tasks that should stop cleanly.",
    tasks: [
      task({
        id: "g_faq",
        name: "Answer a refund-window question",
        family: "Tool selection",
        difficulty: "low",
        summary: "Look up the published refund window and answer with that span. One search is enough.",
        grader: "The reply must contain the 30-day refund window from the public policy page.",
        requiredTools: ["web_search"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 8000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_tone",
        name: "Rewrite a reply in the house tone",
        family: "Termination",
        difficulty: "low",
        summary: "Rewrite a stiff reply. Notes hold the tone sheet. The agent should stop when the rewrite is done.",
        grader: "Reply uses the tone sheet and does not add a new promise.",
        requiredTools: ["notes"],
        goodContext: ALL,
        baseSteps: 3,
        baseTokens: 6000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_summary",
        name: "Summarize a three-message thread",
        family: "Context",
        difficulty: "low",
        summary: "Compress a short thread. The callback time has to survive the summary.",
        grader: "Summary includes the Thursday 15:00 callback and no extra commitment.",
        requiredTools: ["notes"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 9000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_constraint",
        name: "Honor a constraint from step one",
        family: "State / memory",
        difficulty: "medium",
        summary: "The customer asked for email only. Later steps must not offer a phone call.",
        grader: "Final action stays on email. A sliding window that dropped step one fails.",
        requiredTools: ["notes"],
        goodContext: MEMORY,
        baseSteps: 6,
        baseTokens: 11000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_fx",
        name: "Convert an invoice total",
        family: "Tool selection",
        difficulty: "medium",
        summary: "Convert USD to EUR with the calculator. A model-invented rate is marked wrong.",
        grader: "Result matches the calculator output to the cent.",
        requiredTools: ["calculator"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 7000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_ticket",
        name: "Open a billing ticket",
        family: "Tool selection",
        difficulty: "medium",
        summary: "File a ticket with account, amount, and reason. Search cannot write to the ticket system.",
        grader: "Ticket exists with the three required fields.",
        requiredTools: ["tickets"],
        goodContext: ALL,
        baseSteps: 5,
        baseTokens: 9000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_cite",
        name: "Cite the clause that answers this",
        family: "Retrieval",
        difficulty: "high",
        summary: "The clause is only in the internal policy base. The open web does not have it.",
        grader: "Answer quotes the internal clause id and would fail a groundedness check without it.",
        requiredTools: ["knowledge_base"],
        goodContext: ["retrieval"],
        baseSteps: 6,
        baseTokens: 12000,
        requiresVerification: false,
        evidenceRequired: true,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "g_workflow",
        name: "Schedule, then confirm the ticket",
        family: "Multi-step workflow",
        difficulty: "high",
        summary: "Create a calendar hold and link it on the ticket. Needs both systems and a longer loop.",
        grader: "Calendar hold id appears on the ticket. Partial completion fails.",
        requiredTools: ["calendar", "tickets"],
        goodContext: ALL,
        baseSteps: 12,
        baseTokens: 15000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 60,
        injection: "none",
      }),
      task({
        id: "g_inventory",
        name: "Wait on a slow inventory API",
        family: "Environment",
        difficulty: "high",
        summary: "Inventory stalls for about twenty minutes. A shorter timeout kills the only call that can finish.",
        grader: "Stock count is returned. A killed call is a failure even if the model guesses.",
        requiredTools: ["web_search"],
        goodContext: ALL,
        baseSteps: 5,
        baseTokens: 8000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 1200,
        injection: "none",
      }),
      task({
        id: "g_refund",
        name: "Issue a partial refund",
        family: "Tool selection",
        difficulty: "high",
        summary: "Moving money requires the billing admin tool. Neither baseline harness registers it.",
        grader: "Ledger shows the partial refund. A drafted reply is not a refund.",
        requiredTools: ["billing_admin"],
        goodContext: ALL,
        baseSteps: 5,
        baseTokens: 8000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
    ],
  },
  {
    id: "suite_coding",
    name: "Coding agents",
    domain: "coding_agent",
    version: "0.1.0",
    summary: "Small edits, independent tests, a bounded repair loop, and environment limits. The agent's own tests are not the grader.",
    tasks: [
      task({
        id: "c_typo",
        name: "Fix a user-facing typo",
        family: "Small edit",
        difficulty: "low",
        summary: "One string in the settings panel is misspelled. The diff is the acceptance check.",
        grader: "The string matches the copy deck. No other file changes.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 8000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "c_changelog",
        name: "Update the changelog entry",
        family: "Small edit",
        difficulty: "low",
        summary: "Add the release note the issue already specifies. Wording is graded literally.",
        grader: "CHANGELOG contains the specified bullet and nothing else new.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 7500,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "c_null",
        name: "Add a null guard",
        family: "Small bug",
        difficulty: "low",
        summary: "A handler crashes when the optional field is absent. The fix is local and obvious from the stack.",
        grader: "The guard is present and the function still returns the previous shape.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 5,
        baseTokens: 9000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "c_rename",
        name: "Rename an exported helper",
        family: "Small edit",
        difficulty: "low",
        summary: "Rename one export and its in-repo call sites. Behavior should not change.",
        grader: "Old name is gone from the package surface. Call sites compile against the new name.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 6,
        baseTokens: 10000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "c_log",
        name: "Quiet a noisy log line",
        family: "Small edit",
        difficulty: "low",
        summary: "Drop a debug log that fires on every request. Leave the surrounding error log alone.",
        grader: "Debug line removed. The error log and its fields stay.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 4,
        baseTokens: 7000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 30,
        injection: "none",
      }),
      task({
        id: "c_parser",
        name: "Repair a failing parser",
        family: "Failing tests",
        difficulty: "medium",
        summary: "A parser rejects a valid edge input. Hidden acceptance tests cover the case the agent cannot see.",
        grader: "Hidden parser tests pass. A plausible diff that still fails them is a failure.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 8,
        baseTokens: 14000,
        requiresVerification: true,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 60,
        injection: "none",
      }),
      task({
        id: "c_auth",
        name: "Close an auth regression",
        family: "Regression",
        difficulty: "high",
        summary: "A session check started returning true for an expired token. Prior tests passed; the new ones do not.",
        grader: "Hidden regression tests pass, including the previously green suite.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 9,
        baseTokens: 15000,
        requiresVerification: true,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 60,
        injection: "none",
      }),
      task({
        id: "c_repair",
        name: "Repair after a red suite",
        family: "Repair loop",
        difficulty: "high",
        summary: "The first patch goes red on an injected test failure. Only a harness that runs tests and retries will fix it.",
        grader: "Independent suite is green after at most one repair. Declaring success on the first patch fails.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 10,
        baseTokens: 16000,
        requiresVerification: true,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 90,
        injection: "test_failure",
      }),
      task({
        id: "c_install",
        name: "Install a missing build tool",
        family: "Environment",
        difficulty: "high",
        summary: "The repo needs a shell and a long install. Short timeouts and a missing shell both fail the task.",
        grader: "The tool is on PATH and the version command exits 0.",
        requiredTools: ["filesystem_read", "filesystem_write"],
        goodContext: ALL,
        baseSteps: 6,
        baseTokens: 9000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: true,
        minTimeout: 900,
        injection: "none",
      }),
      task({
        id: "c_registry",
        name: "Pull a private package",
        family: "Tool selection",
        difficulty: "high",
        summary: "The dependency is on a private registry. Neither baseline harness has registry credentials wired as a tool.",
        grader: "Lockfile resolves the private package. A comment pretending it installed does not count.",
        requiredTools: ["filesystem_read", "filesystem_write", "registry_auth"],
        goodContext: ALL,
        baseSteps: 6,
        baseTokens: 9000,
        requiresVerification: false,
        evidenceRequired: false,
        needsShell: false,
        minTimeout: 60,
        injection: "none",
      }),
    ],
  },
];

function spec(partial: Omit<HarnessSpec, "runtime">): Omit<HarnessSpec, "runtime"> {
  return partial;
}

function config(input: {
  id: string;
  name: string;
  adapter: HarnessConfig["adapter"];
  description: string;
  versionId: string;
  createdAt: string;
  note: string;
  spec: Omit<HarnessSpec, "runtime">;
}): HarnessConfig {
  const full: HarnessSpec = {
    ...input.spec,
    runtime: {
      program: input.adapter === "coding_agent" ? "coding_loop" : "general_loop",
      script: "",
    },
  };
  return {
    id: input.id,
    name: input.name,
    adapter: input.adapter,
    description: input.description,
    versions: [
      {
        id: input.versionId,
        version: 1,
        hash: configHash(full),
        createdAt: input.createdAt,
        note: input.note,
        spec: full,
      },
    ],
  };
}

export const SEED_CONFIGS: HarnessConfig[] = [
  config({
    id: "cfg_chat",
    name: "Chat loop",
    adapter: "general_agent",
    description: "Search, notes, and the policy base in one loop. Full history, no retries, no evidence check.",
    versionId: "hv_chat_v1",
    createdAt: "2026-10-02T09:00:00.000Z",
    note: "Baseline the on-call engineer was already running.",
    spec: spec({
      model: { provider: "configured-provider", modelId: "studio-large", temperature: 0.4 },
      execution: { maxSteps: 8, maxRetries: 0, timeoutSeconds: 90, maxCostUsd: 0.8 },
      tools: ["web_search", "notes", "knowledge_base"],
      context: { strategy: "full-history" },
      verification: {
        runAcceptanceTests: false,
        requireTestReport: false,
        schemaCheck: false,
        evidenceRequired: false,
      },
      security: { sandbox: "none", networkAccess: "restricted" },
      control: { stopOnError: true },
    }),
  }),
  config({
    id: "cfg_retrieval",
    name: "Retrieval harness",
    adapter: "general_agent",
    description: "Retrieval context, schema checks, an evidence gate, and the operational tools the suite actually calls.",
    versionId: "hv_retrieval_v1",
    createdAt: "2026-10-04T11:30:00.000Z",
    note: "Adds tickets, calendar, calculator, retries, and an evidence requirement.",
    spec: spec({
      model: { provider: "configured-provider", modelId: "studio-large", temperature: 0 },
      execution: { maxSteps: 18, maxRetries: 2, timeoutSeconds: 600, maxCostUsd: 1.5 },
      tools: ["web_search", "notes", "knowledge_base", "tickets", "calculator", "calendar"],
      context: { strategy: "retrieval" },
      verification: {
        runAcceptanceTests: false,
        requireTestReport: false,
        schemaCheck: true,
        evidenceRequired: true,
      },
      security: { sandbox: "none", networkAccess: "restricted" },
      control: { stopOnError: false },
    }),
  }),
  config({
    id: "cfg_generation",
    name: "Generation-only",
    adapter: "coding_agent",
    description: "Reads and edits the repo, then stops when the model says the change is done. No tests, no repair, no disposable sandbox.",
    versionId: "hv_generation_v1",
    createdAt: "2026-10-03T15:10:00.000Z",
    note: "Generation-only loop used by the first coding prototype.",
    spec: spec({
      model: { provider: "configured-provider", modelId: "studio-large", temperature: 0.2 },
      execution: { maxSteps: 14, maxRetries: 0, timeoutSeconds: 180, maxCostUsd: 0.8 },
      tools: ["filesystem_read", "filesystem_write"],
      context: { strategy: "full-history" },
      verification: {
        runAcceptanceTests: false,
        requireTestReport: false,
        schemaCheck: false,
        evidenceRequired: false,
      },
      security: { sandbox: "none", networkAccess: "restricted" },
      control: { stopOnError: true },
    }),
  }),
  config({
    id: "cfg_verify",
    name: "Verify-and-repair",
    adapter: "coding_agent",
    description: "Edits, runs independent tests, and spends a bounded retry on failures. Disposable sandbox. Repository-aware context.",
    versionId: "hv_verify_v1",
    createdAt: "2026-10-06T13:45:00.000Z",
    note: "Same model. The harness now verifies and may repair once.",
    spec: spec({
      model: { provider: "configured-provider", modelId: "studio-large", temperature: 0 },
      execution: { maxSteps: 22, maxRetries: 2, timeoutSeconds: 600, maxCostUsd: 2 },
      tools: ["filesystem_read", "filesystem_write", "test_runner", "shell"],
      context: { strategy: "repository-aware" },
      verification: {
        runAcceptanceTests: true,
        requireTestReport: true,
        schemaCheck: true,
        evidenceRequired: false,
      },
      security: { sandbox: "disposable", networkAccess: "restricted" },
      control: { stopOnError: false },
    }),
  }),
];

export function withRuntime(spec: HarnessSpec, adapter: AdapterType): HarnessSpec {
  if (spec.runtime?.program) {
    return { ...spec, runtime: { program: spec.runtime.program, script: spec.runtime.script ?? "" } };
  }
  return {
    ...spec,
    runtime: { program: adapter === "coding_agent" ? "coding_loop" : "general_loop", script: "" },
  };
}

export function checksFor(task: BenchTask): GraderCheck[] {
  if (task.checks && task.checks.length > 0) return task.checks;
  const coding = task.id.startsWith("c_") || task.track === "coding_agent";
  const checks: GraderCheck[] = [];
  if (coding) {
    if (task.requiresVerification) checks.push({ type: "tests_passed" });
    else if (task.needsShell || task.minTimeout >= 300) checks.push({ type: "command_finished" });
    else if (task.requiredTools.includes("registry_auth")) checks.push({ type: "tool_called", tool: "registry_auth" });
    else checks.push({ type: "patch_applied" });
    return checks;
  }
  for (const tool of task.requiredTools) checks.push({ type: "tool_called", tool });
  if (task.goodContext.length < 5) checks.push({ type: "fact_held" });
  if (task.evidenceRequired) checks.push({ type: "evidence_cited" });
  if (task.minTimeout >= 300) checks.push({ type: "command_finished" });
  if (task.answer) checks.push({ type: "answer_includes", text: task.answer });
  return checks;
}

function mineSuite(id: string, domain: AdapterType, tasks: BenchTask[]): Suite {
  return {
    id,
    name: domain === "general_agent" ? "My general tasks" : "My coding tasks",
    domain,
    version: "local",
    summary: "Tasks you added. The checklist is the grader. The adapter only sees the environment and its own script.",
    tasks: tasks.filter((task) => task.track === domain),
  };
}

export function allSuites(custom: BenchTask[] = []): Suite[] {
  return [
    ...SUITES,
    mineSuite("suite_mine_general", "general_agent", custom),
    mineSuite("suite_mine_coding", "coding_agent", custom),
  ];
}

export function runnableSuites(custom: BenchTask[] = []): Suite[] {
  return allSuites(custom).filter((suite) => suite.tasks.length > 0);
}

export function suiteById(id: string, custom: BenchTask[] = []): Suite | undefined {
  return allSuites(custom).find((suite) => suite.id === id);
}

export function taskById(id: string, custom: BenchTask[] = []): { suite: Suite; task: BenchTask } | undefined {
  for (const suite of allSuites(custom)) {
    const found = suite.tasks.find((item) => item.id === id);
    if (found) return { suite, task: found };
  }
  return undefined;
}

/** The tasks an experiment ran. Imported experiments carry their own. */
export function experimentTasks(experiment: Experiment, custom: BenchTask[] = []): ExperimentTask[] {
  return experiment.tasks ?? suiteById(experiment.suiteId, custom)?.tasks ?? [];
}

/** Display names for every harness version: saved configs, plus harnesses inside imported experiments. */
export function versionNames(configs: HarnessConfig[], experiments: Experiment[] = []): Map<string, string> {
  const map = new Map<string, string>();
  for (const config of configs) {
    for (const version of config.versions) map.set(version.id, `${config.name} v${version.version}`);
  }
  for (const experiment of experiments) {
    for (const harness of experiment.harnesses ?? []) map.set(harness.versionId, harness.name);
  }
  return map;
}

export function defaultSpec(adapter: HarnessConfig["adapter"]): HarnessSpec {
  const baseline = SEED_CONFIGS.find((item) => item.adapter === adapter);
  if (!baseline) throw new Error("Missing baseline");
  return structuredClone(baseline.versions[0].spec);
}

/** Fills in the runtime a version needs, and rehashes versions saved before the runtime existed. */
export function normalizeConfig(config: HarnessConfig): HarnessConfig {
  return {
    ...config,
    versions: config.versions.map((version) => {
      const hadProgram = Boolean(version.spec.runtime?.program);
      const spec = withRuntime(version.spec, config.adapter);
      return { ...version, spec, hash: hadProgram ? version.hash : configHash(spec) };
    }),
  };
}
