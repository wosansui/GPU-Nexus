"""Read-only shared sampler. Every host has one long-running SSH channel."""

import re, asyncio, collections, contextlib, json, math, sqlite3, subprocess, time
from pathlib import Path
from guard import Guard

ROOT = Path(__file__).resolve().parent
from settings import STATE, NODES

RANGES = {key: spec["ports"] for key, spec in NODES.items()}
ALLOWED = {}
for node in RANGES:
    allowed = set()
    for lo, hi in RANGES[node]:
        if type(lo) is not int or type(hi) is not int or not (1 <= lo <= hi <= 65535):
            raise ValueError(f"Invalid business port range for {node}")
        allowed.update(range(lo, hi + 1))
    if not isinstance(RANGES[node], list) or not node.isdecimal():
        raise ValueError("Invalid port configuration")
    ALLOWED[node] = frozenset(allowed)
SCRIPT = (ROOT / "probe.sh").read_text("utf-8")
hosts = {
    k: dict(id=k, ts=0, gpus=[], services=[], ports=[], status="connecting")
    for k in RANGES
}
recent = collections.deque(maxlen=720)
database = None
report = None
REPORT_IDS = tuple(RANGES)
UTIL_RETENTION = 7 * 86400


def utilization_storage(db):
    """Retain node averages only. Backfill the existing history before it rolls off."""
    with db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS utilization(ts INTEGER PRIMARY KEY, nodes TEXT NOT NULL)"
        )
        db.execute("""INSERT OR IGNORE INTO utilization
                      SELECT ts,json_extract(data,'$.nodes') FROM history""")


def weighted_utilization(rows, start, end):
    """Clip each sample to [start,end), the next observation and a 31 s gap limit."""
    totals = {key: [0, 0] for key in REPORT_IDS}
    for i, (ts, values) in enumerate(rows):
        until = rows[i + 1][0] if i + 1 < len(rows) else end
        seconds = min(until, ts + 31, end) - max(ts, start)
        if seconds <= 0:
            continue
        for key, value in values.items():
            if key in totals and value is not None:
                totals[key][0] += seconds * value
                totals[key][1] += seconds
    return {
        key: (round(weighted / duration, 2) if duration else None, duration)
        for key, (weighted, duration) in totals.items()
    }


def interval_report(db, start, end, now):
    through = min(now, end)
    rows = [
        (ts, json.loads(raw))
        for ts, raw in db.execute(
            "SELECT ts,nodes FROM utilization WHERE ts>? AND ts<? ORDER BY ts",
            (start - 31, through),
        )
    ]
    values = weighted_utilization(rows, start, through)
    items = [
        dict(id=key, avg=avg, coverage=seconds)
        for key, (avg, seconds) in values.items()
    ]
    items.sort(key=lambda r: (r["avg"] is None, -(r["avg"] or 0), r["id"]))
    earliest = db.execute("SELECT min(ts) FROM utilization").fetchone()[0]
    return dict(start=start, end=end, through=through, earliest=earliest, items=items)


def read_interval(start, end, now):
    with contextlib.closing(
        sqlite3.connect(
            (STATE / "history.db").as_uri() + "?mode=ro", uri=True, timeout=3
        )
    ) as db:
        return interval_report(db, start, end, now)


def summarize(now, rows, devices):
    """Each stored observation represents at most one 30 s interval. Ignore gaps."""
    stats = []
    periods = {
        hours: weighted_utilization(rows, now - hours * 3600, now) for hours in (8, 24)
    }
    for key in REPORT_IDS:
        h = devices[key]
        cards = h["gpus"] if h["online"] else []
        memory = [g["used"] for g in cards if g["used"] is not None]
        item = dict(
            id=key,
            cards=len(cards),
            sample=h.get("gpuTs", h["ts"]) if cards else None,
            memory=round(sum(memory) / len(memory) / 1024, 1) if memory else None,
        )
        for hours in (8, 24):
            mean, duration = periods[hours][key]
            item["avg" + str(hours)] = mean
            item["coverage" + str(hours)] = duration
        stats.append(item)
    stats.sort(key=lambda r: (r["avg24"] is None, -(r["avg24"] or 0), r["id"]))
    return dict(ts=now, next=(now // 3600 + 1) * 3600, items=stats)


def update_report(now, devices, db):
    global report
    if report and report["ts"] // 3600 == now // 3600:
        online = {h["id"] for h in devices if h["online"] and h["gpus"]}
        if now - report["ts"] < 30 or not any(
            r["coverage24"] < 30 and r["id"] in online for r in report["items"]
        ):
            return
    rows = [
        (ts, json.loads(raw)["nodes"])
        for ts, raw in db.execute(
            "SELECT ts,data FROM history WHERE ts>? AND ts<=? ORDER BY ts",
            (now - 86400 - 31, now),
        )
    ]
    current = summarize(now, rows, {h["id"]: h for h in devices})
    with db:
        db.execute("DELETE FROM reports WHERE hour<=?", (now // 3600 - 24,))
        db.execute(
            "INSERT OR REPLACE INTO reports VALUES(?,?)",
            (now // 3600, json.dumps(current)),
        )
    report = current


def num(x):
    try:
        f = float(x)
        if math.isfinite(f):
            return round(f, 4)
    except ValueError:
        pass
    return None


def same_proxy_sample(proxy, direct, previous):
    """Allow one skewed scrape after an exact match on the same two sockets."""
    if not proxy.get("signature") or not direct.get("signature"):
        return False
    if proxy["name"] != direct["name"] or proxy.get("engine") != direct.get("engine"):
        return False
    for entry in (proxy, direct):
        prior = previous.get(entry["port"], {})
        if not entry.get("listener") or any(
            entry.get(k) != prior.get(k) for k in ("listener", "name", "engine")
        ):
            return False
        if entry.get("observed") is None or prior.get("observed") is None:
            return False
        if not 0 < entry["observed"] - prior["observed"] <= 12:
            return False
    if previous[proxy["port"]].get("matchedPort") != direct["port"]:
        return False
    if abs(proxy["observed"] - direct["observed"]) > 1:
        return False
    a, b = proxy["signature"][1], direct["signature"][1]
    return abs(a[-1] - b[-1]) <= 4 and (
        all(x <= y for x, y in zip(a, b)) or all(x >= y for x, y in zip(a, b))
    )


def discover(endpoints, procs, apps, gpus, bindings, declared, previous=None):
    # Join GPU UUID -> PID -> closest serving ancestor -> local listening port.
    workers = collections.defaultdict(list)
    for pid, uuid, role in apps:
        if uuid not in gpus:
            continue
        card = gpus[uuid]
        _, user, age, proc = procs.get(pid, ("", "—", "—", "—"))
        card["pids"].append(
            dict(pid=pid, user=user, age=age, proc=role if role != "-" else proc)
        )
        parent = pid
        fallback = None
        for _ in range(8):
            if parent in declared and parent in procs and procs[parent][1] == user:
                fallback = dict(pid=parent, name=declared[parent])
            if parent in bindings:
                pairs = bindings[parent]
                targets = {p for p, kind in pairs if kind == "fd"} or {
                    p for p, kind in pairs
                }
                for port in targets:
                    if endpoints.get(port, {}).get("internal") and not fallback:
                        continue
                    workers[port].append((card["id"], role, parent))
                if targets.intersection(endpoints):
                    fallback = None
                break
            if fallback:
                break
            if parent not in procs:
                break
            parent = procs[parent][0]
        if fallback and fallback not in card["processModels"]:
            card["processModels"].append(fallback)

    # A proxy may report the same backend as a direct port. Require matching
    # nonzero counters and a unique local process group, never just a model name.
    groups = {}
    signatures = collections.defaultdict(set)
    for port, entry in sorted(endpoints.items()):
        if not workers[port]:
            continue
        roots = tuple(sorted({w[2] for w in workers[port]}))
        group = (entry["name"], roots)
        groups.setdefault(group, []).append(entry)
        if entry["signature"]:
            signatures[entry["signature"]].add(group)
    for port, entry in sorted(endpoints.items()):
        if workers[port] or entry.get("internal"):
            continue
        matches = signatures.get(entry["signature"], set())
        group = (entry["name"], port)
        if len(matches) == 1:
            group = next(iter(matches))
            entry["matchedPort"] = next(
                e["port"] for e in groups[group]
                if workers[e["port"]] and e["signature"] == entry["signature"]
            )
        elif not matches and previous:
            # Do not renew this association without another exact match.
            candidate = previous.get(port, {}).get("matchedPort")
            if candidate in endpoints and workers[candidate] and same_proxy_sample(
                entry, endpoints[candidate], previous
            ):
                roots = tuple(sorted({w[2] for w in workers[candidate]}))
                group = (entry["name"], roots)
        groups.setdefault(group, []).append(entry)
    result = []
    for entries in groups.values():
        # Keep the original history key if a public proxy is also present.
        entries.sort(key=lambda e: (bool(e.get("internal")), e["port"]))
        ports = [e["port"] for e in entries]
        links = [w for p in ports for w in workers[p]]
        cards = sorted({w[0] for w in links})
        parallel = []
        for axis in ("TP", "DP", "EP", "PP"):
            ranks = {
                int(k)
                for _, role, _ in links
                for k in re.findall(axis + r"(\d+)", role)
            }
            if len(ranks) > 1 and max(ranks) + 1 == len(ranks):
                parallel.append(axis + str(len(ranks)))
        main = next((e for e in entries if "gen_throughput" in e["metrics"]), None)
        if main is None:
            main = next(
                (e for e in entries if "num_running_reqs" in e["metrics"]), None
            )
        metrics = main["metrics"] if main else {}
        for entry in entries:
            entry.pop("metrics")
            entry.pop("signature")
            entry["inferred"] = bool(links and not workers[entry["port"]])
        result.append(
            dict(
                ports=ports,
                internalPorts=[e["port"] for e in entries if e.get("internal")],
                gpus=cards,
                parallel=" / ".join(parallel),
                verified=bool(cards),
                active=True,
                entries=entries,
                name=entries[0]["name"],
                metrics=metrics,
                source=main["port"] if main else None,
                metricPath=main.get("metricPath", "/metrics") if main else None,
                engine=(main or entries[0]).get("engine"),
                rateSeconds=main.get("rateSeconds") if main else None,
            )
        )
    return sorted(result, key=lambda s: s["ports"][0])


def finish_metrics(e, previous):
    # Omni publishes both global and per-stage series. Never add pipeline stages.
    if "omni" in e:
        e["metrics"] = e.pop("omni")
        e["engine"] = "vllm_omni"
        e.pop("kv_count", None)
    metrics = e["metrics"]
    if e["http"] != 200:
        metrics.clear()
    fallback = e.pop("fallback", {})
    if (
        e.get("loads") == 200
        and e.get("engine") == "sglang"
        and "num_running_reqs" in fallback
        and "num_queue_reqs" in fallback
    ):
        metrics.update(fallback)
        e["metricPath"] = "/v1/loads"
    count = e.pop("kv_count", 0)
    if count > 1 and "token_usage" in metrics and "token_usage" not in fallback:
        metrics["token_usage"] = round(metrics["token_usage"] / count, 5)
    if e.get("engine") == "vllm":
        hits = metrics.get("prefix_cache_hits_total")
        queries = metrics.get("prefix_cache_queries_total")
        if queries and hits is not None and 0 <= hits <= queries:
            metrics["cache_hit_rate"] = round(hits / queries, 5)
    counter = metrics.pop("decode_tokens", None) if fallback else None
    if e.get("engine") in ("vllm", "vllm_omni"):
        counter = metrics.get("generation_tokens_total")
    if counter is None or e.get("observed") is None:
        return
    e["tokenCounter"] = counter
    prev = previous.get(e["port"])
    if not prev or prev.get("tokenCounter") is None:
        return
    if any(
        e.get(k) != prev.get(k)
        for k in ("name", "engine", "ranks", "metricPath", "listener")
    ):
        return
    elapsed = e["observed"] - prev["observed"]
    delta = counter - prev["tokenCounter"]
    if 0.5 <= elapsed <= 20 and delta >= 0:
        metrics["gen_throughput"] = round(delta / elapsed, 2)
        e["rateSeconds"] = round(elapsed, 2)


def parse(key, lines, old, monitor=None):
    ts = int(time.time())
    gpus = {}
    apps = []
    procs = {}
    ports = []
    endpoints = {}
    declared = {}
    queries = {}
    bindings = collections.defaultdict(set)
    previous = (
        {a["port"]: a for s in old.get("services", []) for a in s["entries"]}
        if old.get("status") in ("ok", "nogpu")
        else {}
    )
    e = None
    if ALLOWED[key] and ("PORTS" not in lines or "PORT_ERROR" in lines):
        raise ValueError("No valid socket snapshot")
    for line in lines:
        tag, _, v = line.partition(" ")
        if tag == "Q":
            kind, state, stamp, age, retry = v.split()
            queries[kind] = dict(
                state=state, stamp=int(stamp), age=int(age), retry=int(retry)
            )
        elif tag == "G":
            i, uuid, *vals = map(str.strip, v.split(","))
            gpus[uuid] = dict(
                zip(
                    ("util", "used", "total", "power", "temp", "free", "tlimit"),
                    map(num, vals),
                ),
                id=int(i),
                pids=[],
                processModels=[],
            )
        elif tag == "A":
            apps.append(v.split(maxsplit=2))
        elif tag == "P":
            pid, parent, uid, user, age, name = v.split(maxsplit=5)
            procs[pid] = (parent, user, age, name)
        elif tag == "D":
            pid, _, name = v.partition(" ")
            if pid.isdecimal() and re.fullmatch(
                r"[A-Za-z0-9][A-Za-z0-9_.:+-]{0,159}", name
            ):
                declared[pid] = name
        elif tag == "L":
            p, l, c = v.split()
            port = int(p, 16)
            if port in ALLOWED[key]:
                ports.append([port, int(l), int(c)])
        elif tag == "B":
            pid, p, method = v.split()
            if int(p) in ALLOWED[key]:
                bindings[pid].add((int(p), method))
        elif tag == "S":
            p = int(v)
            e = (
                dict(
                    port=p, http=None, models=None, ident=None, metrics={}, fallback={}
                )
                if p in ALLOWED[key]
                else None
            )
        elif tag == "U":
            e = None
            raw, _, pid = v.partition(" ")
            if raw.isdecimal() and len(raw) <= 5 and pid in declared and pid in procs:
                p = int(raw)
                if ALLOWED[key] and 1024 <= p <= 65535 and p not in ALLOWED[key]:
                    e = dict(
                        port=p,
                        internal=True,
                        pid=pid,
                        http=None,
                        models=None,
                        ident=None,
                        metrics={},
                        fallback={},
                    )
        elif e is None:
            continue
        elif tag == "E":
            if e["models"] != 200:
                e["ident"] = None
            name = e["ident"] or (
                e.get("model") if e["http"] == 200 and e["metrics"] else None
            )
            if e.get("internal"):
                valid = (
                    e["ident"] == declared[e["pid"]]
                    and e.get("engine") in ("sglang", "vllm")
                    and e.get("listener", "").isdecimal()
                    and e["port"] not in endpoints
                )
                if valid:
                    bindings[e["pid"]].add((e["port"], "internal"))
            else:
                valid = any(row[0] == e["port"] for row in ports)
            if name and valid:
                e["name"] = name
                finish_metrics(e, previous)
                keys = (
                    "prompt_tokens_total",
                    "generation_tokens_total",
                    "num_requests_total",
                )
                counters = tuple(e["metrics"].get(k) for k in keys)
                e["signature"] = (name, counters) if all(counters) else None
                endpoints[e["port"]] = e
            e = None
        elif tag == "H":
            e["http"] = num(v)
        elif tag == "J":
            e["loads"] = num(v)
        elif tag == "K" and v in ("vllm", "sglang"):
            e["engine"] = v
        elif tag == "T":
            e["observed"] = num(v)
        elif tag == "R":
            e["ranks"] = v
        elif tag == "W":
            e["listener"] = v
        elif tag == "F":
            k, _, raw = v.partition(" ")
            value = num(raw)
            if value is not None and value >= 0:
                e["fallback"][k] = value
        elif tag == "N":
            e["model"] = v.split("/")[-1][:160]
        elif tag == "V":
            e["models"] = num(v)
        elif tag == "I":
            e["ident"] = v.split("/")[-1][:160]
            # Preserve a safe served name without exposing absolute weight paths.
            if (
                not e.get("internal")
                and e.get("models") == 200
                and len(v) <= 160
                and re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.:+-]*(/[a-zA-Z0-9_][a-zA-Z0-9_.:+-]*)?", v)
            ):
                e["modelId"] = v
        elif tag in ("M", "O"):
            k, _, raw = v.partition(" ")
            value = num(raw)
            if value is not None and value >= 0:
                dest = e.setdefault("omni", {}) if tag == "O" else e["metrics"]
                dest[k] = round(dest.get(k, 0) + value, 4)
                if k == "token_usage":
                    e["kv_count"] = e.get("kv_count", 0) + 1
    gpu = queries.get("gpu")
    if gpu and gpu["state"] != "ok":
        gpus.clear()
    if "apps" in queries:
        # The process list is live, while GPU membership can be up to a minute old.
        apps = (
            [a for a in apps if a[0] in procs]
            if queries["apps"]["state"] == "ok"
            else []
        )
    services = discover(endpoints, procs, apps, gpus, bindings, declared, previous)
    gpu_ts = ts - gpu["age"] if gpu else ts
    if monitor is not None:
        if gpu and gpus and monitor.last == gpu["stamp"]:
            # A repeated display of the same measurement must not advance alert timers.
            prior = {g["id"]: g["guard"] for g in old.get("gpus", []) if "guard" in g}
            for g in gpus.values():
                if g["id"] in prior:
                    g["guard"] = prior[g["id"]]
            gpu_ts = old.get("gpuTs") or gpu_ts
        else:
            monitor.update(gpus, gpu["stamp"] if gpu and gpus else None)
    cards = sorted(gpus.values(), key=lambda g: g["id"])
    return dict(
        id=key,
        ts=ts,
        gpuTs=gpu_ts if cards else None,
        queries=queries,
        gpus=cards,
        services=services,
        ports=sorted(ports),
        status="ok" if cards else "nogpu",
    )


async def collect(key):
    allowed_hex = " ".join(f"{p:04X}" for p in sorted(ALLOWED[key]))
    if NODES[key].get("fixed_probe", False):
        code = b""
    else:
        code = SCRIPT.replace("ALLOWED_HEX", allowed_hex).encode()
    retry = 2
    await asyncio.sleep((REPORT_IDS.index(key) % 8) * 0.35)
    while True:
        proc = None
        try:
            proc = await asyncio.create_subprocess_exec(
                "ssh",
                "-T",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ServerAliveInterval=10",
                "-o",
                "ServerAliveCountMax=2",
                NODES[key]["ssh"],
                "bash -s",
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            proc.stdin.write(code + b"\n")
            await asyncio.wait_for(proc.stdin.drain(), 10)
            proc.stdin.close()
            monitor = Guard()
            batch = None
            # Partial lines must not keep a stalled sampler online indefinitely.
            deadline = time.monotonic() + 20
            while True:
                b = await asyncio.wait_for(
                    proc.stdout.readline(), deadline - time.monotonic()
                )
                if not b:
                    break
                line = b.decode("utf8", "replace").strip()
                if line == "BEGIN":
                    batch = []
                elif line == "END" and batch is not None:
                    hosts[key] = parse(key, batch, hosts[key], monitor)
                    deadline = time.monotonic() + 18
                    batch = None
                    retry = 2
                elif batch is not None and len(batch) < 12000:
                    batch.append(line)
        except (OSError, ValueError, IndexError, KeyError, asyncio.TimeoutError) as exc:
            import logging

            logging.warning("Collector %s: %s, retry in %ss", key, type(exc).__name__, retry)
        finally:
            if proc and proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
        hosts[key]["status"] = "retry"
        await asyncio.sleep(retry)
        retry = min(retry * 2, 20)


def snapshot():
    now = int(time.time())
    return [
        dict(h, online=True)
        if now - h["ts"] <= 20 and h["status"] in ("ok", "nogpu")
        else dict(h, online=False, ports=[], services=[], gpus=[])
        for h in hosts.values()
    ]


def point():
    row = {"ts": int(time.time()), "nodes": {}, "services": {}, "names": {}}
    for h in snapshot():
        if not h["online"]:
            continue
        gs = h["gpus"]
        vals = [g["util"] for g in gs if g["util"] is not None]
        if vals:
            row["nodes"][h["id"]] = round(sum(vals) / len(vals), 2)
        for s in h["services"]:
            m = s["metrics"]
            if m:
                row["names"].setdefault(h["id"], {})[str(s["ports"][0])] = s["name"]
                row["services"][h["id"]] = row["services"].get(h["id"], {})
                row["services"][h["id"]][str(s["ports"][0])] = [
                    m.get(k)
                    for k in (
                        "gen_throughput",
                        "num_running_reqs",
                        "num_queue_reqs",
                        "generation_tokens_total",
                        "prompt_tokens_total",
                        "num_requests_total",
                    )
                ]
    return row


async def record():
    global database
    database = sqlite3.connect(STATE / "history.db")
    database.execute("PRAGMA max_page_count=16384")
    database.execute(
        "CREATE TABLE IF NOT EXISTS history(ts INTEGER PRIMARY KEY, data TEXT)"
    )
    database.execute(
        "CREATE TABLE IF NOT EXISTS reports(hour INTEGER PRIMARY KEY, data TEXT)"
    )
    utilization_storage(database)
    global report
    previous = database.execute(
        "SELECT data FROM reports WHERE hour=?", (int(time.time()) // 3600,)
    ).fetchone()
    if previous:
        prior = json.loads(previous[0])
        if {row["id"] for row in prior["items"]} == set(REPORT_IDS):
            report = prior
    warmup = time.monotonic() + 25
    tick = 0
    while True:
        p = point()
        if p["nodes"]:
            recent.append(p)
            if tick % 6 == 0:
                try:
                    with database:
                        database.execute(
                            "DELETE FROM history WHERE ts<?", (p["ts"] - 86400 - 31,)
                        )
                        database.execute(
                            "DELETE FROM utilization WHERE ts<?",
                            (p["ts"] - UTIL_RETENTION - 91,),
                        )
                        database.execute(
                            "INSERT OR REPLACE INTO utilization VALUES(?,?)",
                            (p["ts"], json.dumps(p["nodes"], separators=(",", ":"))),
                        )
                        database.execute(
                            "INSERT OR REPLACE INTO history VALUES(?,?)",
                            (p["ts"], json.dumps(p, separators=(",", ":"))),
                        )
                except sqlite3.Error:
                    import logging

                    logging.exception("Sample write failed")
            tick += 1
        if time.monotonic() >= warmup or len(p["nodes"]) == len(REPORT_IDS):
            try:
                update_report(p["ts"], snapshot(), database)
            except sqlite3.Error:
                import logging

                logging.exception("Hourly report write failed")
        await asyncio.sleep(5)


def history(seconds):
    since = int(time.time()) - seconds
    if seconds <= 3600 and recent and recent[0]["ts"] <= since + 10:
        return [p for p in recent if p["ts"] >= since]
    rows = (
        {
            ts: json.loads(data)
            for ts, data in database.execute(
                "SELECT ts,data FROM history WHERE ts>=? ORDER BY ts", (since,)
            )
        }
        if database
        else {}
    )
    rows.update(
        {
            p["ts"]: p
            for p in recent
            if p["ts"] >= since and (seconds <= 3600 or p["ts"] > time.time() - 35)
        }
    )
    return sorted(rows.values(), key=lambda p: p["ts"])
