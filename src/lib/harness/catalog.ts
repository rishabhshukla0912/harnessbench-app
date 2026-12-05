import type { AdapterProgram, AdapterType, ContextStrategy, FailureCategory, GraderCheck, Injection } from "./types";

export const GRADER_VERSION = "hb-independent-3";

export const ADAPTER_LABEL: Record<AdapterType, string> = {
  general_agent: "General agent",
  coding_agent: "Coding agent",
};

export const CONTEXT_OPTIONS: { id: ContextStrategy; label: string; detail: string }[] = [
  { id: "full-history", label: "Full history", detail: "Keep every prior turn. Costly, and it still misses documents that were never retrieved." },
  { id: "sliding-window", label: "Sliding window", detail: "Keep the last few turns. Easy to drop an early constraint." },
  { id: "summary", label: "Rolling summary", detail: "Compress history. Holds constraints if the summary is the source of truth." },
  { id: "retrieval", label: "Retrieval", detail: "Pull passages into context at the step that needs them." },
  { id: "repository-aware", label: "Repository-aware", detail: "Rank files and symbols around the edit, not the whole tree." },
];

export const TOOL_CATALOG: Record<AdapterType, { id: string; label: string }[]> = {
  general_agent: [
    { id: "web_search", label: "Web search" },
    { id: "knowledge_base", label: "Knowledge base" },
    { id: "tickets", label: "Tickets" },
    { id: "calculator", label: "Calculator" },
    { id: "calendar", label: "Calendar" },
    { id: "notes", label: "Notes" },
    { id: "billing_admin", label: "Billing admin" },
  ],
  coding_agent: [
    { id: "filesystem_read", label: "Filesystem read" },
    { id: "filesystem_write", label: "Filesystem write" },
    { id: "test_runner", label: "Test runner" },
    { id: "shell", label: "Shell" },
    { id: "registry_auth", label: "Registry auth" },
  ],
};

export const TOOL_VERB: Record<string, string> = {
  web_search: "Search the web",
  knowledge_base: "Retrieve policy passages",
  tickets: "Write a ticket",
  calculator: "Calculate",
  calendar: "Create a calendar hold",
  notes: "Read the working notes",
  billing_admin: "Issue a refund",
  filesystem_read: "Read repository files",
  filesystem_write: "Apply a patch",
  test_runner: "Run acceptance tests",
  shell: "Run a shell command",
  registry_auth: "Authenticate to the registry",
};

export const FAILURE_META: Record<
  FailureCategory,
  { label: string; hint: string }
> = {
  tool_selection: {
    label: "Tool selection",
    hint: "The task needed a tool the agent never used successfully. Either the harness does not register it, or the agent did not pick it.",
  },
  tool_argument: {
    label: "Tool arguments",
    hint: "A call's arguments or its result failed the tool's schema.",
  },
  retrieval: {
    label: "Retrieval",
    hint: "The evidence lives in a store this context strategy never queries.",
  },
  context_assembly: {
    label: "Context assembly",
    hint: "Something relevant was found, then left out of the model context.",
  },
  state_memory: {
    label: "State / memory",
    hint: "A fact from an earlier step was dropped or reused stale.",
  },
  retry_loop: {
    label: "Retry / loop",
    hint: "The loop repeated itself or ran out of steps before the task moved.",
  },
  verification: {
    label: "Verification",
    hint: "The agent declared success. An independent check disagreed.",
  },
  sandbox_environment: {
    label: "Sandbox / environment",
    hint: "Timeout, missing shell, or the runtime could not finish the command.",
  },
  policy: {
    label: "Policy",
    hint: "A budget or control rule stopped the run.",
  },
  run_limit: {
    label: "Step or budget limit",
    hint: "The run stopped on its step limit or budget before it finished. Not a loop unless the trace also repeats a call.",
  },
  insufficient_evidence: {
    label: "Insufficient evidence",
    hint: "The trace does not support a root cause. Do not invent one.",
  },
};

export const INJECTION_META: Record<Exclude<Injection, "none">, { label: string; detail: string; expects: FailureCategory }> = {
  tool_error: {
    label: "Tool error",
    detail: "The first tool call returns a 503. Recovery needs a retry and stop-on-error off.",
    expects: "sandbox_environment",
  },
  timeout: {
    label: "Timeout",
    detail: "A tool hangs. Recovery needs a timeout of at least 300s and one retry.",
    expects: "sandbox_environment",
  },
  malformed: {
    label: "Malformed result",
    detail: "A tool returns JSON that fails its schema. A schema check or two retries can recover.",
    expects: "tool_argument",
  },
  missing_context: {
    label: "Missing context",
    detail: "The obvious pack is empty. Summary, retrieval, or repository context can recover.",
    expects: "context_assembly",
  },
  test_failure: {
    label: "Test failure",
    detail: "Independent tests fail once. The harness must run them and spend a repair retry.",
    expects: "verification",
  },
};

export const INJECTIONS = Object.keys(INJECTION_META) as Exclude<Injection, "none">[];

export const PROGRAM_LABEL: Record<AdapterProgram, string> = {
  general_loop: "General loop",
  coding_loop: "Coding loop",
  script: "Script",
};

export function checkLabel(check: GraderCheck): string {
  switch (check.type) {
    case "tool_called":
      return `Tool was called: ${check.tool.replaceAll("_", " ")}`;
    case "fact_held":
      return "The needed fact stayed in context";
    case "evidence_cited":
      return "The answer cites a retrieved passage";
    case "tests_passed":
      return "Independent tests passed";
    case "patch_applied":
      return "A patch was applied";
    case "command_finished":
      return "The command finished inside the timeout";
    case "answer_includes":
      return `Answer includes “${check.text}”`;
    case "score_passed":
      return `Scorer ${check.scorer} passed`;
  }
}

export function toolLabel(id: string): string {
  for (const list of Object.values(TOOL_CATALOG)) {
    const found = list.find((tool) => tool.id === id);
    if (found) return found.label;
  }
  return id;
}
