"""Verification script for Task 1."""
import sys
sys.path.insert(0, "scripts")
from factor_pipeline.db import query

factors = query("SELECT factorName, dimension FROM factorcatalog ORDER BY factorName")
print(f"Total factors: {len(factors)}")
dims = {}
for f in factors:
    dims[f["dimension"]] = dims.get(f["dimension"], 0) + 1
print(f"By dimension: {dims}")
assert len(factors) == 39
assert dims == {"sentiment": 6, "technical": 8, "capital": 6, "external": 4, "a_share_specific": 15}