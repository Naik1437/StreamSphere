"""Small deterministic in-process recommendation benchmark."""
from time import perf_counter

from app import Inputs, recommend

catalog = [{"id": f"00000000-0000-0000-0000-{i:012d}", "category": f"category-{i % 8}"}
           for i in range(100)]
history = [{**catalog[i], "seconds": float((i % 20) + 1)} for i in range(100)]
payload = Inputs(catalog=catalog, history=history)
iterations = 2000
start = perf_counter()
for _ in range(iterations):
    result = recommend(payload)
elapsed = perf_counter() - start
assert len(result["ids"]) <= 12
assert not set(result["ids"]).intersection(item.id for item in payload.history if item.seconds > 0)
print(f"{iterations} recommendations in {elapsed:.3f}s; {elapsed * 1000 / iterations:.3f}ms/request; {iterations / elapsed:.0f} requests/s")
