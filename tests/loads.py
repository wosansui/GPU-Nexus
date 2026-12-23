import collector as c


def sample(k, port, fields, old=None, stamp=100, model="Deep", listener=77):
    return c.parse(
        k,
        [
            "PORTS",
            f"L {port:X} 1 40",
            f"S {port}",
            f"W {listener}",
            "V 200",
            "I " + model,
            f"T {stamp}",
            *fields,
            "E",
        ],
        old or {},
    )


def sg(count, code=200):
    return [
        "H 404",
        "K sglang",
        f"J {code}",
        "R 0",
        "F num_running_reqs 32",
        "F num_queue_reqs 6",
        "F token_usage 0.47",
        f"F decode_tokens {count}",
    ]


def vllm(count):
    return [
        "H 200",
        "K vllm",
        "M num_running_reqs 19",
        "M num_running_reqs 2",
        "M num_queue_reqs 3",
        "M token_usage 0.5",
        "M token_usage 0.25",
        "M prefix_cache_hits_total 100",
        "M prefix_cache_queries_total 200",
        "M num_requests_total 123",
        "M num_requests_total 2",
        f"M generation_tokens_total {count}",
    ]


def main(n):
    return n["services"][0]


def metric(n):
    return main(n)["metrics"]


a = sample("101", 8100, sg(100))
assert main(a)["source"] == 8100 and main(a)["metricPath"] == "/v1/loads"
assert metric(a) == dict(num_running_reqs=32, num_queue_reqs=6, token_usage=0.47)
b = sample("101", 8100, sg(1100), a, 105)
assert main(b)["engine"] == "sglang" and metric(b)["gen_throughput"] == 200
assert not metric(sample("101", 8100, sg(1, 404), a, 105))
for change in [
    dict(stamp=125),
    dict(stamp=105, model="new"),
    dict(stamp=105, listener=81),
]:
    assert "gen_throughput" not in metric(sample("101", 8100, sg(2000), a, **change))
v = sample("105", 8500, vllm(10000))
assert main(v)["engine"] == "vllm" and main(v)["metricPath"] == "/metrics"
assert "gen_throughput" not in metric(v)
z = sample("105", 8500, vllm(11750), v, 105)
m = metric(z)
assert [
    m[k]
    for k in [
        "gen_throughput",
        "num_running_reqs",
        "num_queue_reqs",
        "num_requests_total",
        "token_usage",
        "cache_hit_rate",
    ]
] == [350, 21, 3, 125, 0.375, 0.5]
assert "gen_throughput" not in metric(sample("105", 8500, vllm(0), v, 105))
assert metric(sample("105", 8500, vllm(10000), v, 105))["gen_throughput"] == 0
lines = [
    "PORTS",
    "P 42 1 1003 sample 01:00 python",
    "B 42 8301 arg",
    "G 0, gpu0, 98, 9, 11, 90, 41",
    "A 42 gpu0 python",
]
for p in [8301, 8302]:
    lines += [
        f"L {p:X} 1 6",
        f"S {p}",
        "V 200",
        "I same",
        "K sglang",
        "H 200",
        "M gen_throughput 100",
        "M num_running_reqs 2",
        "M num_queue_reqs 0",
        "M generation_tokens_total 250",
        "M prompt_tokens_total 200",
        "M num_requests_total 4",
        "E",
    ]
service = c.parse("103", lines, {})["services"]
assert (
    len(service) == 1
    and service[0]["ports"] == [8301, 8302]
    and service[0]["metrics"]["num_running_reqs"] == 2
)
print("PASS fallback, counters, reset, model changes, multi-engine, shared ports")
