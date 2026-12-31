/**
 * A recorder for agents that run their own tool loop. Wrap each attempt in `recorder.run` and each
 * tool call in `run.tool`, then write `recorder.runsFile()` to disk. The result is a HarnessBench
 * runs file: the app imports it, and the `verdict` and `report` commands read it.
 *
 * This file has no imports, so it can be copied into another project as it is.
 *
 * It records what it saw and leaves out what it did not. An error gets an `errorKind` only when the
 * error itself says what it was, and tokens and cost are written only when every model call
 * reported them. Tool results are not stored. Tool arguments and error messages are.
 */

export type ErrorKind =
  | "timeout"
  | "unavailable"
  | "unknown_tool"
  | "invalid_args"
  | "invalid_result"
  | "budget"
  | "step_limit";

export type RecorderCheck =
  | { type: "tool_called"; tool: string }
  | { type: "answer_includes"; text: string }
  | { type: "score_passed"; scorer: string }
  | { type: "fact_held" | "evidence_cited" | "tests_passed" | "patch_applied" | "command_finished" };

export type RecorderTask = { id: string; name: string; grader?: string; checks: RecorderCheck[] };
export type RecorderHarness = { id: string; name: string; config?: Record<string, unknown> };

/** What the environment shows after the attempt. Leave out what you did not check. */
export type RecorderOutcome = {
  answer?: string;
  citations?: string[];
  factHeld?: boolean;
  patchApplied?: boolean;
  testsPassed?: boolean;
  commandFinished?: boolean;
  scores?: Record<string, boolean>;
  hallucinated?: boolean;
};

type Data = Record<string, string | number | boolean>;

export type RecorderEvent = {
  id?: string;
  parent?: string;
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
  t: number;
  title?: string;
  tool?: string;
  args?: unknown;
  ok?: boolean;
  error?: string;
  errorKind?: ErrorKind;
  passed?: boolean;
  data?: Data;
};

export type RecordedRun = {
  task: string;
  harness: string;
  trial: number;
  startedAt: string;
  durationMs: number;
  costUsd?: number;
  tokens?: number;
  events: RecorderEvent[];
  outcome: RecorderOutcome;
};

export type RecordedFile = {
  kind: "harnessbench-runs";
  version: 1;
  name: string;
  note?: string;
  createdAt: string;
  track?: "general_agent" | "coding_agent";
  tasks: RecorderTask[];
  harnesses: RecorderHarness[];
  runs: RecordedRun[];
};

export type RecorderOptions = {
  name: string;
  note?: string;
  track?: "general_agent" | "coding_agent";
  tasks: RecorderTask[];
  /** The first harness is the baseline. */
  harnesses: RecorderHarness[];
  /** Milliseconds from any fixed point. Default: performance.now. */
  now?: () => number;
};

/** The importer's limits. Longer text is cut so that a long answer cannot make the file unreadable. */
const MAX_TITLE = 300;
const MAX_ERROR = 2000;
const MAX_ANSWER = 20_000;
const MAX_EVENTS = 10_000;
const MAX_TRIAL = 99;

/** Throw this from a tool to say what went wrong. Any error with an `errorKind` works the same way. */
export class ToolError extends Error {
  readonly errorKind: ErrorKind;
  constructor(message: string, errorKind: ErrorKind) {
    super(message);
    this.name = "ToolError";
    this.errorKind = errorKind;
  }
}

const ERROR_KINDS: readonly string[] = [
  "timeout",
  "unavailable",
  "unknown_tool",
  "invalid_args",
  "invalid_result",
  "budget",
  "step_limit",
];
const TIMEOUT_CODES = ["ETIMEDOUT", "ESOCKETTIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"];
const UNAVAILABLE_CODES = ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET"];

/**
 * The kind an error states about itself: its `errorKind`, name, code or HTTP status, or those of
 * its `cause` (Node's fetch puts the network error there). Never guessed from the message text.
 */
export function errorKindOf(error: unknown): ErrorKind | undefined {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const { errorKind, name, code, status, statusCode, cause } = current as Record<string, unknown>;
    if (typeof errorKind === "string" && ERROR_KINDS.includes(errorKind)) return errorKind as ErrorKind;
    const http = typeof status === "number" ? status : statusCode;
    if (name === "TimeoutError" || TIMEOUT_CODES.includes(String(code)) || http === 408 || http === 504) return "timeout";
    if (UNAVAILABLE_CODES.includes(String(code)) || http === 429 || (typeof http === "number" && http >= 500)) {
      return "unavailable";
    }
    current = cause;
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message || error.name : String(error)).slice(0, MAX_ERROR);
}

/** A copy taken now, because agents often reuse and change the arguments object. */
function snapshot(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : JSON.parse(json);
  } catch {
    return String(value);
  }
}

function count(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export type ModelCall = {
  /** Give `tokens`, or both `promptTokens` and `completionTokens`. */
  tokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  costUsd?: number;
  title?: string;
  data?: Data;
};

export type ToolFailure = { error: string; errorKind?: ErrorKind };

/** An open tool call. Report it once; later reports are ignored. */
export type OpenToolCall = {
  ok(): void;
  fail(error: unknown, errorKind?: ErrorKind): void;
};

/** One attempt in progress. */
export class RunRecorder {
  readonly #clock: () => number;
  readonly #events: RecorderEvent[] = [];
  #sealed = false;
  #dropped = 0;
  #calls = 0;
  #modelCalls = 0;
  #tokens: number | undefined = 0;
  #costUsd: number | undefined = 0;

  /** `clock` gives milliseconds since the attempt started. `recorder.run` makes these for you. */
  constructor(clock: () => number) {
    this.#clock = clock;
    this.#push({ type: "run_start" });
  }

  /**
   * Run a tool and record the call and how it ended. Returns what the tool returns and rethrows
   * what it throws, so your own retry logic behaves as before. `args` is stored in the file: pass a
   * copy without secrets. For tools that return errors instead of throwing them, `failed` reads the
   * result and returns the failure, or null.
   */
  async tool<T>(
    name: string,
    args: unknown,
    execute: () => T | Promise<T>,
    failed?: (result: T) => ToolFailure | null | undefined,
  ): Promise<T> {
    const call = this.toolCall(name, args);
    let result: T;
    try {
      result = await execute();
    } catch (error) {
      call.fail(error);
      throw error;
    }
    const failure = failed?.(result);
    if (failure) call.fail(failure.error, failure.errorKind);
    else call.ok();
    return result;
  }

  /** The same in two steps, for loops where a call and its result are handled in different places. */
  toolCall(name: string, args?: unknown): OpenToolCall {
    const id = `c${this.#calls++}`;
    const copy = snapshot(args);
    this.#push({ id, type: "tool_call", tool: name.slice(0, 120) || "unnamed", ...(copy === undefined ? {} : { args: copy }) });
    let open = true;
    const result = (fields: Partial<RecorderEvent>) => {
      if (!open) return;
      open = false;
      this.#push({ parent: id, type: "tool_result", ...fields });
    };
    return {
      ok: () => result({ ok: true }),
      fail: (error, errorKind) => {
        const kind = errorKind ?? errorKindOf(error);
        result({ ok: false, error: messageOf(error), ...(kind ? { errorKind: kind } : {}) });
      },
    };
  }

  /** A model turn. If any turn leaves out tokens or cost, the run's total is left out too. */
  modelCall(call: ModelCall = {}): void {
    const prompt = count(call.promptTokens);
    const completion = count(call.completionTokens);
    const tokens = count(call.tokens) ?? (prompt !== undefined && completion !== undefined ? prompt + completion : undefined);
    const costUsd = count(call.costUsd);
    this.#modelCalls += 1;
    this.#tokens = this.#tokens === undefined || tokens === undefined ? undefined : this.#tokens + tokens;
    this.#costUsd = this.#costUsd === undefined || costUsd === undefined ? undefined : this.#costUsd + costUsd;
    const data: Data = {
      ...call.data,
      ...(prompt === undefined ? {} : { promptTokens: prompt }),
      ...(completion === undefined ? {} : { completionTokens: completion }),
      ...(prompt === undefined && completion === undefined && tokens !== undefined ? { tokens } : {}),
      ...(costUsd === undefined ? {} : { costUsd }),
    };
    this.#push({ type: "model_call", title: call.title, ...(Object.keys(data).length ? { data } : {}) });
  }

  /** The agent said it was done. Without this, "finished after a red test run" cannot be diagnosed. */
  claim(title?: string): void {
    this.#push({ type: "claim", title });
  }

  /** Tests the agent ran itself. The independent result belongs in the outcome, from `grade`. */
  verification(passed: boolean, title?: string): void {
    this.#push({ type: "verification", passed, title });
  }

  retry(title?: string): void {
    this.#push({ type: "retry", title });
  }

  state(title: string, data?: Data): void {
    this.#push({ type: "state", title, ...(data ? { data } : {}) });
  }

  /** An error that belongs to no tool, such as `run.error("Stopped after 20 turns", "step_limit")`. */
  error(error: unknown, errorKind?: ErrorKind): void {
    const kind = errorKind ?? errorKindOf(error);
    this.#push({ type: "error", error: messageOf(error), ...(kind ? { errorKind: kind } : {}) });
  }

  /** Close the trace. Events that arrive later, from work the agent left running, are ignored. */
  finish(): Pick<RecordedRun, "durationMs" | "events" | "tokens" | "costUsd"> {
    if (!this.#sealed) {
      if (this.#dropped) {
        this.#events.push({ type: "state", t: this.#t(), title: `${this.#dropped} later events were not recorded` });
      }
      this.#events.push({ type: "run_end", t: this.#t() });
      this.#sealed = true;
    }
    return {
      durationMs: this.#events[this.#events.length - 1].t,
      ...(this.#modelCalls && this.#tokens !== undefined ? { tokens: Math.round(this.#tokens) } : {}),
      ...(this.#modelCalls && this.#costUsd !== undefined ? { costUsd: this.#costUsd } : {}),
      events: this.#events,
    };
  }

  #t(): number {
    return Math.max(0, Math.round(this.#clock()));
  }

  #push({ title, ...event }: Omit<RecorderEvent, "t">): void {
    if (this.#sealed) return;
    // Keep room for the note and run_end that `finish` adds.
    if (this.#events.length >= MAX_EVENTS - 2) {
      this.#dropped += 1;
      return;
    }
    this.#events.push({ ...event, t: this.#t(), ...(title ? { title: title.slice(0, MAX_TITLE) } : {}) });
  }
}

export type Attempt<T> = {
  task: string;
  harness: string;
  /** Default: the next free number for this task and harness. */
  trial?: number;
  /** Your agent. If it throws, the error is recorded and the attempt still counts. */
  agent: (run: RunRecorder) => T | Promise<T>;
  /**
   * Reads the environment after the agent stops, also when it threw. Its time is not counted. If
   * it throws, the attempt is not kept and `run` rejects: a broken grader is not a failed agent.
   * Without it, a string the agent returns becomes the answer.
   */
  grade?: (ended: { result?: T; error?: unknown }) => RecorderOutcome | Promise<RecorderOutcome>;
};

export type Recorder = {
  run<T>(attempt: Attempt<T>): Promise<RecordedRun>;
  /**
   * The file so far. Throws when it would not import: fewer than two harnesses, or a task without
   * the same number of runs on every harness. `partial` skips that check, for `mergeRunsFiles`.
   */
  runsFile(options?: { partial?: boolean }): RecordedFile;
};

export function createRecorder(options: RecorderOptions): Recorder {
  const now = options.now ?? (() => performance.now());
  const createdAt = new Date().toISOString();
  unique("task", options.tasks);
  unique("harness", options.harnesses);
  /** One slot per attempt, taken when it starts, so concurrent attempts keep a stable order. */
  const slots: { key: string; trial: number; run?: RecordedRun }[] = [];

  return {
    async run(attempt) {
      const { task, harness } = attempt;
      // Checked before the agent starts, so a typo does not cost a paid run.
      if (!options.tasks.some((item) => item.id === task)) throw new Error(`No task has the id "${task}".`);
      if (!options.harnesses.some((item) => item.id === harness)) throw new Error(`No harness has the id "${harness}".`);
      const key = JSON.stringify([task, harness]);
      const taken = new Set(slots.filter((slot) => slot.key === key).map((slot) => slot.trial));
      let trial = attempt.trial ?? 0;
      if (attempt.trial === undefined) while (taken.has(trial)) trial += 1;
      if (!Number.isInteger(trial) || trial < 0 || trial > MAX_TRIAL) throw new Error(`A trial is a whole number from 0 to ${MAX_TRIAL}.`);
      if (taken.has(trial)) throw new Error(`Task "${task}" on harness "${harness}" already has trial ${trial}.`);
      const slot: (typeof slots)[number] = { key, trial };
      slots.push(slot);

      const startedAt = new Date().toISOString();
      const start = now();
      const recording = new RunRecorder(() => now() - start);
      const ended: { result?: Awaited<ReturnType<typeof attempt.agent>>; error?: unknown } = {};
      try {
        ended.result = await attempt.agent(recording);
      } catch (error) {
        ended.error = error;
        recording.error(error);
      }
      const trace = recording.finish();

      let outcome: RecorderOutcome;
      try {
        outcome = attempt.grade
          ? { ...(await attempt.grade(ended)) }
          : typeof ended.result === "string"
            ? { answer: ended.result }
            : {};
      } catch (error) {
        slots.splice(slots.indexOf(slot), 1);
        throw error;
      }
      if (outcome.answer !== undefined) outcome.answer = outcome.answer.slice(0, MAX_ANSWER);
      slot.run = { task, harness, trial, startedAt, ...trace, outcome };
      return slot.run;
    },

    runsFile({ partial = false } = {}) {
      const file: RecordedFile = {
        kind: "harnessbench-runs",
        version: 1,
        name: options.name,
        ...(options.note ? { note: options.note } : {}),
        createdAt,
        ...(options.track ? { track: options.track } : {}),
        tasks: options.tasks,
        harnesses: options.harnesses,
        runs: slots.flatMap((slot) => slot.run ?? []),
      };
      if (!partial) assertComplete(file);
      return file;
    },
  };
}

/**
 * Join files recorded separately, such as the baseline on one branch and the candidate on another.
 * The first file's harness is the baseline. The tasks and their checks must be the same in each.
 */
export function mergeRunsFiles(files: RecordedFile[]): RecordedFile {
  const [first, ...rest] = files;
  if (!first) throw new Error("Give at least one runs file.");
  const tasks = (file: RecordedFile) => JSON.stringify(file.tasks.map(({ id, checks }) => [id, checks]));
  for (const file of rest) {
    if (tasks(file) !== tasks(first)) {
      throw new Error(`"${file.name}" and "${first.name}" do not have the same tasks and checks, so they cannot be compared.`);
    }
  }
  const merged: RecordedFile = {
    ...first,
    harnesses: files.flatMap((file) => file.harnesses),
    runs: files.flatMap((file) => file.runs),
  };
  unique("harness", merged.harnesses);
  assertComplete(merged);
  return merged;
}

function unique(label: string, items: { id: string }[]): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) throw new Error(`The ${label} id "${id}" is used twice.`);
    seen.add(id);
  }
}

/** The importer's rule: every task has the same number of runs, at least one, on every harness. */
function assertComplete(file: RecordedFile): void {
  if (file.harnesses.length < 2) {
    throw new Error("A comparison needs at least two harnesses. To record one now and join it later, use runsFile({ partial: true }).");
  }
  const runs = (task: string, harness: string) => file.runs.filter((run) => run.task === task && run.harness === harness).length;
  const pairs = file.tasks.flatMap((task) =>
    file.harnesses.map((harness) => ({ task: task.id, harness: harness.id, runs: runs(task.id, harness.id) })),
  );
  const expected = Math.max(1, ...pairs.map((pair) => pair.runs));
  const short = pairs.find((pair) => pair.runs < expected);
  if (short) {
    throw new Error(
      `Task "${short.task}" has ${short.runs} of ${expected} runs on harness "${short.harness}". Every task needs the same number on every harness. runsFile({ partial: true }) gives you what was recorded.`,
    );
  }
}
