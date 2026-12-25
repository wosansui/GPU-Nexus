"""Two signed Feishu group reports. No GPU access or model API calls."""

import asyncio, base64, contextlib, datetime as dt, hashlib, hmac, http.client
import json, logging, os, re, sqlite3, time

CST = dt.timezone(dt.timedelta(hours=8))
HOURS = (12, 17)
from settings import NODES, STATE as HOME

CLUSTERS = {k: v.get("cluster", "未分类") for k, v in NODES.items()}
CONFIG = HOME / "feishu.json"
DB = HOME / "history.db"
STATE = HOME / "feishu-status.json"
LOCK = HOME / "feishu.lock"
HOST = "open.feishu.cn"


def local(ts):
    return dt.datetime.fromtimestamp(ts, CST)


def scheduled(now):
    d = local(now)
    # First send at :05. Only short restart recovery and retries within this window.
    if d.hour in HOURS and 5 <= d.minute < 15:
        return int(d.replace(minute=0, second=0, microsecond=0).timestamp())


def upcoming(now):
    d = local(now)
    return min(
        int(t.timestamp())
        for i in (0, 1)
        for h in HOURS
        if (
            t := (d + dt.timedelta(days=i)).replace(
                hour=h, minute=5, second=0, microsecond=0
            )
        )
        > d
    )


def credentials():
    if (
        CONFIG.is_symlink()
        or CONFIG.stat().st_mode & 0o077
        or CONFIG.stat().st_uid != os.getuid()
    ):
        raise PermissionError("Check private configuration permissions")
    conf = json.loads(CONFIG.read_text())
    if not re.fullmatch(
        r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", conf["id"]
    ) or not re.fullmatch(r"[a-zA-Z0-9_-]{16,128}", conf["secret"]):
        raise ValueError("Invalid private configuration")
    return conf


def report(end):
    from collector import interval_report

    with contextlib.closing(
        sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True, timeout=3)
    ) as db:
        db.execute("BEGIN")
        data = db.execute(
            "SELECT data FROM reports WHERE hour=?", (end // 3600,)
        ).fetchone()
        memory = {x["id"]: x for x in json.loads(data[0])["items"]} if data else {}
        rows = {k: {"id": k} for k in NODES}
        for h in (8, 24):
            for x in interval_report(db, end - h * 3600, end, end)["items"]:
                if x["id"] in rows:
                    rows[x["id"]]["avg" + str(h)] = x["avg"]
                    rows[x["id"]]["coverage" + str(h)] = x["coverage"]
        for k, row in rows.items():
            info = memory.get(k, {})
            row["memory"] = (
                info.get("memory")
                if abs((info.get("sample") or 0) - end) <= 90
                else None
            )
    return sorted(
        rows.values(), key=lambda r: (r["avg24"] is None, -(r["avg24"] or 0), r["id"])
    )


def pct(n):
    return "—" if n is None else f"{n:.1f}%"


def sampled(seconds):
    hours, rest = divmod(int(seconds), 3600)
    minutes = rest // 60
    if hours:
        return f"{hours}小时{minutes:02d}分"
    return f"{minutes}分钟" if minutes else f"{rest}秒"


def texts(end, rows):
    period = f"{local(end - 86400):%m/%d %H:%M} – {local(end):%m/%d %H:%M} · 北京时间"
    notes = "显存为整点单卡平均占用 · 缺失时段不按 0% 计算"
    if any(x["coverage24"] < 86400 for x in rows):
        rates = "  ".join(
            f"{x['id']} {sampled(x['coverage24'])} ({100 * x['coverage24'] // 86400}%)"
            for x in rows
            if x["coverage24"] < 86400
        )
        notes += "\n近24h 有效采样（未满24h）  " + rates
    return "GPU 利用率日报 · GPU Nexus", period, notes


def md(content, align="left", size="normal"):
    return dict(tag="markdown", content=content, text_align=align, text_size=size)


def column(weight, child):
    return dict(
        tag="column",
        width="weighted",
        weight=weight,
        vertical_align="center",
        elements=[child],
    )


def bar(value):
    if value is None:
        return md("<font color='grey'>暂无采样</font>", "center", "notation")
    colors = ("#ffcb6c", "#ed7254") if value >= 85 else ("#468fe2", "#6b5bf0")
    fill = dict(
        gradient="linear",
        x0=0,
        y0=0,
        x1=1,
        y1=0,
        stops=[dict(offset=i, color=c) for i, c in enumerate(colors)],
    )
    spec = dict(
        type="bar",
        direction="horizontal",
        padding=0,
        animation=False,
        data=dict(values=[dict(name="24h", value=value)]),
        xField="value",
        yField="name",
        axes=[
            dict(
                orient="bottom",
                type="linear",
                min=0,
                max=100,
                nice=False,
                visible=False,
            ),
            dict(orient="left", type="band", visible=False),
        ],
        barWidth=14,
        bar=dict(style=dict(fill=fill, cornerRadius=6)),
        barBackground=dict(visible=True, style=dict(fill="#e6ebf3", cornerRadius=6)),
        label=dict(visible=False),
        tooltip=dict(visible=False),
        media=[],
    )
    return dict(tag="chart", chart_spec=spec, height="32px", preview=False)


def cluster_rows(rows):
    grouped = {CLUSTERS.get(key, "未分类"): [] for key in NODES}
    for row in rows:
        grouped.setdefault(CLUSTERS.get(row["id"], "未分类"), []).append(row)
    return [(name, sorted(group, key=lambda x: (x["avg24"] is None,
             -(x["avg24"] or 0), x["id"]))) for name, group in grouped.items() if group]


def summary(rows):
    cards = 0
    seconds = 0
    total = 0
    for row in rows:
        count = NODES[row["id"]]["gpus"]
        cards += count
        if row["avg24"] is not None:
            weight = count * row["coverage24"]
            seconds += weight
            total += row["avg24"] * weight
    avg = pct(total / seconds if seconds else None)
    return f"{len(rows)} 台 · {cards} 卡 · 均值 {avg}"


def message(end, rows, mode="card"):
    title, period, notes = texts(end, rows)
    groups = cluster_rows(rows)
    intro = f"{len(groups)} 个集群 · " + summary(rows)
    elements = []
    lines = [title, period, intro]
    for index, (label, group) in enumerate(groups):
        section = label + "  " + summary(group)
        lines.append(section)
        color = ("blue", "purple", "green")[index % 3]
        elements.append(md(f"<font color='{color}'>**{label}**</font>  " + summary(group)))
        for r in group:
            v = r["avg24"]
            mem = "—" if r["memory"] is None else f"{r['memory']:.1f} GiB"
            name = r["id"]
            lines.append(f"{name}   24h {pct(v)}   8h {pct(r['avg8'])}   显存 {mem}")
            left = md(f"**{name}**\n<font color='grey'>{NODES[name]['gpus']} 张 GPU</font>")
            right = md(
                f"**{pct(v)}**\n<font color='grey'>8h {pct(r['avg8'])} · {mem}</font>",
                "right",
            )
            elements.append(
                dict(
                    tag="column_set",
                    flex_mode="none",
                    horizontal_spacing="small",
                    columns=[column(2, left), column(5, bar(v)), column(4, right)],
                )
            )
    if mode == "text":
        return dict(msg_type="text", content=dict(text="\n".join(lines + [notes])))
    plain = lambda x: dict(tag="plain_text", content=x)
    header = dict(template="blue", title=plain(title), subtitle=plain(period))
    intro = md("**24 小时平均利用率**  " + intro + " · 橙色 ≥ 85%")
    bottom = md("<font color='grey'>" + notes + "</font>", size="notation")
    if mode == "simple":
        return dict(
            msg_type="interactive",
            card=dict(
                header=header,
                elements=[
                    dict(tag="markdown", content="\n\n".join(lines[2:] + [notes]))
                ],
            ),
        )
    return dict(
        msg_type="interactive",
        card=dict(
            schema="2.0",
            header=header,
            config=dict(
                width_mode="default",
                update_multi=True,
                summary=dict(content=title + " " + period),
            ),
            body=dict(
                direction="vertical",
                vertical_spacing="medium",
                elements=[intro, *elements, bottom],
            ),
        ),
    )


def signed(payload, secret, now):
    ts = str(int(now))
    digest = hmac.new((ts + "\n" + secret).encode(), b"", hashlib.sha256).digest()
    body = json.dumps(
        dict(payload, timestamp=ts, sign=base64.b64encode(digest).decode()),
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    ).encode()
    if len(body) > 20000:
        raise ValueError("Payload too large")
    return body


def send(payload):
    config = credentials()
    body = signed(payload, config["secret"], time.time())
    conn = http.client.HTTPSConnection(HOST, 443, timeout=8)
    try:
        conn.connect()
        try:
            conn.request(
                "POST",
                "/open-apis/bot/v2/hook/" + config["id"],
                body,
                {"Content-Type": "application/json; charset=utf-8"},
            )
            response = conn.getresponse()
            if response.status == 429:
                return "retry", 429
            if response.status >= 500:
                return "uncertain", response.status
            reply = json.loads(response.read(65536))
            code = int(reply.get("code", reply.get("StatusCode", -1)))
            if response.status == 200 and code == 0:
                return "sent", 0
            if code in (11232, 99991400):
                return "retry", code
            if (
                code in (9499, 11310, 230099, 230001, 230002)
                or "card" in str(reply.get("msg", "")).lower()
            ):
                return "format", code
            return "failed", code
        except Exception:
            # An ambiguous result after writing may already have reached the group.
            return "uncertain", -1
    finally:
        conn.close()


def save(s):
    temp = STATE.with_suffix(".new")
    with temp.open("w") as f:
        json.dump(s, f)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(STATE)


def tick(now):
    import fcntl

    end = scheduled(now)
    if end is None:
        return
    with LOCK.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(STATE.read_text()) if STATE.exists() else {}
        slot = local(end).strftime("%Y-%m-%d %H:05")
        if state.get("slot", "") > slot:
            return
        if state.get("slot") != slot:
            state = dict(slot=slot, attempt=0, status="retry", mode="card")
        if state["status"] != "retry" or now < state.get("retryAt", 0):
            return
        state.update(status="sending", attempt=state["attempt"] + 1, ts=now)
        status, code = "retry", -1
        try:
            rows = report(end)
            payload = message(end, rows, state["mode"])
            if (
                state["mode"] == "card"
                and len(json.dumps(payload, ensure_ascii=False).encode()) > 19000
            ):
                state["mode"] = "simple"
                payload = message(end, rows, "simple")
            save(state)
            status, code = send(payload)
        except (OSError, ValueError, sqlite3.Error, KeyError):
            logging.warning("Feishu report preparation/connect error, slot %s", slot)
        if status == "format" and state["mode"] != "text":
            state["mode"] = "simple" if state["mode"] == "card" else "text"
            status = "retry"
        if status == "retry":
            if state["attempt"] >= 4:
                status = "failed"
            else:
                state["retryAt"] = now + [20, 60, 120][state["attempt"] - 1]
        state.update(status=status, code=code)
        save(state)
        logging.info(
            "Feishu report slot=%s status=%s code=%d attempt=%d mode=%s",
            slot,
            status,
            code,
            state["attempt"],
            state["mode"],
        )


async def run():
    logging.info("Feishu report enabled, next %s", local(upcoming(time.time())))
    while True:
        now = int(time.time())
        try:
            if scheduled(now) is not None:
                await asyncio.to_thread(tick, now)
        except Exception as exc:
            logging.error("Feishu report skipped (%s)", type(exc).__name__)
        await asyncio.sleep(min(20, max(1, upcoming(time.time()) - time.time())))
