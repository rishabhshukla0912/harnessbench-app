/**
 * HarnessBench verdict engine. Public API; see docs/verdict-engine.md.
 * Zero runtime dependencies, so the folder can be imported by other TypeScript
 * projects or driven through the JSON CLI in src/cli/verdict.ts.
 */
export { verdict, VERDICT_KIND, VERDICT_INPUT_KIND, ENGINE_VERSION } from "./verdict.ts";
export type { PermutationResult } from "./paired-test.ts";
export type {
  AttemptResult,
  Bar,
  BarResult,
  Comparison,
  HarnessSummary,
  Verdict,
  VerdictInput,
  VerdictOptions,
} from "./verdict.ts";
export {
  ALPHA,
  binomialCdfHalf,
  formatP,
  holm,
  mcnemarExactP,
  minimumDisagreements,
  moreDisagreementsNeeded,
  signFlipPermutationP,
  signTestP,
  EXACT_MAX_STATES,
  PERMUTATION_RESAMPLES,
  wilson,
} from "./paired-test.ts";
export {
  DEFAULT_LEVEL,
  DEFAULT_RESAMPLES,
  DEFAULT_SEED,
  MIN_RESAMPLES,
  pairedTaskBootstrap,
  quantileSorted,
  tailProbability,
  taskBootstrap,
} from "./bootstrap.ts";
export type {
  BootstrapOptions,
  Interval,
  IntervalMethod,
  PairedInterval,
  PairedRates,
} from "./bootstrap.ts";
export { meanPassAtK, passAtK } from "./pass-at-k.ts";
export { simulatePower } from "./power.ts";
export type { PowerOptions, PowerResult } from "./power.ts";
export { createRng } from "./rng.ts";
export type { Rng } from "./rng.ts";
export {
  betaInc,
  gammaP,
  logGamma,
  normalCdf,
  normalQuantile,
  studentTCdf,
  studentTQuantile,
} from "./distributions.ts";
