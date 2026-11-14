import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { AdapterPill, Button, controlClass, Field, PageHeader, Panel, Pill } from "@/components/bits";
import { checkLabel, CONTEXT_OPTIONS, INJECTION_META, TOOL_CATALOG } from "@/lib/harness/catalog";
import { checksFor, SUITES } from "@/lib/harness/data";
import { useBench } from "@/lib/harness/store";
import { cn } from "@/lib/cn";
import type { AdapterType, BenchTask, ContextStrategy, GraderCheck } from "@/lib/harness/types";

export const Route = createFileRoute("/benchmarks")({
  component: BenchmarksPage,
});

const CHECK_TYPES: { id: GraderCheck["type"]; label: string }[] = [
  { id: "tool_called", label: "Tool was called" },
  { id: "fact_held", label: "Fact stayed in context" },
  { id: "evidence_cited", label: "Answer cites a passage" },
  { id: "answer_includes", label: "Answer includes text" },
  { id: "tests_passed", label: "Independent tests passed" },
  { id: "patch_applied", label: "A patch was applied" },
  { id: "command_finished", label: "Command finished" },
];

function BenchmarksPage() {
  const customTasks = useBench((state) => state.customTasks);
  const removeTask = useBench((state) => state.removeTask);
  const [openId, setOpenId] = useState<string | null>(SUITES[1]?.tasks[5]?.id ?? null);
  const mine = [
    { id: "suite_mine_general", name: "My general tasks", domain: "general_agent" as const, tasks: customTasks.filter((task) => task.track === "general_agent") },
    { id: "suite_mine_coding", name: "My coding tasks", domain: "coding_agent" as const, tasks: customTasks.filter((task) => task.track === "coding_agent") },
  ].filter((suite) => suite.tasks.length > 0);

  return (
    <AppShell>
      <PageHeader
        kicker="Benchmarks"
        title="The checklist is not the loop"
        lede="Built-in tasks ship with a fixed grader. Add your own and the adapter still only sees the environment: tools, context, and the string it is allowed to reveal."
      />
      <AddTaskForm />
      <div className="mt-8 flex flex-col gap-8">
        {[...mine, ...SUITES].map((suite) => (
          <section key={suite.id}>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-semibold">{suite.name}</h2>
              <AdapterPill adapter={suite.domain} />
              {"version" in suite ? <Pill>v{suite.version}</Pill> : <Pill>local</Pill>}
            </div>
            {"summary" in suite ? <p className="mt-2 max-w-3xl text-sm text-muted">{suite.summary}</p> : null}
            <ul className="mt-4 flex flex-col gap-2">
              {suite.tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId((current) => (current === task.id ? null : task.id))}
                    className="w-full rounded-lg bg-surface p-4 text-left shadow-ring"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{task.name}</span>
                      <Pill>{task.family}</Pill>
                      <Pill tone={task.difficulty === "high" ? "brass" : "neutral"}>{task.difficulty}</Pill>
                    </span>
                    <span className="mt-2 block text-sm text-muted">{task.summary}</span>
                  </button>
                  {openId === task.id ? (
                    <TaskDetail task={task} onRemove={task.checks ? () => removeTask(task.id) : undefined} />
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-8 text-sm text-muted">
        Ready to compare?{" "}
        <Link to="/experiments/new" search={{ suite: "suite_coding", versions: "hv_generation_v1,hv_verify_v1" }} className="text-brass">
          Run the coding study again
        </Link>{" "}
        or change a harness first.
      </p>
    </AppShell>
  );
}

function TaskDetail({ task, onRemove }: { task: BenchTask; onRemove?: () => void }) {
  return (
    <Panel className="mt-2">
      <p className="text-sm text-muted">What a real grader would check</p>
      <p className="mt-1 text-sm">{task.grader}</p>
      <p className="mt-4 text-sm text-muted">What decides pass or fail here. The adapter does not read this list.</p>
      <ul className="mt-2 flex flex-col gap-1">
        {checksFor(task).map((check, index) => (
          <li key={`${check.type}-${index}`} className="font-mono text-xs">
            {checkLabel(check)}
          </li>
        ))}
      </ul>
      <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
        <div>
          <dt className="text-muted">Environment tools</dt>
          <dd className="mt-1 font-mono text-xs">{task.requiredTools.join(", ") || "(none)"}</dd>
        </div>
        <div>
          <dt className="text-muted">Context that can hold the evidence</dt>
          <dd className="mt-1 font-mono text-xs">{task.goodContext.join(", ")}</dd>
        </div>
        <div>
          <dt className="text-muted">Step floor</dt>
          <dd className="mt-1 font-mono text-xs tabular-nums">{task.baseSteps}</dd>
        </div>
        <div>
          <dt className="text-muted">Fault baked into the task</dt>
          <dd className="mt-1 font-mono text-xs">
            {task.injection === "none" ? "None" : INJECTION_META[task.injection].label}
          </dd>
        </div>
      </dl>
      {onRemove ? (
        <div className="mt-4">
          <Button type="button" variant="quiet" onClick={onRemove}>
            Remove task
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

function blankCheck(track: AdapterType): GraderCheck {
  return track === "coding_agent" ? { type: "patch_applied" } : { type: "tool_called", tool: "web_search" };
}

function AddTaskForm() {
  const addTask = useBench((state) => state.addTask);
  const [track, setTrack] = useState<AdapterType>("general_agent");
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [tools, setTools] = useState<string[]>(["knowledge_base"]);
  const [contexts, setContexts] = useState<ContextStrategy[]>(["retrieval"]);
  const [answer, setAnswer] = useState("");
  const [checks, setChecks] = useState<GraderCheck[]>([
    { type: "tool_called", tool: "knowledge_base" },
    { type: "fact_held" },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ name: string; suite: string } | null>(null);

  const catalog = TOOL_CATALOG[track];

  const setTrackAndDefaults = (next: AdapterType) => {
    setTrack(next);
    if (next === "coding_agent") {
      setTools(["filesystem_read", "filesystem_write"]);
      setContexts(["full-history", "sliding-window", "summary", "retrieval", "repository-aware"]);
      setChecks([{ type: "tests_passed" }]);
      setAnswer("");
    } else {
      setTools(["knowledge_base"]);
      setContexts(["retrieval"]);
      setChecks([{ type: "tool_called", tool: "knowledge_base" }, { type: "fact_held" }]);
    }
  };

  const loadCitation = () => {
    setTrack("general_agent");
    setName("Cite the internal refund clause");
    setSummary("The clause is only in the knowledge base. Search cannot see it.");
    setTools(["knowledge_base"]);
    setContexts(["retrieval"]);
    setAnswer("clause RF-30");
    setChecks([
      { type: "tool_called", tool: "knowledge_base" },
      { type: "fact_held" },
      { type: "evidence_cited" },
      { type: "answer_includes", text: "RF-30" },
    ]);
    setError(null);
    setSaved(null);
  };

  const loadHiddenTests = () => {
    setTrack("coding_agent");
    setName("Hidden parser tests");
    setSummary("The agent cannot see the acceptance suite. A plausible diff is not enough.");
    setTools(["filesystem_read", "filesystem_write"]);
    setContexts(["full-history", "sliding-window", "summary", "retrieval", "repository-aware"]);
    setAnswer("");
    setChecks([{ type: "tests_passed" }]);
    setError(null);
    setSaved(null);
  };

  return (
    <Panel className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Add a task</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            The environment is what the loop can touch. The checks are scored afterward, from artifacts only.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="quiet" onClick={loadCitation}>
            Citation example
          </Button>
          <Button type="button" variant="quiet" onClick={loadHiddenTests}>
            Hidden-test example
          </Button>
        </div>
      </div>

      <form
        className="mt-5 flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) {
            setError("Name the task.");
            setSaved(null);
            return;
          }
          if (!checks.length) {
            setError("Add at least one check. Otherwise every harness passes.");
            setSaved(null);
            return;
          }
          if (!contexts.length) {
            setError("Pick at least one context strategy that can hold the fact.");
            setSaved(null);
            return;
          }
          const id = addTask({
            id: "draft",
            name,
            family: "Custom",
            difficulty: "medium",
            summary: summary.trim() || "Custom task.",
            grader: checks.map(checkLabel).join(". "),
            requiredTools: tools,
            goodContext: contexts,
            baseSteps: Math.max(4, tools.length + 3),
            baseTokens: 9000,
            requiresVerification: checks.some((check) => check.type === "tests_passed"),
            evidenceRequired: checks.some((check) => check.type === "evidence_cited"),
            needsShell: checks.some((check) => check.type === "command_finished") || tools.includes("shell"),
            minTimeout: checks.some((check) => check.type === "command_finished") ? 300 : 30,
            injection: "none",
            checks,
            answer: answer.trim() || undefined,
            track,
          });
          if (!id) {
            setError("Each tool check needs a tool, and each answer check needs text.");
            setSaved(null);
            return;
          }
          setError(null);
          setSaved({
            name: name.trim(),
            suite: track === "coding_agent" ? "suite_mine_coding" : "suite_mine_general",
          });
          setName("");
          setSummary("");
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Track">
            <select
              className={controlClass}
              value={track}
              onChange={(event) => setTrackAndDefaults(event.target.value as AdapterType)}
            >
              <option value="general_agent">General agent</option>
              <option value="coding_agent">Coding agent</option>
            </select>
          </Field>
          <Field label="Name">
            <input className={controlClass} value={name} placeholder="Cite the internal refund clause" onChange={(event) => setName(event.target.value)} />
          </Field>
        </div>
        <Field label="What the task is">
          <input
            className={controlClass}
            value={summary}
            placeholder="The clause is only in the knowledge base."
            onChange={(event) => setSummary(event.target.value)}
          />
        </Field>

        <div>
          <p className="mb-2 text-sm text-muted">Tools the environment exposes to the loop</p>
          <div className="flex flex-wrap gap-2">
            {catalog.map((tool) => {
              const on = tools.includes(tool.id);
              return (
                <button
                  key={tool.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTools((current) => (on ? current.filter((id) => id !== tool.id) : [...current, tool.id]))}
                  className={cn("h-11 rounded-md px-3 text-sm", on ? "bg-brass text-brass-ink" : "bg-raised text-fg")}
                >
                  {tool.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm text-muted">Context strategies that can hold the fact</p>
          <div className="flex flex-wrap gap-2">
            {CONTEXT_OPTIONS.map((option) => {
              const on = contexts.includes(option.id);
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setContexts((current) => (on ? current.filter((id) => id !== option.id) : [...current, option.id]))
                  }
                  className={cn("h-11 rounded-md px-3 text-sm", on ? "bg-brass text-brass-ink" : "bg-raised text-fg")}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <Field label="String the environment may reveal" hint="Shown in the answer only if context actually holds the fact. The grader does not see this field. It has its own text check.">
          <input className={controlClass} value={answer} placeholder="clause RF-30" onChange={(event) => setAnswer(event.target.value)} />
        </Field>

        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm text-muted">Grader checks</p>
            <Button type="button" variant="quiet" onClick={() => setChecks((current) => [...current, blankCheck(track)])}>
              Add check
            </Button>
          </div>
          <ul className="flex flex-col gap-2">
            {checks.map((check, index) => (
              <li key={index} className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
                <select
                  className={controlClass}
                  value={check.type}
                  onChange={(event) => {
                    // External scores only come from imported runs, so the editor never offers them.
                    const type = event.target.value as Exclude<GraderCheck["type"], "score_passed">;
                    const next: GraderCheck =
                      type === "tool_called"
                        ? { type, tool: catalog[0]?.id ?? "web_search" }
                        : type === "answer_includes"
                          ? { type, text: "" }
                          : { type };
                    setChecks((current) => current.map((item, itemIndex) => (itemIndex === index ? next : item)));
                  }}
                >
                  {CHECK_TYPES.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {check.type === "tool_called" ? (
                  <select
                    className={controlClass}
                    value={check.tool}
                    onChange={(event) =>
                      setChecks((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index ? { type: "tool_called", tool: event.target.value } : item,
                        ),
                      )
                    }
                  >
                    {catalog.map((tool) => (
                      <option key={tool.id} value={tool.id}>
                        {tool.label}
                      </option>
                    ))}
                  </select>
                ) : check.type === "answer_includes" ? (
                  <input
                    className={controlClass}
                    value={check.text}
                    placeholder="RF-30"
                    onChange={(event) =>
                      setChecks((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index ? { type: "answer_includes", text: event.target.value } : item,
                        ),
                      )
                    }
                  />
                ) : (
                  <span className="flex h-11 items-center text-sm text-faint">No extra field</span>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setChecks((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">Save task</Button>
          {error ? <p className="text-sm text-fail">{error}</p> : null}
          {saved ? (
            <p className="text-sm text-muted">
              Saved “{saved.name}”.{" "}
              <Link to="/experiments/new" search={{ suite: saved.suite, versions: "" }} className="text-brass">
                Compare two harnesses on it
              </Link>
            </p>
          ) : null}
        </div>
      </form>
    </Panel>
  );
}
