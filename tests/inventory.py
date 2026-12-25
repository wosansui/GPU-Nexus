import asyncio, json
import settings
from settings import ROOT, validate
from unittest.mock import patch
import server, demo

example = json.loads((ROOT / "config/nodes.example.json").read_text("utf8"))
assert validate(example) == example and settings.DEMO
for field, value in [
    ("ssh", "-o"),
    ("ssh", "invalid host"),
    ("ports", [[1, 33]]),
    ("ports", [[65536, 65536]]),
    ("gpus", 0),
    ("fixed_probe", "false"),
]:
    try:
        validate({"201": dict(example["101"], **{field: value})})
    except ValueError:
        continue
    raise AssertionError(field)

from starlette.requests import Request

r = Request(
    {"type": "http", "client": ("127.0.0.1", 0), "server": ("127.0.0.1", server.PORT)}
)
with patch(
    "asyncio.create_subprocess_exec", side_effect=AssertionError("demo must stay local")
):
    import time

    demo.sample(int(time.time()))
    response = asyncio.run(server.live(r))
    assert response["demo"] and len(response["nodes"]) == 5 and response["guardRules"]
    assert sum(len(h["gpus"]) for h in response["nodes"]) == 40
    # A connected client must receive updated ranges even for idle nodes.
    nodes = [{"id": key, "ports": []} for key in ("201", "202")]
    inventory = {
        "201": dict(example["101"], ports=[[8100, 8102]]),
        "202": dict(example["102"], ports=[]),
    }
    with patch.object(server, "NODES", inventory), patch.object(
        server.c, "snapshot", return_value=nodes
    ):
        assert asyncio.run(server.live(r))["nodes"][1]["ranges"] == []
        inventory["202"]["ports"] = [[8102, 8105]]
        updated = asyncio.run(server.live(r))["nodes"]
        assert {h["id"]: h["ranges"] for h in updated} == {
            "201": [[8100, 8102]],
            "202": [[8102, 8105]],
        }
        spec = {"ip": "127.0.0.1", "ports": {"8100": 9100}, "prefix": "/api/v1"}
        inventory["201"]["endpoint"] = spec
        view = asyncio.run(server.live(r))["nodes"][0]["endpoint"]
        assert view["urls"] == {"8100": "https://127.0.0.1:9100/api/v1"}
        spec["visible"] = False
        assert asyncio.run(server.live(r))["nodes"][0]["endpoint"] is None
        for bad in [
            {"auth": ["8101"]}, {"checked": "invalid"}, {"scheme": "file"}, {"ip": "invalid"}, {"prefix": "/../private"},
            {"ports": {"8103": 9100}}, {"ports": {"8100": 65536}},
        ]:
            inventory["201"]["endpoint"] = {**spec, "visible": True, **bad}
            try:
                validate(inventory)
            except ValueError:
                continue
            raise AssertionError(bad)
print("PASS inventory validation and isolated demo API")
