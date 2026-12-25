import collector as c


def sample(port, model, ids, old=None, worker="44"):
    lines = ["PORTS"]
    if port:
        lines.extend(
            [f"L {port:X} 1 2", f"B {worker} {port} arg", f"S {port}", "H 404", "V 200"]
        )
        if model:
            lines.append("I " + model)
        lines.append("E")
        for i in ids:
            lines.extend(
                [
                    f"G {i}, uuid{i}, 0, 0, 99, 1, 30",
                    f"P {900 + i} {worker} 1 test 00:00 sglang::scheduler",
                    f"A {900 + i} uuid{i} sglang::scheduler_TP{i}",
                ]
            )
    return c.parse("102", lines, old or {})


named = sample(8201, "example/sample", [0])
assert named["services"][0]["entries"][0]["modelId"] == "example/sample"
private = sample(8201, "/data/weights/sample", [0])
assert "modelId" not in private["services"][0]["entries"][0]
a = sample(8201, "first", [0, 2])
assert a["services"][0]["gpus"] == [0, 2]
b = sample(8201, "next", [4, 5, 6, 7], a)
assert b["services"][0]["name"] == "next" and b["services"][0]["gpus"] == [4, 5, 6, 7]
empty = sample(None, None, [], b)
assert not empty["services"] and not empty["ports"]
unknown = sample(8201, None, [], a)
assert not unknown["services"] and unknown["ports"]
outside = sample(8302, "wrong", [2])
assert not outside["services"] and not outside["ports"]
unbound = sample(8202, "unbound", [])
assert not unbound["services"][0]["verified"] and not unbound["services"][0]["gpus"]
print("PASS dynamic model, GPU change, idle, unavailable API, scope, unbound GPU")

tp = [
    "PORTS",
    "P 44 1 1 sample 00:12 python",
    "D 44 Vision-Demo",
    "A 44 gpu6 python",
    "G 6, gpu6, 0, 100, 200, 20, 28",
    "G 7, gpu7, 0, 100, 200, 20, 28",
]
for i in (6, 7):
    tp += [
        f"P 10{i} 44 1 sample 00:11 sglang::scheduler",
        f"A 10{i} gpu{i} sglang::scheduler_TP{i - 6}",
    ]
inferred = c.parse("104", tp, {})
assert not inferred["services"] and not inferred["ports"]
assert all(
    g["processModels"] == [dict(pid="44", name="Vision-Demo")] for g in inferred["gpus"]
)
live = c.parse(
    "104",
    tp + ["B 44 8405 fd", f"L {8405:X} 1 0", "S 8405", "V 200", "I official", "E"],
    inferred,
)
assert live["services"][0]["gpus"] == [6, 7] and all(
    not g["processModels"] for g in live["gpus"]
)
renamed = c.parse("104", tp + ["D 44 new-model"], inferred)
assert all(g["processModels"][0]["name"] == "new-model" for g in renamed["gpus"])
assert not c.parse("104", ["PORTS", tp[4]], inferred)["gpus"][0]["processModels"]
assert not c.parse(
    "104", [line.replace("Vision-Demo", "/tmp/private") for line in tp], {}
)["gpus"][0]["processModels"]
print(
    "PASS model process fallback, TP deduplication, replacement, exit, restricted ports, API precedence"
)
