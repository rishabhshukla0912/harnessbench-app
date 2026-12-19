import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simulatePower } from "./power.ts";

describe("power simulation", () => {
  it("no gain: significant at most about alpha, and seeded", () => {
    const a = simulatePower({ tasks: 22, samples: 4, gain: 0, draws: 200, seed: 3 });
    const b = simulatePower({ tasks: 22, samples: 4, gain: 0, draws: 200, seed: 3 });
    assert.deepEqual(a, b);
    assert.ok(a.significant + a.wrongDirection <= 0.08, JSON.stringify(a));
  });
  it("more tasks, more power", () => {
    const small = simulatePower({ tasks: 22, samples: 8, gain: 0.25, draws: 150 });
    const large = simulatePower({ tasks: 120, samples: 8, gain: 0.25, draws: 150 });
    assert.ok(large.significant > small.significant, `${small.significant} vs ${large.significant}`);
  });
  it("a bar at the true gain clears rarely: the lower bound sits below the truth", () => {
    const r = simulatePower({ tasks: 120, samples: 8, gain: 0.1, draws: 100, bar: { minRelativeGain: 0.1, tokensNotHigher: false } });
    assert.ok(r.barCleared !== null && r.barCleared < 0.2, String(r.barCleared));
  });

  it("rejects a gain at or below -100% and an alpha outside 0 to 1", () => {
    assert.throws(() => simulatePower({ tasks: 5, samples: 2, gain: -2, draws: 10 }), /gain must be above -1/);
    assert.throws(() => simulatePower({ tasks: 5, samples: 2, gain: 0.1, alpha: 2, draws: 10 }), /alpha must be between 0 and 1/);
  });
});
