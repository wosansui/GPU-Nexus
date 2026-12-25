import sys, pathlib, tempfile, json, datetime as dt
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "backend"))
import feishu_daily as f


def at(h, m, day=23):
    return int(dt.datetime(2026, 12, day, h, m, tzinfo=f.CST).timestamp())


rows = [
    dict(id=k, avg24=v, avg8=v, coverage24=86400 if v is not None else 0, memory=v)
    for k, v in zip(f.NODES, [100, 85, 70, 0, None])
]
assert f.sampled(0) == "0秒"
assert f.sampled(935) == "15分钟"
assert f.sampled(3660) == "1小时01分"
assert "有效采样" in f.texts(at(12, 0), rows)[2]
assert f.upcoming(at(12, 4)) == at(12, 5) and f.upcoming(at(12, 6)) == at(17, 5)
assert f.upcoming(at(17, 6)) == at(12, 5, 24)
for h in f.HOURS:
    assert f.scheduled(at(h, 5)) == at(h, 0)
    assert f.scheduled(at(h, 4)) is None and f.scheduled(at(h, 15)) is None
    payload = f.message(at(h, 0), rows)
    body = f.signed(payload, "dummy", at(h, 5))
    assert len(body) < 20000 and len(json.loads(body)["sign"]) == 44
    assert "暂无采样" in body.decode() and "0.0%" in body.decode()
    elements = payload["card"]["body"]["elements"]
    assert len(elements) == 9 and len(f.cluster_rows(rows)) == 2
    charts = [item for item in elements if item["tag"] == "column_set"]
    ordered = [r for _, group in f.cluster_rows(rows) for r in group]
    assert len(charts) == len(ordered) == len(rows)
    assert "均值 63.8%" in f.summary(rows)
    for row, element in zip(ordered, charts):
        _, middle, right = element["columns"]
        chart = middle["elements"][0]
        value = row["avg24"]
        if value is None:
            assert "暂无采样" in chart["content"]
        else:
            spec = chart["chart_spec"]
            assert spec["label"]["visible"] is False
            assert spec["data"]["values"][0]["value"] == value
        assert right["elements"][0]["content"].startswith(f"**{f.pct(value)}**")
    for mode in ["simple", "text"]:
        assert len(f.signed(f.message(at(h, 0), rows, mode), "test", at(h, 5))) < 20000


class Lock:
    LOCK_EX = 1
    LOCK_NB = 2

    def flock(self, *args):
        pass


with (
    tempfile.TemporaryDirectory() as tmp,
    patch.dict(sys.modules, {"fcntl": Lock()}),
    patch.object(f, "report", return_value=rows),
):
    f.STATE = pathlib.Path(tmp) / "state.json"
    f.LOCK = pathlib.Path(tmp) / "lock"
    with patch.object(
        f,
        "send",
        side_effect=[("sent", 0), ("format", 9499), ("sent", 0), ("uncertain", -1)],
    ) as send:
        for h in range(24):
            for m in range(60):
                f.tick(at(h, m))
        assert (
            send.call_count == 3
            and send.call_args_list[2].args[0]["card"].get("schema") is None
        )
        for m in range(5, 15):
            f.tick(at(12, m, 24))
        assert send.call_count == 4
    with patch.object(f, "send", return_value=("retry", 429)) as send:
        for sec in range(0, 600, 10):
            f.tick(at(17, 5, 24) + sec)
        assert (
            send.call_count == 4
            and json.loads(f.STATE.read_text())["status"] == "failed"
        )
print(
    "PASS offline: 12:05, 17:05, overnight, duplicate suppression, limits, unavailable samples, fallback and retries"
)
