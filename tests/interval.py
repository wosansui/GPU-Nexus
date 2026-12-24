import sqlite3, json, time, asyncio
import collector as c
import server

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE history(ts INTEGER PRIMARY KEY,data TEXT)")
start = 1766289600
for offset, values in [
    (-15, {"104": 40, "102": 0}),
    (15, {"104": 100, "102": 0}),
    (30, {"102": 0}),
    (120, {"104": 20}),
    (150, {"104": 100}),
]:
    db.execute(
        "INSERT INTO history VALUES(?,?)",
        (start + offset, json.dumps({"nodes": values})),
    )
c.utilization_storage(db)
c.utilization_storage(db)
assert db.execute("SELECT count(*) FROM utilization").fetchone()[0] == 5


def stats(a, b, through):
    report = c.interval_report(db, start + a, start + b, start + through)
    return {r["id"]: (r["avg"], r["coverage"]) for r in report["items"]}


a = stats(0, 150, 500)
assert a["104"] == (45, 60) and a["102"] == (0, 61) and a["101"] == (None, 0), a
assert stats(0, 86400, 30)["104"] == (70, 30)
assert stats(30, 120, 500)["104"] == (None, 0)
assert stats(120, 123, 500)["104"] == (20, 3)
assert stats(0, 15, 500)["104"] == (40, 15)
devices = {
    key: dict(id=key, ts=start, online=True, gpus=[dict(used=1)])
    for key in c.REPORT_IDS
}
first = c.summarize(start, [(start, {"104": 100})], devices)
assert all(r["avg24"] is None and r["coverage24"] == 0 for r in first["items"])
db.execute("CREATE TABLE reports(hour INTEGER PRIMARY KEY, data TEXT)")
c.report = first
c.update_report(start + 30, list(devices.values()), db)
assert next(r for r in c.report["items"] if r["id"] == "104")["coverage24"] > 0
ts = int(time.time())
for a, b in [
    (ts, ts),
    (ts - 180, ts - 200),
    (ts - 9 * 86400, ts),
    (ts + 90, ts + 200),
    (ts - 100, ts + 2 * 86400),
]:
    try:
        asyncio.run(server.report_interval(a, b))
        raise AssertionError()
    except server.HTTPException as e:
        assert e.status_code == 400
print("PASS interval coverage, missing data and date validation")
