"""Writes src/lib/verdict/golden/permutation.json: exact two-sided sign-flip permutation p-values
by brute-force enumeration of every sign pattern, in exact rational arithmetic. Independent of the
dynamic-programming implementation in paired-test.ts. agent-evaluation-methodology checks paired.py
against a copy of the same file. Run from the repo root: python3 scripts/golden/make_permutation.py
"""
import json, itertools, random
from fractions import Fraction
def brute(d):
    nz=[x for x in d if x!=0]
    if not nz: return 1.0
    obs=abs(sum(nz)); c=0; t=0
    for s in itertools.product((1,-1),repeat=len(nz)):
        t+=1
        if abs(sum(a*b for a,b in zip(s,nz)))>=obs: c+=1
    return c/t
rng=random.Random(5)
cases=[]
fixed=[
 ("mcnemar 2 wins", [1,1,0,0]),
 ("mcnemar 6 wins", [1]*6),
 ("mcnemar 5 vs 1", [1]*5+[-1]),
 ("rates over 3 repeats", [Fraction(2,3),Fraction(0),Fraction(1,3),Fraction(-1,3),Fraction(1),Fraction(2,3)]),
 ("rates over 4 repeats", [Fraction(k,4) for k in (4,3,-1,2,0,1,1,-2,3)]),
 ("all ties", [0,0,0]),
]
for name,d in fixed: cases.append((name,d))
for i in range(6):
    n=rng.choice([4,8]); m=rng.randint(8,14)
    d=[Fraction(rng.randint(-n,n),n) for _ in range(m)]
    cases.append((f"random rates {i} ({m} tasks, {n} samples)",d))
out=[{"name":n,"differences":[float(x) for x in d],"p":float(brute([Fraction(x) for x in d]))} for n,d in cases]
json.dump({"source":"brute-force enumeration of all sign patterns in exact rational arithmetic (scripts/golden/make_permutation.py)","cases":out},open('src/lib/verdict/golden/permutation.json','w'),indent=None, separators=(",", ": "))
print(len(out))
