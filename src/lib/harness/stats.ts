/**
 * Small-sample statistics for paired harness comparisons.
 *
 * The implementation lives in the verdict engine (src/lib/verdict/), the one
 * statistics core shared with the CLI and other repos. This module keeps the
 * names the app has always imported.
 */
export {
  ALPHA,
  binomialCdfHalf,
  formatP,
  holm,
  minimumDisagreements,
  moreDisagreementsNeeded,
  signTestP,
  wilson,
} from "../verdict/paired-test.ts";
export { taskBootstrap } from "../verdict/bootstrap.ts";
