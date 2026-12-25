"""Local dashboard with an optional, separate HTTPS viewer socket."""

import os, asyncio, hmac, time, secrets, ipaddress, json, logging

if __name__ == "__main__":
    os.umask(0o077)
import uvicorn
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import FileResponse, JSONResponse
import collector as c
from guard import RULES
from settings import endpoint_view, STATE, DEMO, ROOT, NODES

BASE = ROOT / "frontend"
PORT = int(os.getenv("NEXUS_PORT", "8765"))
LOCAL = f"http://127.0.0.1:{PORT}"
IP = os.getenv("NEXUS_LAN_IP")
VIEW_PORT = int(os.getenv("NEXUS_VIEW_PORT", "8443"))
SITE = f"https://{IP}:{VIEW_PORT}"
token = None
if IP:
    addr = ipaddress.IPv4Address(IP)
    LAN = ipaddress.IPv4Network(os.environ["NEXUS_LAN_CIDR"])
    if (
        not addr.is_private
        or addr.is_loopback
        or addr.is_unspecified
        or addr not in LAN
        or PORT == VIEW_PORT
    ):
        raise ValueError("Use a private interface and a distinct HTTPS viewer port")
    TOKEN_FILE = STATE / "access.key"
    if not TOKEN_FILE.exists():
        with TOKEN_FILE.open("x", encoding="ascii") as f:
            f.write(secrets.token_urlsafe(32))
    token = TOKEN_FILE.read_text("ascii").strip()
    if len(token) < 40:
        raise ValueError("Invalid viewer key")

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)


def local(r):
    return r.scope["server"][1] == PORT and r.client.host == "127.0.0.1"


@app.middleware("http")
async def protect(r: Request, call_next):
    site = LOCAL if local(r) else SITE
    if (
        r.headers.get("host") != site.split("//")[1]
        or r.headers.get("origin", site) != site
        or (
            r.headers.get("sec-fetch-site") == "cross-site"
            and r.url.path.startswith("/api/")
        )
        or (not local(r) and (not IP or ipaddress.ip_address(r.client.host) not in LAN))
    ):
        return JSONResponse({}, 403)
    if r.url.path.startswith("/api/") and not local(r):
        if not hmac.compare_digest(
            r.headers.get("authorization", "").encode(), ("Bearer " + token).encode()
        ):
            return JSONResponse({}, 401)
    resp = await call_next(r)
    resp.headers.update(
        {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store"
            if r.url.path.startswith("/api/")
            else "no-cache",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
        }
    )
    return resp


@app.get("/")
async def index():
    return FileResponse(BASE / "web" / "index.html")


@app.get("/{asset}")
async def web(asset: str):
    if asset not in ("app.css", "app.js", "icon.svg"):
        raise HTTPException(404)
    return FileResponse(
        BASE / "web" / asset,
        media_type={"js": "text/javascript", "css": "text/css", "svg": "image/svg+xml"}[
            asset.split(".")[-1]
        ],
    )


@app.get("/api/live")
async def live(r: Request):
    return dict(
        now=int(time.time()),
        nodes=[
            dict(
                h,
                cluster=NODES[h["id"]].get("cluster", "未分类"),
                ranges=NODES[h["id"]]["ports"],
                expected=NODES[h["id"]]["gpus"],
                endpoint=endpoint_view(NODES[h["id"]].get("endpoint"), NODES[h["id"]]["ports"]),
            )
            for h in c.snapshot()
        ],
        point=c.recent[-1] if c.recent else None,
        admin=local(r) and bool(IP),
        demo=DEMO,
        report=c.report,
        guardRules=RULES,
    )


@app.get("/api/reports")
async def reports():
    if not c.database:
        return []
    return [
        json.loads(r[0])
        for r in c.database.execute(
            "SELECT data FROM reports ORDER BY hour DESC LIMIT 24"
        )
    ]


@app.get("/api/reports/interval")
async def report_interval(start: int, end: int):
    now = int(time.time())
    if not (
        now // 60 * 60 - c.UTIL_RETENTION <= start < now
        and start < end <= start + c.UTIL_RETENTION
        and end <= now + 86400
    ):
        raise HTTPException(
            400, "请选择最近 7 天内的开始时间，结束时间须晚于开始且不超过未来 24 小时"
        )
    if not c.database:
        raise HTTPException(503)
    return await asyncio.to_thread(c.read_interval, start, end, now)


@app.get("/api/history")
async def trend(span: int = 900):
    if span not in (900, 3600, 21600, 86400):
        raise HTTPException(400)
    return c.history(span)


@app.get("/api/share")
async def share(r: Request):
    if not IP or not local(r) or r.headers.get("x-nexus") != "share":
        raise HTTPException(403)
    return dict(url=SITE + "/#" + token)


async def run():
    if not (BASE / "web/app.js").exists():
        raise SystemExit("Build frontend with npm ci and npm run build first.")
    jobs = []
    if DEMO:
        import demo

        demo.seed()
        demo.sample(int(time.time()))
        jobs.append(demo.run())
    else:
        jobs.extend(c.collect(k) for k in NODES)
        if os.getenv("NEXUS_FEISHU") == "1":
            if os.name != "posix":
                raise RuntimeError("Feishu scheduling requires a POSIX host")
            import feishu_daily

            feishu_daily.credentials()
            jobs.append(feishu_daily.run())
    listeners = [("127.0.0.1", PORT, {})]
    if IP:
        listeners.append(
            (
                IP,
                VIEW_PORT,
                dict(
                    ssl_keyfile=str(STATE / "tls.key"),
                    ssl_certfile=str(STATE / "tls.crt"),
                ),
            )
        )
    for ip, port, opts in listeners:
        srv = uvicorn.Server(
            uvicorn.Config(
                app,
                host=ip,
                port=port,
                access_log=False,
                proxy_headers=False,
                lifespan="off",
                **opts,
            )
        )
        jobs.append(srv.serve())
    tasks = [asyncio.create_task(job) for job in [c.record(), *jobs]]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if c.database is not None:
            c.database.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    logging.info("GPU Nexus %s %s", "DEMO" if DEMO else "LIVE", LOCAL)
    asyncio.run(run())
