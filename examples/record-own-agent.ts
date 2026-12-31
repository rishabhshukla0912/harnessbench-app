/**
 * Records an agent that runs its own tool loop: no retry against retry on a failed search.
 * The model and the tool are scripted, so this runs offline and gives the same runs each time.
 *
 *   npm run example:recorder -- runs.json
 *   npm run report -- runs.json
 */
import { writeFileSync } from "node:fs";
import { createRecorder, ToolError, type RunRecorder } from "../src/lib/recorder/recorder.ts";

const recorder = createRecorder({
  name: "Retry on 5xx vs no retry",
  tasks: [
    {
      id: "refund-window",
      name: "Answer the refund-window question",
      checks: [
        { type: "tool_called", tool: "search" },
        { type: "answer_includes", text: "30 days" },
      ],
    },
    { id: "greeting", name: "Greet the customer", checks: [{ type: "answer_includes", text: "hello" }] },
  ],
  harnesses: [
    { id: "v1", name: "No retry", config: { retries: 0 } },
    { id: "v2", name: "Retry on 5xx", config: { retries: 2 } },
  ],
});

/** A search service that is down for the first call of each attempt. */
function flakySearch() {
  let calls = 0;
  return async (_query: string) => {
    if (calls++ === 0) throw new ToolError("503 from search", "unavailable");
    return "Refunds are accepted within 30 days.";
  };
}

/** Your agent. The lines that start with `run.` or call `run.tool` are all that recording adds. */
async function agent(run: RunRecorder, task: string, retries: number): Promise<string> {
  run.modelCall({ promptTokens: 200, completionTokens: 20, costUsd: 0.001 });
  if (task === "greeting") {
    run.claim();
    return "Hello! How can I help?";
  }
  const search = flakySearch();
  let found = "I could not find the policy.";
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) run.retry();
    try {
      found = await run.tool("search", { query: "refund policy" }, () => search("refund policy"));
      break;
    } catch {
      // Try again while there are retries left.
    }
  }
  run.modelCall({ promptTokens: 260, completionTokens: 30, costUsd: 0.0013 });
  run.claim();
  return found;
}

for (const task of ["refund-window", "greeting"]) {
  for (const [harness, retries] of [
    ["v1", 0],
    ["v2", 2],
  ] as const) {
    await recorder.run({ task, harness, agent: (run) => agent(run, task, retries) });
  }
}

const body = `${JSON.stringify(recorder.runsFile(), null, 2)}\n`;
const out = process.argv[2];
if (out) writeFileSync(out, body);
else process.stdout.write(body);
