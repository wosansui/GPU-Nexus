import collector as c
import shutil
import subprocess


# Exercise the sampler's actual argument parser without starting a model.
if shutil.which("awk"):
    parser = c.SCRIPT.split("read -r listener engine model < <(awk '", 1)[1].split(
        "' \"/proc/$pid/cmdline\"", 1
    )[0]
    for module, engine in [
        ("vllm.entrypoints.cli.main", "vllm"),
        ("vllm.entrypoints.openai.api_server", "vllm"),
        ("other.entrypoints.cli.main", "-"),
    ]:
        args = ["python", "-m", module, "serve", "demo", "--port", "9101", ""]
        result = subprocess.check_output(["awk", parser], input="\0".join(args).encode())
        assert result.decode().split()[:2] == ["9101", engine]


def root(pid, card, name="same"):
    return [
        f"G {card}, GPU-{card}, 90, 15, 95, 90, 40",
        f"P {pid} 1 1003 sample 01:00 python",
        f"D {pid} {name}",
        f"P {pid}1 {pid} 1003 sample 00:40 VLLM::Worker",
        f"A {pid}1 GPU-{card} VLLM::Worker",
    ]


omni = [
    "K vllm",
    "H 200",
    "M num_running_reqs 1",
    "M num_queue_reqs 4",
    "M num_requests_total 141",
    "O num_running_reqs 0",
    "O num_queue_reqs 0",
    "O num_requests_total 141",
    "O prompt_tokens_total 100",
    "O generation_tokens_total 4463",
    "M generation_tokens_total 4463",
]
sg = [
    "K sglang",
    "H 404",
    "J 200",
    "R 0",
    "F num_running_reqs 7",
    "F num_queue_reqs 2",
    "F decode_tokens 100",
]


def internal(port, pid, stats, name="same", time=100):
    return [
        f"U {port} {pid}",
        f"W {pid}0",
        "V 200",
        "I " + name,
        f"T {time}",
        *stats,
        "E",
    ]


for key in c.ALLOWED:
    a = ["PORTS"] + root(22, 0) + root(33, 1)
    b = c.parse(key, a + internal(9102, 22, omni) + internal(9101, 33, sg), {})
    assert not b["ports"] and len(b["services"]) == 2
    one, two = b["services"]
    assert (one["gpus"], one["internalPorts"], one["metrics"]["num_running_reqs"]) == (
        [1],
        [9101],
        7,
    )
    assert two["engine"] == "vllm_omni" and two["gpus"] == [0]
    assert [
        two["metrics"][k]
        for k in (
            "num_running_reqs",
            "num_queue_reqs",
            "num_requests_total",
            "generation_tokens_total",
        )
    ] == [0, 0, 141, 4463]
    assert not any(g["processModels"] for g in b["gpus"])
    c.hosts[key] = b
    p = c.point()
    assert (
        p["services"][key]["9101"][1:3] == [7, 2]
        and p["services"][key]["9102"][5] == 141
    )
    d = c.parse(
        key, a + internal(9101, 33, sg[:-1] + ["F decode_tokens 300"], time=105), b
    )
    assert d["services"][0]["metrics"]["gen_throughput"] == 40
    for wrong in [
        internal(9101, 33, sg, "wrong"),
        internal(9101, 44, sg),
        internal(9101, 33, []),
        internal(9101, 33, sg + ["V 401"]),
        internal(min(c.ALLOWED[key]), 33, sg),
    ]:
        bad = c.parse(key, a + wrong, b)
        assert not bad["services"] and all(g["processModels"] for g in bad["gpus"])
    for bad in ["A 331", "P 331", "D 33"]:
        assert not c.parse(
            key, [l for l in a if not l.startswith(bad)] + internal(9101, 33, sg), b
        )["services"]
    assert not c.parse(key, a + ["Q apps failed 0 0 10"] + internal(9101, 33, sg), b)[
        "services"
    ]
    assert not c.parse(key, a + internal(9101, 33, ["K sglang", "H 404", "J 404"]), b)[
        "services"
    ][0]["metrics"]
    port = min(c.ALLOWED[key])
    proxy = [f"L {port:X} 1 8", f"S {port}", "V 200", "I same", *omni, "E"]
    merged = c.parse(key, a + proxy + internal(9102, 22, omni), {})
    assert merged["ports"] == [[port, 1, 8]] and len(merged["services"]) == 1
    assert merged["services"][0]["ports"] == [port, 9102] and merged["services"][0][
        "internalPorts"
    ] == [9102]

    def scrape(old, stamp, requests, inode=123):
        stats = [f"O num_requests_total {requests}" if x.startswith("O num_requests_total ") else x for x in omni]
        public = [*proxy[:4], f"W {inode}", f"T {stamp}", *stats, "E"]
        return c.parse(key, a + public + internal(9102, 22, omni, time=stamp), old)

    exact = scrape({}, 100, 141)
    skew = scrape(exact, 105, 142)
    assert len(skew["services"]) == 1
    assert len(scrape(skew, 110, 143)["services"]) == 2
    assert len(scrape(exact, 105, 142, inode=456)["services"]) == 2
    assert len(scrape(exact, 130, 142)["services"]) == 2
print(
    "PASS 5 nodes, internal identity, stale workers, same-name instances, proxy, Omni globals, gaps and history"
)
