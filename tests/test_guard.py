from guard import Guard
import collector


def card(free=7724, temp=65, margin=20):
    return dict(free=free, temp=temp, tlimit=margin, total=97887)


def step(t, *args):
    g = card(*args)
    mon.update({"a": g}, t)
    return g["guard"]


mon = Guard()
for t in range(0, 70, 5):
    assert step(t)["memory"]["level"] == 0
for t in range(70, 100, 5):
    assert step(t, 4096)["memory"] == dict(level=0, phase="checking")
assert step(100, 4096)["memory"]["level"] == 1
assert step(105, 2048)["memory"]["level"] == 1
assert step(110, 2048)["memory"]["level"] == 1
assert step(115, 2048)["memory"]["level"] == 2
for t in range(120, 150, 5):
    assert step(t, 3400)["memory"]["level"] == 2
assert step(150, 3400)["memory"]["level"] == 1
for t in range(155, 185, 5):
    assert step(t, 5200)["memory"]["phase"] == "recovering"
assert step(185, 5200)["memory"]["level"] == 0
assert step(190, 1024)["memory"]["level"] == 2
assert step(195, None)["memory"] is None
assert step(200, 3072)["memory"]["level"] == 0
assert step(210, 3072)["memory"]["level"] == 0
assert step(230, 3072)["memory"]["level"] == 0
assert step(235, 8000, 85, None)["thermal"]["level"] == 2
assert step(240, 8000, None, None)["thermal"] is None
for t in range(245, 275, 5):
    assert step(t, 8000, 77, 5)["thermal"]["level"] == 0
assert step(275, 8000, 77, 5)["thermal"]["level"] == 1
assert step(280, 8000, 82, 0)["thermal"]["level"] == 2
for t in range(285, 315, 5):
    assert step(t)["thermal"]["level"] == 2
assert step(315)["thermal"]["level"] == 0
for t in range(320, 355, 5):
    gpus = {"a": card(3000), "b": card(7300)}
    mon.update(gpus, t)
assert [g["guard"]["memory"]["level"] for g in gpus.values()] == [1, 0]
mon.update({}, 355)
assert step(360, 3000)["memory"]["level"] == 0
assert step(365, 500)["memory"]["level"] == 2
assert step(370, -1)["memory"] is None
a = collector.parse(
    "102", ["PORTS", "G 0, GPU-123, 100, 89527, 97887, 220, 62, 7724, 23"], {}, Guard()
)
g = a["gpus"][0]
assert (
    g["free"] == 7724
    and g["guard"]["memory"]["level"] == 0
    and g["guard"]["thermalMargin"] == 23
)
print(
    "PASS measured memory, timed thresholds, recovery, missing data, gaps, thermal margin, multi-card isolation, parse"
)
