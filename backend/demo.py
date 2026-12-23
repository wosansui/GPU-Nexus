"""Reproducible synthetic signals. Never invoke SSH, GPU utilities or webhooks."""

import asyncio, time, math, sqlite3, json, contextlib
import collector as c
from settings import NODES, STATE
from guard import Guard

MODELS = [
    "Atlas-Chat-32B",
    "Orion-Vision-7B",
    "Lyra-Text-14B",
    "Nova-MoE-8x7B",
    "Echo-Audio-3B",
]
ENGINES = ["sglang", "vllm", "vllm", "sglang", "vllm_omni"]


def usage(t, i):
    return round(
        min(
            100,
            max(
                0,
                75
                - i * 9
                + 14 * math.sin(t / 67 + i / 2)
                + 6 * math.sin(t / 19 + i)
                + 5 * math.cos(t / 8.3),
            ),
        ),
        1,
    )


def metrics(t, i):
    u = usage(t, i)
    return dict(
        gen_throughput=round((7 + i) * u, 1),
        num_running_reqs=int(u / 3),
        num_queue_reqs=max(0, int(u / 4) - 20),
        token_usage=u / 110,
        cache_hit_rate=(72 + i * 3) / 100,
        num_requests_total=int((t - 1600000000) / (12 + i)),
        generation_tokens_total=int(t * 300),
        prompt_tokens_total=int(t * 500),
    )


def sample(t):
    for i, key in enumerate(NODES):
        port = 8100 + i * 100
        name = MODELS[i]
        gpus = []
        for j in range(8):
            u = min(100, max(0, usage(t, i) + (j - 3.5) * 2))
            used = int(32000 + u * 540)
            gpus.append(
                dict(
                    id=j,
                    util=round(u, 1),
                    used=used,
                    free=98304 - used,
                    total=98304,
                    temp=int(32 + u / 3),
                    power=int(80 + u * 3),
                    pids=[
                        dict(
                            pid=2000 + i * 10 + j,
                            user="demo",
                            age="01:02",
                            proc="worker",
                        )
                    ],
                    processModels=[],
                )
            )
        Guard().update({g["id"]: g for g in gpus})
        m = metrics(t, i)
        service = dict(
            name=name,
            gpus=list(range(8)),
            ports=[port],
            internalPorts=[],
            parallel="TP8",
            active=True,
            verified=True,
            engine=ENGINES[i],
            source=port,
            metricPath="/metrics",
            metrics=m,
            entries=[dict(port=port, models=200, http=200, inferred=False)],
        )
        c.hosts[key] = dict(
            id=key,
            status="ok",
            gpus=gpus,
            ports=[[port, 1, m["num_running_reqs"] + 2]],
            queries={},
            services=[service],
            ts=t,
            gpuTs=t,
        )


def seed():
    now = int(time.time())
    with contextlib.closing(sqlite3.connect(STATE / "history.db")) as db, db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS history(ts INTEGER PRIMARY KEY,data TEXT)"
        )
        last = db.execute("SELECT MAX(ts) FROM history").fetchone()[0]
        if last and last > now - 60:
            return
        db.execute("DELETE FROM history")
        for ts in range(now - 86400, now, 30):
            p = dict(ts=ts, nodes={}, services={}, names={})
            for i, key in enumerate(NODES):
                port = str(8100 + i * 100)
                m = metrics(ts, i)
                p["nodes"][key] = usage(ts, i)
                p["names"][key] = {port: MODELS[i]}
                p["services"][key] = {
                    port: [
                        m["gen_throughput"],
                        m["num_running_reqs"],
                        m["num_queue_reqs"],
                    ]
                }
            db.execute(
                "INSERT INTO history VALUES(?,?)",
                (ts, json.dumps(p, separators=(",", ":"))),
            )


async def run():
    while True:
        sample(int(time.time()))
        await asyncio.sleep(5)
