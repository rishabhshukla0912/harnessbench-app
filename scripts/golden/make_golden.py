"""Regenerate the golden fixtures for the verdict engine tests.

Run from the repo root:  python3 scripts/golden/make_golden.py
Needs SciPy and NumPy. Writes src/lib/verdict/golden/*.json and records the
library versions used, so a later SciPy change shows up in review.

The bootstrap reference re-implements the engine's seeded generator
(xoshiro128** with a splitmix32-style seeder) and the interval rule
independently in Python, then SciPy's own `scipy.stats.bootstrap` is used as a
second, implementation-independent check with many resamples.
"""

import json
import math
import os
import platform
from fractions import Fraction

import numpy as np
import scipy
from scipy import stats

OUT = os.path.join(os.path.dirname(__file__), "..", "..", "src", "lib", "verdict", "golden")
M32 = 0xFFFFFFFF


def meta():
    return {
        "generator": "scripts/golden/make_golden.py",
        "python": platform.python_version(),
        "scipy": scipy.__version__,
        "numpy": np.__version__,
    }


def write(name, payload):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")


# ---- exact binomial test -------------------------------------------------
BINOM_CASES = [
    (0, 1), (1, 0), (0, 5), (0, 6), (1, 7), (2, 2), (3, 0), (3, 10), (4, 0), (5, 5),
    (6, 0), (7, 1), (8, 2), (8, 20), (12, 3), (15, 15), (20, 8), (25, 40), (50, 70),
    (99, 101), (120, 80), (300, 380), (500, 430), (1, 1199), (0, 1200),
]


def binom_golden():
    rows = []
    for wins, losses in BINOM_CASES:
        p = stats.binomtest(wins, wins + losses, 0.5, alternative="two-sided").pvalue
        rows.append({"wins": wins, "losses": losses, "p": float(p)})
    write("scipy-binomtest.json", {"meta": meta(), "tolerance": 1e-9, "cases": rows})


# ---- distributions --------------------------------------------------------
def dist_golden():
    normal_cdf = [{"x": x, "cdf": float(stats.norm.cdf(x))} for x in [-8, -5, -3.2, -1.96, -1, -0.3, 0, 0.5, 1.2, 1.959964, 2.5, 4, 7]]
    normal_ppf = [{"p": p, "x": float(stats.norm.ppf(p))} for p in [1e-10, 1e-5, 0.001, 0.0125, 0.025, 0.2, 0.5, 0.8, 0.975, 0.999, 1 - 1e-7]]
    t_ppf = [{"p": p, "df": df, "x": float(stats.t.ppf(p, df))} for p, df in [(0.975, 1), (0.975, 2), (0.975, 4), (0.975, 9), (0.975, 21), (0.995, 9), (0.9, 3), (0.025, 9), (0.975, 99), (0.75, 5)]]
    write("scipy-distributions.json", {"meta": meta(), "cases": {"normalCdf": normal_cdf, "normalQuantile": normal_ppf, "studentTQuantile": t_ppf}})


# ---- seeded generator, independent copy ----------------------------------
def rotl(x, k):
    return ((x << k) | (x >> (32 - k))) & M32


def imul(a, b):
    return (a * b) & M32


class Rng:
    def __init__(self, seed):
        s = []
        x = seed & M32
        for _ in range(4):
            x = (x + 0x9E3779B9) & M32
            z = x
            z = imul(z ^ (z >> 16), 0x21F0AAAD)
            z = imul(z ^ (z >> 15), 0x735A2D97)
            z = (z ^ (z >> 15)) & M32
            s.append(z)
        if not any(s):
            s[0] = 1
        self.s = s

    def next_uint32(self):
        s = self.s
        result = imul(rotl(imul(s[1], 5), 7), 9)
        t = (s[1] << 9) & M32
        s[2] ^= s[0]
        s[3] ^= s[1]
        s[1] ^= s[2]
        s[0] ^= s[3]
        s[2] ^= t
        s[3] = rotl(s[3], 11)
        return result

    def int(self, n):
        return math.floor(self.next_uint32() / 4294967296 * n)


def tail(level, method, n):
    alpha = 1 - level
    if method == "percentile" or n < 2:
        return alpha / 2
    t = stats.t.ppf(1 - alpha / 2, n - 1)
    return float(stats.norm.cdf(-math.sqrt(n / (n - 1)) * t))


def reference_bootstrap(rates, seed, resamples, level, method):
    rng = Rng(seed)
    n = len(rates)
    means = np.empty(resamples)
    for b in range(resamples):
        total = 0.0
        for _ in range(n):
            total += rates[rng.int(n)]
        means[b] = total / n
    a = tail(level, method, n)
    lo, hi = np.quantile(means, [a, 1 - a])  # linear interpolation, type 7
    return float(np.mean(rates)), float(lo), float(hi)


# Per-task passes out of `repeats` attempts.
BOOT_CASES = [
    {"name": "10 tasks x 5 repeats, mixed", "repeats": 5, "passes": [0, 1, 5, 4, 3, 2, 5, 0, 1, 3], "seed": 1},
    {"name": "22 tasks x 4 repeats", "repeats": 4, "passes": [0, 4, 2, 3, 1, 4, 4, 0, 2, 2, 3, 1, 0, 4, 2, 3, 3, 1, 2, 4, 0, 2], "seed": 20261205},
    {"name": "6 tasks x 8 repeats, high pass", "repeats": 8, "passes": [8, 7, 8, 6, 8, 5], "seed": 42},
    {"name": "15 tasks x 3 repeats, low pass", "repeats": 3, "passes": [0, 0, 1, 0, 2, 0, 0, 1, 0, 0, 3, 0, 1, 0, 0], "seed": 7},
    {"name": "30 tasks x 2 repeats", "repeats": 2, "passes": [i % 3 for i in range(30)], "seed": 123456789},
    {"name": "12 tasks x 10 repeats", "repeats": 10, "passes": [10, 9, 0, 1, 5, 6, 7, 3, 10, 2, 8, 4], "seed": 4294967295},
]


def bootstrap_golden():
    rows = []
    for case in BOOT_CASES:
        rates = [p / case["repeats"] for p in case["passes"]]
        est, lo, hi = reference_bootstrap(rates, case["seed"], 2000, 0.95, "expanded-percentile")
        plo, phi = reference_bootstrap(rates, case["seed"], 2000, 0.95, "percentile")[1:]
        sp = stats.bootstrap(
            (np.array(rates),), np.mean, n_resamples=100_000, method="percentile",
            confidence_level=0.95, rng=np.random.default_rng(case["seed"]), vectorized=True,
        ).confidence_interval
        rows.append({
            **case,
            "resamples": 2000,
            "estimate": est,
            "expandedPercentile": {"low": lo, "high": hi},
            "percentile": {"low": plo, "high": phi},
            "scipyPercentile100k": {"low": float(sp.low), "high": float(sp.high)},
        })
    write("bootstrap-reference.json", {
        "meta": meta(),
        "note": "expandedPercentile and percentile come from an independent Python copy of the engine's generator and rule, so they must match to 1e-9. scipyPercentile100k is SciPy's own bootstrap with 100,000 resamples, a different generator, so it must match the engine's percentile interval at 100,000 resamples within one lattice step (1 / (tasks x repeats)).",
        "cases": rows,
    })


# ---- pass@k, exact rational arithmetic -----------------------------------
def pass_at_k_golden():
    rows = []
    for n, c, k in [(5, 0, 1), (5, 1, 1), (5, 2, 3), (10, 3, 5), (10, 10, 1), (20, 1, 10), (8, 4, 8), (100, 7, 10), (200, 50, 100), (3, 2, 2)]:
        exact = 1 - Fraction(math.comb(n - c, k), math.comb(n, k))
        rows.append({"n": n, "c": c, "k": k, "passAtK": float(exact)})
    write("pass-at-k.json", {"meta": meta(), "tolerance": 1e-12, "cases": rows})


if __name__ == "__main__":
    binom_golden()
    dist_golden()
    bootstrap_golden()
    pass_at_k_golden()
    print("wrote", os.path.normpath(OUT))
