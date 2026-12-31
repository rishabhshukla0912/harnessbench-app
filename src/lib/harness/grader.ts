import type { Assertion, GraderCheck } from "./types.ts";

/**
 * What the grader may see after an attempt. It never sees harness settings.
 * Null means nothing reported it, and the grader does not assume it.
 */
export type Observed = {
  toolsCalled: string[];
  factHeld: boolean | null;
  cited: boolean | null;
  patchApplied: boolean | null;
  testsPassed: boolean | null;
  testsRan: boolean;
  /** Imported runs: the runs file reported the independent tests' outcome, separately from the trace. */
  testsOutcomeReported?: boolean;
  commandFinished: boolean | null;
  answer: string | null;
  /** Pass or fail from an external scorer, by scorer name. Null when none were reported. */
  scores?: Record<string, boolean> | null;
};

const NOT_REPORTED = "Not reported for this attempt. The grader does not assume it.";

export function gradeChecks(checks: GraderCheck[], observed: Observed): Assertion[] {
  return checks.map((check) => gradeCheck(check, observed));
}

export function gradeCheck(check: GraderCheck, observed: Observed): Assertion {
  switch (check.type) {
    case "tool_called": {
      const name = check.tool.replaceAll("_", " ");
      const ok = observed.toolsCalled.includes(check.tool);
      return {
        name: `Called ${name}`,
        passed: ok,
        detail: ok ? `${name} returned successfully in the trace.` : `${name} never returned successfully. The grader does not care why.`,
      };
    }
    case "fact_held":
      return flag(
        "Fact held",
        observed.factHeld,
        "The fact the environment can reveal made it into context.",
        "The environment had the fact, but it was not in context when the agent answered.",
      );
    case "evidence_cited":
      return flag("Evidence cited", observed.cited, "The answer points at a retrieved passage.", "The answer does not cite a passage.");
    case "tests_passed":
      return flag(
        "Independent tests",
        observed.testsPassed,
        "Hidden tests passed and a report was kept.",
        observed.testsRan
          ? "Tests ran and did not stay green with a required report."
          : observed.testsOutcomeReported
            ? "The runs file reports that the independent tests failed. No test run is in the trace."
            : "No independent test run is in the trace.",
      );
    case "patch_applied":
      return flag("Patch applied", observed.patchApplied, "A write landed in the workspace.", "No patch was applied.");
    case "command_finished":
      return flag(
        "Command finished",
        observed.commandFinished,
        "The command returned before the timeout.",
        "The command was missing or killed.",
      );
    case "answer_includes": {
      if (observed.answer === null) return { name: "Answer text", passed: false, detail: NOT_REPORTED };
      const ok = observed.answer.toLowerCase().includes(check.text.toLowerCase());
      return {
        name: "Answer text",
        passed: ok,
        detail: ok ? `The answer contains “${check.text}”.` : `The answer does not contain “${check.text}”.`,
      };
    }
    case "score_passed": {
      const value = observed.scores?.[check.scorer];
      if (value === undefined) return { name: `Scorer ${check.scorer}`, passed: false, detail: NOT_REPORTED };
      return {
        name: `Scorer ${check.scorer}`,
        passed: value,
        detail: value ? `${check.scorer} scored the attempt as passing.` : `${check.scorer} scored the attempt as failing.`,
      };
    }
    default:
      return { name: "Check", passed: false, detail: "Unknown check type." };
  }
}

function flag(name: string, value: boolean | null, yes: string, no: string): Assertion {
  if (value === null) return { name, passed: false, detail: NOT_REPORTED };
  return { name, passed: value, detail: value ? yes : no };
}
