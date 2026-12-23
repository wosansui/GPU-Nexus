import collector as c
from guard import Guard

monitor = Guard()
node = {}


def parse(stamp, age, state="ok", active=True):
    global node
    lines = [
        "PORTS",
        "L 20D1 1 0",
        "S 8401",
        "V 200",
        "I live-model",
        "E",
        f"Q gpu {state} {stamp} {age} 15",
        "Q apps ok 100 5 55",
        "G 0, GPU-abc, 93, 94400, 98000, 150, 61, 3600, 24",
        "A 123 GPU-abc -",
        "B 123 8401 fd",
    ]
    if active:
        lines.append("P 123 1 999 test 0:28 python")
    node = c.parse("104", lines, node, monitor)
    return node


assert parse(100, 0)["services"][0]["verified"]
ts = node["gpuTs"]
for age in [5, 10]:
    assert parse(100, age)["gpuTs"] == ts
    assert monitor.last == 100
assert not parse(115, 0, active=False)["services"][0]["verified"]
assert parse(130, 0)["gpus"][0]["guard"]["memory"]["level"] == 1
for state in ("failed", "paused", "blocked", "waiting", "unavailable"):
    sample = parse(145, 0, state)
    assert not sample["gpus"] and sample["gpuTs"] is None
    assert (
        sample["ports"][0][0] == 8401 and sample["services"][0]["name"] == "live-model"
    )
assert parse(445, 0)["gpus"][0]["guard"]["memory"]["level"] == 0
print("PASS cached alerts, stale PID, GPU gaps, ports during pause, recovery")
